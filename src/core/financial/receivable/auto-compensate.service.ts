import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from 'nestjs-prisma';
import { BetaChannelService } from 'src/core/auth/beta-channel.service';
import { PlanControlService } from 'src/core/plan/plan-control.service';
import { releaseHeldSales } from 'src/core/sale/quotation/payment-hold';
import { baixaTarget } from '../cash-control/cash-ledger';
import { splitCents } from '../cash-control/sale-receipt';
import { FinancialHistoryService } from '../history/history.service';
import {
  calendarDateBR,
  calendarDayWhere,
  todayKey,
} from '../utils/calendar-day';
import { FinancialNotesUtil } from '../utils/financial-notes.util';
import { installmentValueOf } from '../utils/installment-value';
import { wholeCents } from '../utils/whole-cents';
import { autoCompensateCovers, autoCompensateDay } from './auto-compensate-day';
import {
  cardFeeDescription,
  postCardFee,
  registeredCardFee,
  resolveCardFee,
} from './card-fee';
import { ReceivableService } from './receivable.service';
import {
  autoCompensatedNote,
  autoSkippedMark,
  autoSkippedNote,
} from './settlement-notes';

/** O motivo que vai para as Observações: a parcela fica como está. */
class Skip extends Error {}

type Rule = {
  bankAccountId: string;
  paymentConditionId: string;
  autoCompensateSince: Date | null;
  bankAccount: { name: string; companyId: string };
};

export type AutoCompensateResult = {
  compensated: number;
  skipped: number;
};

/**
 * "Compensar sozinho na data" (Maicol, 01/01/2027): a opção da regra da
 * conta que provisiona o recebimento. O cartão em 4 vezes é baixado de uma
 * vez, as parcelas ficam provisionadas, e na data de cada uma o sistema faz
 * o que o botão Compensar faria: a parcela vira paga, o valor entra na
 * conta e a taxa cadastrada na forma de pagamento sai como despesa do
 * fornecedor que fica com ela.
 *
 * - A data é a do vencimento da parcela; na que foi provisionada depois do
 *   vencimento, o dia em que foi provisionada.
 * - Vale do dia em que a opção foi ligada em diante: o que já tinha vencido
 *   antes continua esperando o Compensar ou a conciliação.
 * - Quem compensa antes, à mão ou pela conciliação, ganha: a parcela só é
 *   tocada enquanto está provisionada, e só uma execução a pega.
 * - O beta e a produção usam o mesmo banco: cada API compensa só as empresas
 *   dela (BetaChannelService), e por isso a rotina continua ligada no beta
 *   (JOBS_KEPT_ON_BETA).
 * - O que não dá para lançar (a forma tem taxa e não tem o fornecedor dela)
 *   fica provisionado, com o motivo escrito nas Observações do título.
 */
@Injectable()
export class AutoCompensateService {
  private readonly logger = new Logger(AutoCompensateService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly receivables: ReceivableService,
    private readonly history: FinancialHistoryService,
    private readonly planControl: PlanControlService,
    private readonly moduleRef: ModuleRef,
    private readonly betaChannel: BetaChannelService,
  ) {}

  @Cron('35 3 * * *', {
    name: 'auto-compensate-provisioned',
    timeZone: 'America/Sao_Paulo',
  })
  async handleCron() {
    try {
      const result = await this.run();
      if (result.compensated || result.skipped) {
        this.logger.log(
          `Compensar sozinho na data: ${result.compensated} parcela(s) compensada(s), ${result.skipped} deixada(s) como estava(m)`,
        );
      }
    } catch (error) {
      this.logger.error(
        `Compensar sozinho na data não rodou: ${error?.message}`,
        error?.stack,
      );
    }
  }

  async run(now = new Date()): Promise<AutoCompensateResult> {
    const today = todayKey(now);
    const rules = await this.prisma.bankAccountCashControl.findMany({
      where: {
        autoCompensate: true,
        acceptIncomes: true,
        incomeType: 'PROVISION',
        bankAccount: { isActive: true, kind: { in: ['BANK', 'CASH'] } },
      },
      select: {
        bankAccountId: true,
        paymentConditionId: true,
        autoCompensateSince: true,
        bankAccount: { select: { name: true, companyId: true } },
      },
    });

    const result: AutoCompensateResult = { compensated: 0, skipped: 0 };
    for (const rule of rules) {
      if (!(await this.belongsHere(rule.bankAccount.companyId))) continue;
      const due = await this.prisma.receivableInstallment.findMany({
        where: {
          status: 'PROVISIONED',
          bankAccountId: rule.bankAccountId,
          paymentConditionId: rule.paymentConditionId,
          ...calendarDayWhere('dueDate', { end: today }),
        },
        orderBy: [{ dueDate: 'asc' }, { installmentNumber: 'asc' }],
        select: { id: true },
      });
      for (const row of due) {
        try {
          const outcome = await this.compensate(row.id, rule, today);
          if (outcome === 'compensated') result.compensated += 1;
          if (outcome === 'skipped') result.skipped += 1;
        } catch (error) {
          // Uma parcela com problema não segura as outras
          result.skipped += 1;
          this.logger.error(
            `Parcela ${row.id} não compensada sozinha: ${error?.message}`,
            error?.stack,
          );
        }
      }
    }
    return result;
  }

  /**
   * A empresa é desta API? Só a recusa do canal diz que não: o erro de
   * leitura da lista sobe, para não passar por "não é daqui" em silêncio.
   */
  private async belongsHere(companyId: string): Promise<boolean> {
    try {
      await this.betaChannel.assertChannel(companyId);
      return true;
    } catch (error) {
      if (error instanceof ConflictException) return false;
      throw error;
    }
  }

  /**
   * Compensa uma parcela provisionada. `waiting` quando a data dela ainda
   * não chegou ou é de antes de a opção ser ligada; `gone` quando alguém a
   * baixou, compensou ou desfez antes.
   */
  private async compensate(
    installmentId: string,
    rule: Rule,
    today: string,
  ): Promise<'compensated' | 'skipped' | 'waiting' | 'gone'> {
    const installment = await this.prisma.receivableInstallment.findFirst({
      where: { id: installmentId, status: 'PROVISIONED' },
      select: {
        id: true,
        installmentNumber: true,
        amount: true,
        additionalFee: true,
        paidAmount: true,
        dueDate: true,
        provisionDate: true,
        receivableId: true,
        paymentConditionId: true,
        receivable: {
          select: {
            description: true,
            companyId: true,
            installmentQty: true,
            quotationId: true,
          },
        },
        paymentCondition: {
          select: {
            name: true,
            costType: true,
            feeSupplierId: true,
            installments: {
              select: { installment: true, operatorFeeRate: true },
            },
          },
        },
      },
    });
    if (!installment) return 'gone';

    // O dia em que fica paga: o do vencimento; provisionada depois dele, o
    // dia em que foi provisionada. O que é de antes de a opção ser ligada
    // fica para o Compensar
    const day = autoCompensateDay(installment);
    if (day > today) return 'waiting';
    if (!autoCompensateCovers(day, rule.autoCompensateSince)) return 'waiting';
    const date = new Date(`${day}T12:00:00Z`);

    const { companyId } = installment.receivable;
    const method = installment.paymentCondition?.name ?? '';
    const received = wholeCents(
      installment.paidAmount ?? installmentValueOf(installment),
    );

    try {
      if (!(received > 0)) {
        throw new Skip('a parcela não tem valor recebido registrado');
      }
      // Lançar a taxa é recurso do plano, como na compensação feita à mão
      const feeAmount = (await this.planControl.hasFeature(
        companyId,
        'payment_difference',
      ))
        ? registeredCardFee(
            installment.paymentCondition,
            received,
            await this.feeParts(installment, received),
          )
        : 0;
      if (feeAmount >= received) {
        throw new Skip(
          `a taxa cadastrada na forma de pagamento ${method} é maior ou igual ao valor da parcela`,
        );
      }

      const done = await this.prisma.$transaction(async (tx) => {
        // Conferida antes de qualquer escrita: sem fornecedor ou sem
        // categoria para a taxa, a parcela fica como está
        const fee =
          feeAmount > 0
            ? await resolveCardFee(tx, {
                received,
                deposited: received - feeAmount,
                feeSupplierId: installment.paymentCondition?.feeSupplierId,
                companyId,
              })
            : null;
        const target = await baixaTarget(tx, rule.bankAccountId, date);
        // Só uma execução passa, e só enquanto a parcela está provisionada
        const claimed = await tx.receivableInstallment.updateMany({
          where: { id: installmentId, status: 'PROVISIONED' },
          data: { status: 'PAID', paidDate: date, paidAmount: received },
        });
        if (!claimed.count) return null;

        const income = await tx.transaction.create({
          data: {
            type: 'INCOME',
            amount: received,
            description: `Recebimento da parcela ${installment.installmentNumber} - ${installment.receivable.description || 'Sem descrição'}`,
            transactionDate: date,
            operationDate: date,
            bankAccountId: rule.bankAccountId,
            cashRegisterId: target.id,
            retroactive: target.retroactive,
          },
        });
        await tx.receivableInstallment.update({
          where: { id: installmentId },
          data: { transactionId: income.id },
        });
        if (target.id) {
          await tx.cashRegister.update({
            where: { id: target.id },
            data: { totalIncomes: { increment: received } },
          });
        }
        if (fee) {
          await postCardFee(tx, {
            fee,
            installmentId,
            companyId,
            description: cardFeeDescription(
              method || null,
              installment.receivable.description,
            ),
            date,
            paymentConditionId: installment.paymentConditionId,
            bankAccountId: rule.bankAccountId,
            register: target,
          });
        }
        return { fee: fee?.amount ?? 0 };
      });
      if (!done) return 'gone';

      await this.afterCompensated({
        installmentId,
        receivableId: installment.receivableId,
        installmentNumber: installment.installmentNumber,
        day: calendarDateBR(date),
        amount: received,
        account: rule.bankAccount.name,
        fee: done.fee,
      });
      return 'compensated';
    } catch (error) {
      // O que é regra (sem fornecedor da taxa, sem categoria) fica escrito
      // no título; o erro inesperado sobe para o registro da rotina
      const reason =
        error instanceof Skip || error instanceof BadRequestException
          ? error.message
          : null;
      if (!reason) throw error;
      await this.noteOnce(
        installment.receivableId,
        autoSkippedMark(installment.installmentNumber),
        autoSkippedNote({
          installmentNumber: installment.installmentNumber,
          method,
          reason,
        }),
      );
      return 'skipped';
    }
  }

  /**
   * Em quantas vezes o recebimento foi feito: é a linha da taxa da
   * operadora. No título lançado no financeiro, o número de parcelas dele, a
   * mesma conta que a tela de compensar sugere. Na venda cobrada no balcão,
   * em quantas vezes o cartão foi passado fica na parte da venda (FC-10): à
   * vista, a parcela tem o valor da parte; parcelado (02/01/2027), a parcela
   * é uma das fatias da parte, e a venda com mais de uma forma tem mais
   * parcelas no título do que o cartão teve.
   */
  private async feeParts(
    installment: {
      paymentConditionId: string | null;
      receivable: { installmentQty: number | null; quotationId: string | null };
    },
    received: number,
  ): Promise<number> {
    const { quotationId, installmentQty } = installment.receivable;
    if (quotationId) {
      const sale = await this.prisma.pendingSale.findUnique({
        where: { quotationId },
        select: { parts: true },
      });
      const parts = Array.isArray(sale?.parts)
        ? (sale.parts as {
            paymentConditionId?: string;
            amount?: number;
            installments?: number;
          }[])
        : [];
      const sameMethod = parts.filter(
        (row) => row?.paymentConditionId === installment.paymentConditionId,
      );
      const timesOf = (row: { installments?: number }) =>
        Math.max(1, Math.round(Number(row.installments) || 1));
      const part = sameMethod.find(
        (row) => wholeCents(Number(row.amount)) === received,
      );
      if (part) return timesOf(part);
      const split = sameMethod.find(
        (row) =>
          timesOf(row) > 1 &&
          splitCents(wholeCents(Number(row.amount)), timesOf(row)).includes(
            received,
          ),
      );
      if (split) return timesOf(split);
    }
    return installmentQty || 1;
  }

  /** O que vem depois da compensação; nada aqui desfaz o que foi gravado. */
  private async afterCompensated(input: {
    installmentId: string;
    receivableId: string;
    installmentNumber: number;
    day: string;
    amount: number;
    account: string;
    fee: number;
  }) {
    try {
      await this.receivables.updateReceivableStatus(input.receivableId);
      // A compensação do título "⚠️ Pendência" libera a venda (PA-6)
      await releaseHeldSales(this.moduleRef, this.prisma, [
        input.installmentId,
      ]);
      await this.note(input.receivableId, autoCompensatedNote(input));

      // O histórico pede um usuário: fica em nome de quem deu a baixa, com o
      // autor "Sistema" (foi a regra da conta, não a pessoa, que compensou)
      const baixas = await this.prisma.receivableHistory.findMany({
        where: {
          receivableId: input.receivableId,
          action: { in: ['PAY_INSTALLMENT', 'PAID_WITH_DIFFERENCE'] },
        },
        orderBy: { createdAt: 'desc' },
        select: { createdBy: true, metadata: true },
      });
      const author =
        baixas.find(
          (row) =>
            (row.metadata as { installmentNumber?: number } | null)
              ?.installmentNumber === input.installmentNumber,
        ) ?? baixas[0];
      if (author) {
        await this.history.createReceivableHistory({
          receivableId: input.receivableId,
          action: 'COMPENSATE',
          description: `Parcela ${input.installmentNumber} compensada sozinha na data`,
          metadata: {
            installmentNumber: input.installmentNumber,
            bankAccountName: input.account,
            paidAmount: input.amount,
            fee: input.fee,
            automatic: true,
          },
          createdBy: author.createdBy,
          createdByName: 'Sistema',
        });
      }
    } catch (error) {
      this.logger.error(
        `Parcela ${input.installmentId} compensada sozinha, mas o registro depois dela falhou: ${error?.message}`,
      );
    }
  }

  private async note(receivableId: string, text: string) {
    const title = await this.prisma.receivable.findUnique({
      where: { id: receivableId },
      select: { notes: true },
    });
    await this.prisma.receivable.update({
      where: { id: receivableId },
      data: {
        notes: FinancialNotesUtil.appendNote(title?.notes ?? null, text),
      },
    });
  }

  /** A nota que não se repete a cada madrugada: `mark` é o começo dela. */
  private async noteOnce(receivableId: string, mark: string, text: string) {
    try {
      const title = await this.prisma.receivable.findUnique({
        where: { id: receivableId },
        select: { notes: true },
      });
      if (title?.notes?.includes(mark)) return;
      await this.prisma.receivable.update({
        where: { id: receivableId },
        data: {
          notes: FinancialNotesUtil.appendNote(title?.notes ?? null, text),
        },
      });
    } catch (error) {
      this.logger.error(
        `Nota não gravada nas observações do título ${receivableId}: ${error?.message}`,
      );
    }
  }
}
