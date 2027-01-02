import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, TransactionType } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from 'nestjs-prisma';
import {
  CashActor,
  INCOMING,
  baixaTarget,
  dayOf,
  toReais,
} from '../cash-control/cash-ledger';
import { calendarDayKey } from '../utils/calendar-day';
import { CashDayService } from '../cash-control/cash-day.service';
import { differenceKindOf, differenceSuggestionOf } from './difference-kind';
import { attachPaidTitle } from '../cash-control/paid-title';
import { ModuleRef } from '@nestjs/core';
import { releaseHeldSales } from 'src/core/sale/quotation/payment-hold';
import {
  recordSplit,
  splitInstallment,
  undoSplit,
  type SplitResult,
} from '../utils/installment-split';
import { OfxError, businessDaysBetween, parseOfx } from './ofx';
import { PdfPasswordError, readPdf } from './card-invoice/pdf-text';
import {
  CardInvoiceError,
  isSantander,
  parseSantander,
} from './card-invoice/santander';
import {
  ConciliationCreateDto,
  ConciliationFilterDto,
  ConciliationLiquidateDto,
  ConciliationMatchDto,
  ConciliationSettleDto,
  ConciliationTransferDto,
} from './dto/conciliation.dto';
import { PayableService } from '../payable/payable.service';
import { ReceivableService } from '../receivable/receivable.service';
import { FinancialHistoryService } from '../history/history.service';
import { PlanControlService } from '../../plan/plan-control.service';

import { rankByName, usefulMemoKey } from './conciliation-name';
import { decideMatch } from './conciliation-decision';
import { guessCategory, plain } from './conciliation-category-guess';

type Tx = Prisma.TransactionClient;

const bad = (message: string): never => {
  throw new BadRequestException(message);
};

const LINE_NOT_FOUND = 'Linha do extrato não encontrada';

/** A linha de pagamento na fatura do cartão ("PAGAMENTO DE FATURA"). */
const isInvoicePayment = (memo: string) => /^\s*pagamento\b/i.test(memo);

/** Até 3 dias úteis o sistema reconhece; até 10 dias, só sugere. */
const SUGGEST_DAYS = 10;
// A outra ponta da transferência entre as contas: o PIX cai no mesmo dia;
// a folga cobre o fim de semana e o feriado
const PAIR_DAYS = 3;
// As contas em aberto que a busca mostra de uma vez
const OPEN_LIMIT = 30;

/** "102,50", "1.020,00" e "102.5" → centavos; o que não é valor, nulo */
const searchCents = (text: string) => {
  const clean = text.replace(/[R$\s]/g, '');
  if (!/^\d{1,3}(\.\d{3})*(,\d{1,2})?$|^\d+([.,]\d{1,2})?$/.test(clean)) {
    return null;
  }
  const normalized = clean.includes(',')
    ? clean.replace(/\./g, '').replace(',', '.')
    : clean;
  const value = Number(normalized);
  return Number.isFinite(value) ? Math.round(value * 100) : null;
};

const addDays = (day: string, days: number) => {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date;
};

/** O dia (AAAA-MM-DD) da coluna DATE do extrato. */
const lineDay = (date: Date) => date.toISOString().slice(0, 10);

/** O nome da linha que baixou mais de uma conta diz quantas foram a mais. */
const withExtras = (name: string | null, extras: number) =>
  name && extras > 0
    ? `${name} · mais ${extras} ${extras === 1 ? 'conta' : 'contas'}`
    : name;

/** O valor esperado de uma parcela, em centavos: o dela mais o acréscimo. */
const expectedCents = (installment: {
  amount: number;
  additionalFee?: number | null;
}) => Math.round(installment.amount + (installment.additionalFee ?? 0));

const INSTALLMENT_TO_SETTLE = {
  amount: true,
  additionalFee: true,
  status: true,
  paymentConditionId: true,
} as const;

/** O que a baixa exige do título, conferido antes de baixar a primeira conta. */
const TITLE_TO_SETTLE = {
  select: { natureId: true, subCategoryId: true, description: true },
} as const;

/** O que o sistema tem e o extrato pode casar: lançamento ou parcela prevista. */
type Candidate = {
  kind: 'transaction' | 'receivable' | 'payable';
  id: string;
  day: string;
  /**
   * O vencimento da parcela provisionada antes de vencer (o cartão parcelado
   * recebido de uma vez, 02/01/2027): o dinheiro dela cai perto do
   * vencimento, meses depois da provisão. Os dois dias valem para casar
   */
  dueDay?: string;
  amount: number;
  description: string;
  /** client:<id> ou supplier:<id>: quem paga ou recebe o título */
  party: string | null;
  partyName: string | null;
};

/** O dia da provisão e, na parcela provisionada antes de vencer, o vencimento. */
const provisionedDays = (row: {
  provisionDate: Date | null;
  dueDate: Date;
}) => {
  const day = calendarDayKey(row.provisionDate ?? row.dueDate);
  const dueDay = calendarDayKey(row.dueDate);
  return dueDay > day ? { day, dueDay } : { day };
};

/** Os dias em que o candidato pode aparecer no extrato. */
const daysOf = (candidate: Candidate) =>
  candidate.dueDay ? [candidate.day, candidate.dueDay] : [candidate.day];

/** Quantos dias separam o candidato da linha do extrato, pelo dia mais perto. */
const distanceOf = (candidate: Candidate, day: string) =>
  Math.min(
    ...daysOf(candidate).map((own) =>
      Math.abs((new Date(own).getTime() - new Date(day).getTime()) / 86400000),
    ),
  );

type Party = { id: string; name: string | null } | null | undefined;
const partyOf = (client: Party, supplier: Party) =>
  client
    ? { party: `client:${client.id}`, partyName: client.name }
    : supplier
      ? { party: `supplier:${supplier.id}`, partyName: supplier.name }
      : { party: null, partyName: null };

// Os lançamentos e as parcelas já estão em centavos, como a linha do OFX
// (17/11/2026: antes multiplicava por 100 e nada casava com a baixa antiga)
const signed = (type: TransactionType, amount: number) =>
  (INCOMING.includes(type) ? 1 : -1) * Math.round(amount);

/**
 * A conciliação com o extrato (CX-6): o OFX importado não duplica (FITID);
 * cada linha casa com o lançamento do sistema pelo valor e pela data (até 3
 * dias úteis e com par único, o sistema reconhece; acima disso, sugere);
 * nada é baixado sozinho: a parcela reconhecida vira realizada quando a
 * pessoa confirma (revisão de 17/11/2026, decisão 5);
 * o que sobra fica em duas listas, e a linha que só está no extrato vira
 * lançamento na própria tela. O depósito da operadora liquida o cartão, com
 * a diferença na taxa.
 */
@Injectable()
export class ConciliationService {
  private readonly logger = new Logger(ConciliationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cashDay: CashDayService,
    private readonly moduleRef: ModuleRef,
  ) {}

  private async account(companyId: string, id: string) {
    const account = await this.prisma.bankAccount.findFirst({
      where: { id, companyId, isActive: true },
      select: {
        id: true,
        name: true,
        kind: true,
        settlementAccountId: true,
        creditLimit: true,
        cashControl: true,
        openingBalance: true,
        openingDate: true,
      },
    });
    if (!account) throw new NotFoundException('Conta não encontrada');
    return account;
  }

  /** Os lançamentos e as parcelas previstas da conta já casados. */
  private async linked(bankAccountId: string) {
    const rows = await this.prisma.bankStatementLine.findMany({
      where: {
        bankAccountId,
        status: { in: ['MATCHED', 'CREATED', 'SUGGESTED'] },
      },
      select: {
        transactionId: true,
        receivableInstallmentId: true,
        payableInstallmentId: true,
        extraTransactionIds: true,
      },
    });
    return new Set(
      rows.flatMap((row) =>
        [
          row.transactionId,
          row.receivableInstallmentId,
          row.payableInstallmentId,
          // "Pagar mais de uma conta": os lançamentos das outras contas
          ...(row.extraTransactionIds ?? []),
        ].filter((id): id is string => !!id),
      ),
    );
  }

  /** O que o sistema tem na conta entre os dois dias, ainda sem casar. */
  private async candidates(
    bankAccountId: string,
    from: string,
    to: string,
  ): Promise<Candidate[]> {
    const gte = addDays(from, -SUGGEST_DAYS);
    const lte = addDays(to, SUGGEST_DAYS);
    const used = await this.linked(bankAccountId);
    const [transactions, receivables, payables] = await Promise.all([
      this.prisma.transaction.findMany({
        where: {
          bankAccountId,
          awaitingApproval: false,
          OR: [
            { operationDate: { gte, lte } },
            { operationDate: null, transactionDate: { gte, lte } },
          ],
        },
        select: {
          id: true,
          type: true,
          amount: true,
          description: true,
          operationDate: true,
          transactionDate: true,
          // De quem é o lançamento, para o nome do extrato (AC-1)
          receivableInstallment: {
            take: 1,
            select: {
              receivable: {
                select: { client: { select: { id: true, name: true } } },
              },
            },
          },
          payableInstallment: {
            take: 1,
            select: {
              payable: {
                select: { supplier: { select: { id: true, name: true } } },
              },
            },
          },
        },
      }),
      // Recebido por PIX ou cartão, previsto na conta: casar o realiza
      this.prisma.receivableInstallment.findMany({
        where: {
          bankAccountId,
          status: 'PROVISIONED',
          OR: [
            { provisionDate: { gte, lte } },
            { provisionDate: null, dueDate: { gte, lte } },
            // Provisionada antes da janela e com o vencimento nela: a
            // parcela do cartão parcelado, no mês em que o dinheiro cai
            { provisionDate: { lt: gte }, dueDate: { gte, lte } },
          ],
        },
        select: {
          id: true,
          amount: true,
          paidAmount: true,
          provisionDate: true,
          dueDate: true,
          receivable: {
            select: {
              description: true,
              client: { select: { id: true, name: true } },
            },
          },
        },
      }),
      this.prisma.payableInstallment.findMany({
        where: {
          bankAccountId,
          status: 'PROVISIONED',
          OR: [
            { provisionDate: { gte, lte } },
            { provisionDate: null, dueDate: { gte, lte } },
            // Provisionada antes da janela e com o vencimento nela: a
            // parcela do cartão parcelado, no mês em que o dinheiro cai
            { provisionDate: { lt: gte }, dueDate: { gte, lte } },
          ],
        },
        select: {
          id: true,
          amount: true,
          paidAmount: true,
          provisionDate: true,
          dueDate: true,
          payable: {
            select: {
              description: true,
              supplier: { select: { id: true, name: true } },
            },
          },
        },
      }),
    ]);
    return [
      ...transactions.map((row) => ({
        kind: 'transaction' as const,
        id: row.id,
        day: dayOf(row.operationDate ?? row.transactionDate),
        amount: signed(row.type, row.amount),
        description: row.description ?? '',
        ...partyOf(
          row.receivableInstallment[0]?.receivable?.client,
          row.payableInstallment[0]?.payable?.supplier,
        ),
      })),
      ...receivables.map((row) => ({
        kind: 'receivable' as const,
        id: row.id,
        ...provisionedDays(row),
        amount: Math.round(row.paidAmount ?? row.amount),
        description: `Previsto · ${row.receivable?.description ?? ''}`,
        ...partyOf(row.receivable?.client, null),
      })),
      ...payables.map((row) => ({
        kind: 'payable' as const,
        id: row.id,
        ...provisionedDays(row),
        amount: -Math.round(row.paidAmount ?? row.amount),
        description: `Previsto · ${row.payable?.description ?? ''}`,
        ...partyOf(null, row.payable?.supplier),
      })),
    ].filter((row) => !used.has(row.id));
  }

  /**
   * A parcela prevista que o extrato confirmou vira realizada (CX-6.4): o
   * lançamento entra na conta, no dia do extrato.
   */
  private async realize(
    tx: Tx,
    kind: 'receivable' | 'payable',
    installmentId: string,
    bankAccountId: string,
    day: string,
    // O valor do extrato, na confirmação da sugestão: a parcela editada
    // depois da importação não é realizada com outro valor
    expectedCents?: number,
  ) {
    const date = new Date(`${day}T12:00:00Z`);
    const target = await baixaTarget(tx, bankAccountId, date);
    // Só a parcela ainda prevista: a baixada à mão ou cancelada depois da
    // importação não ganha um segundo lançamento
    const pending =
      kind === 'receivable'
        ? await tx.receivableInstallment.findFirst({
            where: { id: installmentId, status: 'PROVISIONED' },
            select: { amount: true, paidAmount: true },
          })
        : await tx.payableInstallment.findFirst({
            where: { id: installmentId, status: 'PROVISIONED' },
            select: { amount: true, paidAmount: true },
          });
    if (!pending) bad('A parcela já foi baixada ou cancelada');
    if (
      expectedCents !== undefined &&
      Math.round(pending!.paidAmount ?? pending!.amount) !== expectedCents
    ) {
      bad('O valor da parcela mudou desde a importação: case à mão');
    }
    const claimed =
      kind === 'receivable'
        ? await tx.receivableInstallment.updateMany({
            where: { id: installmentId, status: 'PROVISIONED' },
            data: { status: 'PAID', paidDate: date },
          })
        : await tx.payableInstallment.updateMany({
            where: { id: installmentId, status: 'PROVISIONED' },
            data: { status: 'PAID', paidDate: date },
          });
    if (!claimed.count) bad('A parcela já foi baixada ou cancelada');
    if (kind === 'receivable') {
      const installment = await tx.receivableInstallment.findUniqueOrThrow({
        where: { id: installmentId },
        select: {
          id: true,
          amount: true,
          paidAmount: true,
          installmentNumber: true,
          receivable: { select: { description: true } },
        },
      });
      const amount = installment.paidAmount ?? installment.amount;
      const created = await tx.transaction.create({
        data: {
          type: 'INCOME',
          amount,
          description: `Recebimento da parcela ${installment.installmentNumber} - ${installment.receivable?.description ?? ''}`,
          transactionDate: date,
          operationDate: date,
          bankAccountId,
          cashRegisterId: target.id,
          retroactive: target.retroactive,
        },
      });
      await tx.receivableInstallment.update({
        where: { id: installmentId },
        data: { status: 'PAID', paidDate: date, transactionId: created.id },
      });
      if (target.id) {
        await tx.cashRegister.update({
          where: { id: target.id },
          data: { totalIncomes: { increment: amount } },
        });
      }
      return created.id;
    }
    const installment = await tx.payableInstallment.findUniqueOrThrow({
      where: { id: installmentId },
      select: {
        id: true,
        amount: true,
        paidAmount: true,
        installmentNumber: true,
        payable: { select: { description: true } },
      },
    });
    const amount = installment.paidAmount ?? installment.amount;
    const created = await tx.transaction.create({
      data: {
        type: 'OUTCOME',
        amount,
        description: `Pagamento da parcela ${installment.installmentNumber} - ${installment.payable?.description ?? ''}`,
        transactionDate: date,
        operationDate: date,
        bankAccountId,
        cashRegisterId: target.id,
        retroactive: target.retroactive,
      },
    });
    await tx.payableInstallment.update({
      where: { id: installmentId },
      data: { status: 'PAID', paidDate: date, transactionId: created.id },
    });
    if (target.id) {
      await tx.cashRegister.update({
        where: { id: target.id },
        data: { totalOutcomes: { increment: amount } },
      });
    }
    return created.id;
  }

  /**
   * O que vem depois de a conciliação realizar a parcela provisionada
   * (01/01/2027): o título passa a Pago quando esta era a última parcela, e
   * o histórico guarda quem conciliou. Antes o título seguia Pendente e o
   * histórico parava na baixa, como se ninguém tivesse compensado. Nada aqui
   * desfaz a conciliação, que já está gravada.
   */
  private async afterRealized(
    kind: 'receivable' | 'payable',
    installmentId: string,
    actor: CashActor,
  ) {
    try {
      const history = this.moduleRef.get(FinancialHistoryService, {
        strict: false,
      });
      const select = {
        installmentNumber: true,
        amount: true,
        paidAmount: true,
        paidDate: true,
        bankAccount: { select: { name: true } },
      };
      if (kind === 'receivable') {
        const row = await this.prisma.receivableInstallment.findUnique({
          where: { id: installmentId },
          select: { ...select, receivableId: true },
        });
        if (!row) return;
        await this.moduleRef
          .get(ReceivableService, { strict: false })
          .updateReceivableStatus(row.receivableId);
        if (!actor.id) return;
        await history.createReceivableHistory({
          receivableId: row.receivableId,
          action: 'COMPENSATE',
          description: history.getConciliationDescription(
            row.installmentNumber,
          ),
          metadata: {
            installmentNumber: row.installmentNumber,
            bankAccountName: row.bankAccount?.name,
            paidAmount: row.paidAmount ?? row.amount,
            paidDate: row.paidDate,
            conciliation: true,
          },
          createdBy: actor.id,
          createdByName: actor.name,
        });
        return;
      }
      const row = await this.prisma.payableInstallment.findUnique({
        where: { id: installmentId },
        select: { ...select, payableId: true },
      });
      if (!row) return;
      await this.moduleRef
        .get(PayableService, { strict: false })
        .updatePayableStatus(row.payableId);
      if (!actor.id) return;
      await history.createPayableHistory({
        payableId: row.payableId,
        action: 'COMPENSATE',
        description: history.getConciliationDescription(row.installmentNumber),
        metadata: {
          installmentNumber: row.installmentNumber,
          bankAccountName: row.bankAccount?.name,
          paidAmount: row.paidAmount ?? row.amount,
          paidDate: row.paidDate,
          conciliation: true,
        },
        createdBy: actor.id,
        createdByName: actor.name,
      });
    } catch (error) {
      this.logger.error(
        `Parcela ${installmentId} realizada pela conciliação, mas o registro depois dela falhou: ${error?.message}`,
      );
    }
  }

  /**
   * Importa o OFX da conta: as linhas já importadas (pelo FITID) ficam de
   * fora, e as novas casam sozinhas pelo valor e pela data.
   */
  async importOfx(
    companyId: string,
    bankAccountId: string,
    content: string,
    fileName: string | null,
    actor: CashActor,
  ) {
    const account = await this.account(companyId, bankAccountId);
    if (account.kind === 'CARD') {
      bad(
        'A operadora de cartão se concilia pelo extrato do banco: importe o extrato da conta em que o depósito cai',
      );
    }
    let statement: ReturnType<typeof parseOfx>;
    try {
      statement = parseOfx(content);
    } catch (error) {
      if (error instanceof OfxError) bad(error.message);
      throw error;
    }
    if (!statement.lines.length) bad('O extrato não tem lançamentos');
    return this.store(
      companyId,
      bankAccountId,
      statement.lines,
      fileName,
      actor,
    );
  }

  /**
   * Guarda as linhas novas (as já importadas, pelo FITID, ficam de fora) e
   * casa sozinho o que der.
   */
  private async store(
    companyId: string,
    bankAccountId: string,
    lines: { fitId: string; date: string; amount: number; memo: string }[],
    fileName: string | null,
    actor: CashActor,
    importId: string = randomUUID(),
  ) {
    const existing = new Set(
      (
        await this.prisma.bankStatementLine.findMany({
          where: {
            bankAccountId,
            fitId: { in: lines.map((line) => line.fitId) },
          },
          select: { fitId: true },
        })
      ).map((row) => row.fitId),
    );
    const fresh = lines.filter((line) => !existing.has(line.fitId));
    if (fresh.length) {
      await this.prisma.bankStatementLine.createMany({
        data: fresh.map((line) => ({
          companyId,
          bankAccountId,
          fitId: line.fitId,
          date: new Date(`${line.date}T00:00:00Z`),
          amount: line.amount,
          memo: line.memo,
          importId,
          fileName,
          importedByName: actor.name,
        })),
        skipDuplicates: true,
      });
    }
    const result = await this.autoMatch(
      companyId,
      bankAccountId,
      importId,
      actor,
    );
    return {
      imported: fresh.length,
      duplicates: lines.length - fresh.length,
      ...result,
    };
  }

  /**
   * A fatura do cartão de crédito em PDF (CX-7): a senha só abre o arquivo e
   * não é guardada. As linhas entram como as do extrato e casam do mesmo
   * jeito; as datas e o resumo da fatura ficam guardados. Na primeira fatura
   * de um cartão sem nenhum lançamento, o saldo inicial vira o da fatura
   * anterior, para o saldo do sistema fechar com o do banco.
   */
  async importCardInvoice(
    companyId: string,
    bankAccountId: string,
    data: Buffer,
    password: string | null,
    fileName: string | null,
    actor: CashActor,
  ) {
    const account = await this.account(companyId, bankAccountId);
    if (account.kind !== 'CREDIT') {
      bad(
        'A fatura em PDF é importada na conta do cartão de crédito. Para o extrato do banco, use o arquivo OFX',
      );
    }
    let pdf: Awaited<ReturnType<typeof readPdf>>;
    try {
      pdf = await readPdf(data, password);
    } catch (error) {
      if (error instanceof PdfPasswordError) {
        throw new BadRequestException({
          message: error.message,
          code: error.wrong ? 'PDF_PASSWORD_WRONG' : 'PDF_PASSWORD',
        });
      }
      bad('Não consegui abrir o PDF da fatura');
    }
    if (!isSantander(pdf!.text)) {
      bad(
        'Por enquanto o sistema lê a fatura do cartão do Santander. Para a fatura de outro banco, fale com o suporte',
      );
    }
    let invoice: ReturnType<typeof parseSantander>;
    try {
      invoice = parseSantander(pdf!);
    } catch (error) {
      if (error instanceof CardInvoiceError) bad(error.message);
      throw error;
    }
    if (!invoice.lines.length) bad('A fatura não tem lançamentos');

    // O cartão sem nenhum lançamento começa com a dívida da fatura anterior
    let openingSet = false;
    const [transactions, lines] = await Promise.all([
      this.prisma.transaction.count({ where: { bankAccountId } }),
      this.prisma.bankStatementLine.count({ where: { bankAccountId } }),
    ]);
    if (!transactions && !lines) {
      const first = invoice.lines.map((line) => line.date).sort()[0];
      await this.prisma.bankAccount.update({
        where: { id: bankAccountId },
        data: {
          openingBalance: -invoice.previousBalance,
          openingDate: new Date(`${first}T00:00:00Z`),
        },
      });
      openingSet = true;
    }

    // A fatura importada de novo continua a mesma: as linhas novas entram
    // na importação dela, e não numa solta (25/12/2026)
    const closingDate = new Date(`${invoice.closingDate}T00:00:00Z`);
    const existing = await this.prisma.creditCardInvoice.findFirst({
      where: { bankAccountId, closingDate },
      select: { importId: true },
    });
    const importId = existing?.importId ?? randomUUID();
    const result = await this.store(
      companyId,
      bankAccountId,
      invoice.lines,
      fileName,
      actor,
      importId,
    );
    const summary = {
      dueDate: new Date(`${invoice.dueDate}T00:00:00Z`),
      nextClosingDate: invoice.nextClosingDate
        ? new Date(`${invoice.nextClosingDate}T00:00:00Z`)
        : null,
      previousBalance: invoice.previousBalance,
      payments: invoice.payments,
      charges: invoice.charges,
      total: invoice.total,
      minimumPayment: invoice.minimumPayment,
      issuer: invoice.issuer,
    };
    await this.prisma.creditCardInvoice.upsert({
      where: { bankAccountId_closingDate: { bankAccountId, closingDate } },
      create: {
        companyId,
        bankAccountId,
        closingDate,
        ...summary,
        importId,
        fileName,
        importedByName: actor.name,
      },
      update: summary,
    });
    await this.placeOnInvoice(bankAccountId, importId);
    return {
      ...result,
      openingSet,
      invoice: {
        closingDate: invoice.closingDate,
        dueDate: invoice.dueDate,
        nextClosingDate: invoice.nextClosingDate,
        previousBalance: invoice.previousBalance,
        payments: invoice.payments,
        charges: invoice.charges,
        total: invoice.total,
        minimumPayment: invoice.minimumPayment,
      },
    };
  }

  /** Casa as linhas da importação: sozinho até 3 dias úteis, senão sugere. */
  private async autoMatch(
    companyId: string,
    bankAccountId: string,
    importId: string,
    actor: CashActor,
  ) {
    const lines = await this.prisma.bankStatementLine.findMany({
      where: { companyId, bankAccountId, importId, status: 'UNMATCHED' },
      orderBy: { date: 'asc' },
    });
    if (!lines.length) return { matched: 0, suggested: 0, unmatched: 0 };
    const days = lines.map((line) => lineDay(line.date));
    const pool = await this.candidates(
      bankAccountId,
      days[0],
      days[days.length - 1],
    );
    // O que a empresa já conciliou com cada texto do banco (AC-2)
    const keys = [
      ...new Set(
        lines
          .map((line) => usefulMemoKey(line.memo))
          .filter((key): key is string => !!key),
      ),
    ];
    const remembered = new Map(
      keys.length
        ? (
            await this.prisma.conciliationMemory.findMany({
              where: { companyId, memoKey: { in: keys }, party: { not: null } },
              select: { memoKey: true, party: true },
            })
          ).map((row) => [row.memoKey, row.party])
        : [],
    );
    let matched = 0;
    let suggested = 0;
    for (const line of lines) {
      const day = lineDay(line.date);
      const byDate = pool
        .filter((candidate) => candidate.amount === line.amount)
        .map((candidate) => ({
          candidate,
          distance: distanceOf(candidate, day),
        }))
        .filter((option) => option.distance <= SUGGEST_DAYS)
        .sort((a, b) => a.distance - b.distance);
      // Com mais de um título do mesmo valor, o nome do extrato desempata:
      // primeiro a memória, depois o nome parecido (AC-1, AC-2)
      const options = rankByName(
        line.memo,
        byDate,
        remembered.get(usefulMemoKey(line.memo) ?? '') ?? null,
      );
      const best = options[0]?.candidate;
      if (!best) continue;
      pool.splice(pool.indexOf(best), 1);
      // Nada é baixado sozinho (revisão de 17/11/2026, decisão 5): a parcela
      // com par único e até 3 dias úteis fica reconhecida, e a baixa só sai
      // na confirmação. Com mais de um par, ou com o nome ou a memória por
      // cima da data mais perto, é só sugestão. O lançamento já realizado
      // não tem baixa a fazer: reconhecido, casa de vez
      const decision = decideMatch({
        kind: best.kind,
        pairs: options.length,
        overrodeDate:
          options[0].reason !== null && best !== byDate[0]?.candidate,
        businessDays: Math.min(
          ...daysOf(best).map((own) => businessDaysBetween(own, day)),
        ),
        reason: options[0].reason,
      });
      const matchedNow = decision.status === 'MATCHED';
      await this.prisma.$transaction(async (tx) => {
        await tx.bankStatementLine.update({
          where: { id: line.id },
          data: {
            status: decision.status,
            matchReason: decision.reason,
            transactionId: best.kind === 'transaction' ? best.id : null,
            receivableInstallmentId:
              decision.keepInstallment && best.kind === 'receivable'
                ? best.id
                : null,
            payableInstallmentId:
              decision.keepInstallment && best.kind === 'payable'
                ? best.id
                : null,
            ...(matchedNow
              ? { matchedAt: new Date(), matchedByName: actor.name }
              : {}),
          },
        });
        // A memória só aprende sem dúvida (um par só, casado de vez); a
        // parcela reconhecida ensina quando a pessoa confirma
        if (decision.remember) {
          await this.remember(tx, companyId, line.memo, best);
        }
      });
      if (matchedNow) matched++;
      else suggested++;
    }
    return {
      matched,
      suggested,
      unmatched: lines.length - matched - suggested,
    };
  }

  /**
   * As linhas do extrato no período e o que o sistema tem na conta sem
   * casar: as duas listas que sobram (CX-6.4).
   */
  async list(companyId: string, filter: ConciliationFilterDto) {
    const account = await this.account(companyId, filter.bankAccountId);
    // No cartão de crédito, uma fatura por vez (CX-7): a escolhida ou, sem
    // escolha nem período, a última importada. As linhas são as da
    // importação dela, que podem ter mais de um mês
    const shown =
      account.kind === 'CREDIT' && !filter.from && !filter.to
        ? await this.prisma.creditCardInvoice.findFirst({
            where: {
              bankAccountId: account.id,
              ...(filter.invoiceId ? { id: filter.invoiceId } : {}),
            },
            orderBy: { closingDate: 'desc' },
            select: { id: true, importId: true },
          })
        : null;
    if (filter.invoiceId && !shown) {
      throw new NotFoundException('Fatura não encontrada');
    }
    const invoiceLines = shown
      ? await this.prisma.bankStatementLine.findMany({
          where: { bankAccountId: account.id, importId: shown.importId },
          orderBy: [{ date: 'asc' }, { importedAt: 'asc' }],
        })
      : [];
    const byInvoice = invoiceLines.length > 0;
    const last = byInvoice
      ? null
      : await this.prisma.bankStatementLine.findFirst({
          where: { bankAccountId: account.id },
          orderBy: { date: 'desc' },
          select: { date: true },
        });
    const to = byInvoice
      ? lineDay(invoiceLines[invoiceLines.length - 1].date)
      : (filter.to ?? (last ? lineDay(last.date) : dayOf(new Date())));
    const from = byInvoice
      ? lineDay(invoiceLines[0].date)
      : (filter.from ?? lineDay(addDays(to, -30)));
    const lines = byInvoice
      ? invoiceLines
      : await this.prisma.bankStatementLine.findMany({
          where: {
            bankAccountId: account.id,
            date: {
              gte: new Date(`${from}T00:00:00Z`),
              lte: new Date(`${to}T00:00:00Z`),
            },
          },
          orderBy: [{ date: 'asc' }, { importedAt: 'asc' }],
        });
    // Com "Pagar mais de uma conta", os lançamentos das outras contas também
    const transactionIds = lines
      .flatMap((line) => [line.transactionId, ...line.extraTransactionIds])
      .filter((id): id is string => !!id);
    const linkedRows = transactionIds.length
      ? await this.prisma.transaction.findMany({
          where: { id: { in: transactionIds } },
          select: {
            id: true,
            description: true,
            subCategoryId: true,
            amount: true,
          },
        })
      : [];
    const names = new Map(linkedRows.map((row) => [row.id, row.description]));
    // No cartão de crédito: as compras da fatura somadas por categoria
    // (25/12/2026), só das linhas já casadas ou lançadas
    const categoryOf = new Map(
      linkedRows.map((row) => [row.id, row.subCategoryId]),
    );
    const spent = new Map<string, number>();
    if (account.kind === 'CREDIT') {
      const amountOf = new Map(
        linkedRows.map((row) => [row.id, Math.abs(row.amount)]),
      );
      for (const line of lines) {
        if (line.amount >= 0 || !line.transactionId) continue;
        if (line.status !== 'MATCHED' && line.status !== 'CREATED') continue;
        // A compra que pagou mais de uma conta: cada conta soma na categoria
        // dela, e o resto da linha fica com a primeira
        let rest = -line.amount;
        for (const extraId of line.extraTransactionIds) {
          const value = Math.min(amountOf.get(extraId) ?? 0, rest);
          if (!value) continue;
          const extraKey = categoryOf.get(extraId) ?? '';
          spent.set(extraKey, (spent.get(extraKey) ?? 0) + value);
          rest -= value;
        }
        const key = categoryOf.get(line.transactionId) ?? '';
        spent.set(key, (spent.get(key) ?? 0) + rest);
      }
    }
    const spentNames = spent.size
      ? await this.prisma.subCategory.findMany({
          where: { companyId, id: { in: [...spent.keys()].filter(Boolean) } },
          select: { id: true, description: true },
        })
      : [];
    const byCategory = [...spent.entries()]
      .map(([id, value]) => ({
        id: id || null,
        name: spentNames.find((row) => row.id === id)?.description ?? null,
        value,
      }))
      .sort((a, b) => b.value - a.value);
    // A parcela reconhecida ou sugerida, ainda não baixada: o nome dela na
    // linha, para a pessoa saber o que vai confirmar
    const receivableIds = lines
      .map((line) => line.receivableInstallmentId)
      .filter((id): id is string => !!id);
    const payableIds = lines
      .map((line) => line.payableInstallmentId)
      .filter((id): id is string => !!id);
    const [receivableRows, payableRows] = await Promise.all([
      receivableIds.length
        ? this.prisma.receivableInstallment.findMany({
            where: { id: { in: receivableIds } },
            select: { id: true, receivable: { select: { description: true } } },
          })
        : [],
      payableIds.length
        ? this.prisma.payableInstallment.findMany({
            where: { id: { in: payableIds } },
            select: { id: true, payable: { select: { description: true } } },
          })
        : [],
    ]);
    const installmentNames = new Map<string, string>([
      ...receivableRows.map(
        (row) =>
          [row.id, `Previsto · ${row.receivable?.description ?? ''}`] as const,
      ),
      ...payableRows.map(
        (row) =>
          [row.id, `Previsto · ${row.payable?.description ?? ''}`] as const,
      ),
    ]);
    // O previsto entra na lista pelo dia que cai no período: o da provisão
    // ou, na parcela provisionada antes de vencer, o do vencimento
    const inPeriod = (day: string) => day >= from && day <= to;
    const pool = (await this.candidates(account.id, from, to))
      .filter((row) => daysOf(row).some(inPeriod))
      .map(({ dueDay, ...row }) => ({
        ...row,
        day: dueDay && inPeriod(dueDay) ? dueDay : row.day,
      }));
    // As operadoras que depositam nesta conta (12/11/2026): a liquidação do
    // cartão já as sugere
    const settlingCards = await this.prisma.bankAccount.findMany({
      where: {
        companyId,
        kind: 'CARD',
        isActive: true,
        settlementAccountId: account.id,
      },
      select: { id: true, name: true, operator: true },
      orderBy: { name: 'asc' },
    });
    // A categoria que a empresa já deu ao mesmo texto (CX-7): a linha que
    // sobrou já vem com ela
    const categories = await this.rememberedCategories(
      companyId,
      lines.filter((line) => line.status === 'UNMATCHED').map((l) => l.memo),
    );
    // A transferência que a empresa já fez com o mesmo texto, e o pagamento
    // da fatura, que vem da conta que paga o cartão
    const transfers = await this.rememberedTransfers(
      companyId,
      account,
      lines.filter((line) => line.status === 'UNMATCHED'),
    );
    // A despesa que a empresa ainda não classificou vem com a categoria
    // provável pelo nome da loja (CX-7.9): só sugestão
    const guesses = await this.guessedCategories(
      companyId,
      lines.filter(
        (line) =>
          line.status === 'UNMATCHED' &&
          line.amount < 0 &&
          !transfers.has(line.id) &&
          !categories.has(usefulMemoKey(line.memo) ?? ''),
      ),
    );
    // No cartão de crédito: as faturas importadas e a conta que paga
    const invoices =
      account.kind === 'CREDIT'
        ? await this.prisma.creditCardInvoice.findMany({
            where: { bankAccountId: account.id },
            orderBy: { closingDate: 'desc' },
            take: 12,
          })
        : [];
    // Quantas linhas de cada fatura ainda pedem uma decisão (25/12/2026):
    // sem nenhuma, a fatura está conferida
    const counted = invoices.length
      ? await this.prisma.bankStatementLine.groupBy({
          by: ['importId', 'status'],
          where: {
            bankAccountId: account.id,
            importId: { in: invoices.map((invoice) => invoice.importId) },
          },
          _count: { _all: true },
        })
      : [];
    const countOf = (importId: string, open: boolean) =>
      counted
        .filter(
          (row) =>
            row.importId === importId &&
            (!open || row.status === 'UNMATCHED' || row.status === 'SUGGESTED'),
        )
        .reduce((sum, row) => sum + row._count._all, 0);
    const credit =
      account.kind === 'CREDIT'
        ? {
            payingAccount: account.settlementAccountId
              ? await this.prisma.bankAccount.findFirst({
                  where: { id: account.settlementAccountId, companyId },
                  select: { id: true, name: true },
                })
              : null,
            creditLimit: account.creditLimit,
            // O que a empresa deve no cartão hoje, em centavos: o saldo da
            // conta com o sinal trocado, como no Controle de caixa
            debt: -(await this.cashDay.accountBalance(account)),
            // A fatura na tela; nula quando a pessoa escolheu um período
            shownInvoiceId: byInvoice ? shown!.id : null,
            // As compras na tela por categoria, em centavos, da maior à menor
            byCategory,
            invoices: invoices.map((invoice) => ({
              id: invoice.id,
              closingDate: lineDay(invoice.closingDate),
              dueDate: lineDay(invoice.dueDate),
              nextClosingDate: invoice.nextClosingDate
                ? lineDay(invoice.nextClosingDate)
                : null,
              previousBalance: invoice.previousBalance,
              payments: invoice.payments,
              charges: invoice.charges,
              total: invoice.total,
              minimumPayment: invoice.minimumPayment,
              importId: invoice.importId,
              lineCount: countOf(invoice.importId, false),
              openCount: countOf(invoice.importId, true),
            })),
          }
        : null;
    return {
      account: { id: account.id, name: account.name, kind: account.kind },
      from,
      to,
      settlingCards,
      credit,
      lines: lines.map((line) => ({
        id: line.id,
        date: lineDay(line.date),
        amount: line.amount,
        memo: line.memo,
        status: line.status,
        transactionId: line.transactionId,
        receivableInstallmentId: line.receivableInstallmentId,
        payableInstallmentId: line.payableInstallmentId,
        matchedWith: line.transactionId
          ? withExtras(
              names.get(line.transactionId) ?? null,
              line.extraTransactionIds?.length ?? 0,
            )
          : (installmentNames.get(
              line.receivableInstallmentId ?? line.payableInstallmentId ?? '',
            ) ?? null),
        matchedBy: line.matchedByName,
        // Reconhecida pelo histórico (MEMORY) ou pelo nome (NAME)
        reason: line.matchReason,
        suggestedCategory:
          line.status === 'UNMATCHED'
            ? (categories.get(usefulMemoKey(line.memo) ?? '') ??
              guesses.get(line.id) ??
              null)
            : null,
        suggestedTransfer: transfers.get(line.id) ?? null,
      })),
      // No sistema e não no extrato (CX-6.4): o que não caiu
      systemOnly: pool.sort((a, b) => a.day.localeCompare(b.day)),
    };
  }

  /**
   * A compra do cartão de crédito sai do banco no vencimento da fatura
   * (CX-7.7): a parcela da linha guarda essa data, e o fluxo por data de
   * pagamento a posiciona ali. A data da compra continua no vencimento da
   * parcela e no lançamento.
   */
  private async placeOnInvoice(bankAccountId: string, importId: string) {
    const invoice = await this.prisma.creditCardInvoice.findFirst({
      where: { bankAccountId, importId },
      select: { dueDate: true },
    });
    if (!invoice) return;
    const lines = await this.prisma.bankStatementLine.findMany({
      where: { bankAccountId, importId, transactionId: { not: null } },
      select: { transactionId: true, extraTransactionIds: true },
    });
    // "Pagar mais de uma conta": as outras contas da linha vão junto
    const ids = lines.flatMap((row) => [
      row.transactionId as string,
      ...(row.extraTransactionIds ?? []),
    ]);
    if (!ids.length) return;
    const where = {
      bankAccountId,
      status: 'PAID' as const,
      transactionId: { in: ids },
    };
    const data = { provisionDate: invoice.dueDate };
    await this.prisma.payableInstallment.updateMany({ where, data });
    await this.prisma.receivableInstallment.updateMany({ where, data });
  }

  private async line(companyId: string, id: string) {
    const line = await this.prisma.bankStatementLine.findFirst({
      where: { id, companyId },
    });
    if (!line) throw new NotFoundException(LINE_NOT_FOUND);
    return line;
  }

  /**
   * Guarda o texto do banco com o cliente ou fornecedor do lançamento
   * conciliado (AC-2). O lançamento sem pessoa e o texto sem palavra de
   * verdade não viram memória; conciliar com outra pessoa troca a lembrança.
   */
  private async remember(
    tx: Tx,
    companyId: string,
    memo: string,
    target: { party: string | null; partyName: string | null },
  ) {
    const key = usefulMemoKey(memo);
    if (!key || !target.party) return;
    await tx.conciliationMemory.upsert({
      where: { companyId_memoKey: { companyId, memoKey: key } },
      create: {
        companyId,
        memoKey: key,
        party: target.party,
        partyName: target.partyName,
      },
      update: {
        party: target.party,
        partyName: target.partyName,
        hits: { increment: 1 },
      },
    });
  }

  /** As categorias lembradas para os textos do extrato (CX-7). */
  private async rememberedCategories(companyId: string, memos: string[]) {
    const keys = [
      ...new Set(
        memos
          .map((memo) => usefulMemoKey(memo))
          .filter((key): key is string => !!key),
      ),
    ];
    if (!keys.length) {
      return new Map<
        string,
        { natureId: string; categoryId: string; name: string }
      >();
    }
    const rows = await this.prisma.conciliationMemory.findMany({
      where: {
        companyId,
        memoKey: { in: keys },
        subCategoryId: { not: null },
        natureId: { not: null },
      },
      select: { memoKey: true, natureId: true, subCategoryId: true },
    });
    // Só a categoria que ainda existe na empresa
    const alive = rows.length
      ? await this.prisma.subCategory.findMany({
          where: {
            companyId,
            id: { in: rows.map((row) => row.subCategoryId!) },
          },
          select: { id: true, description: true, natureId: true },
        })
      : [];
    const byId = new Map(alive.map((row) => [row.id, row]));
    return new Map(
      rows
        .map((row) => {
          const category = byId.get(row.subCategoryId!);
          return category && category.natureId === row.natureId
            ? ([
                row.memoKey,
                {
                  natureId: row.natureId!,
                  categoryId: category.id,
                  name: category.description ?? '',
                },
              ] as const)
            : null;
        })
        .filter((row): row is NonNullable<typeof row> => !!row),
    );
  }

  /**
   * A categoria provável das despesas ainda sem categoria lembrada (CX-7.9),
   * pelo nome da loja, entre as categorias de despesa ativas da empresa.
   */
  private async guessedCategories(
    companyId: string,
    lines: { id: string; memo: string }[],
  ) {
    const result = new Map<
      string,
      { natureId: string; categoryId: string; name: string; guessed: true }
    >();
    const wanted = lines
      .map((line) => ({ id: line.id, target: guessCategory(line.memo) }))
      .filter((row) => !!row.target);
    if (!wanted.length) return result;
    const options = (
      await this.prisma.subCategory.findMany({
        where: {
          companyId,
          isActive: true,
          nature: { isActive: true, level1: '02' },
        },
        select: { id: true, description: true, natureId: true },
      })
    ).map((row) => ({ ...row, key: plain(row.description ?? '') }));
    for (const row of wanted) {
      const category = options.find((option) =>
        option.key.startsWith(row.target!),
      );
      if (category) {
        result.set(row.id, {
          natureId: category.natureId,
          categoryId: category.id,
          name: category.description ?? '',
          guessed: true,
        });
      }
    }
    return result;
  }

  /**
   * A outra conta da transferência para as linhas que sobraram (CX-7.8):
   * a que a empresa já usou com o mesmo texto do banco. Na fatura do cartão,
   * a linha de pagamento vem com a conta que paga a fatura, mesmo na primeira
   * vez. A categoria lembrada vale antes: o texto tem um destino só.
   */
  private async rememberedTransfers(
    companyId: string,
    account: { id: string; kind: string; settlementAccountId: string | null },
    lines: { id: string; memo: string; amount: number }[],
  ) {
    const result = new Map<string, { accountId: string; name: string }>();
    if (!lines.length) return result;
    const keys = [
      ...new Set(
        lines
          .map((line) => usefulMemoKey(line.memo))
          .filter((key): key is string => !!key),
      ),
    ];
    const rows = keys.length
      ? await this.prisma.conciliationMemory.findMany({
          where: {
            companyId,
            memoKey: { in: keys },
            transferAccountId: { not: null },
            subCategoryId: null,
          },
          select: { memoKey: true, transferAccountId: true },
        })
      : [];
    const paying =
      account.kind === 'CREDIT' ? account.settlementAccountId : null;
    const ids = [
      ...new Set([
        ...rows.map((row) => row.transferAccountId!),
        ...(paying ? [paying] : []),
      ]),
    ].filter((id) => !!id && id !== account.id);
    if (!ids.length) return result;
    // Só a conta que ainda existe, e nunca a operadora (ela é liquidada)
    const alive = new Map(
      (
        await this.prisma.bankAccount.findMany({
          where: {
            companyId,
            id: { in: ids },
            isActive: true,
            kind: { not: 'CARD' },
          },
          select: { id: true, name: true },
        })
      ).map((row) => [row.id, row.name]),
    );
    const byKey = new Map(rows.map((row) => [row.memoKey, row]));
    for (const line of lines) {
      const remembered = byKey.get(usefulMemoKey(line.memo) ?? '');
      const accountId =
        remembered?.transferAccountId ??
        (paying && line.amount > 0 && isInvoicePayment(line.memo)
          ? paying
          : null);
      const name = accountId ? alive.get(accountId) : undefined;
      if (accountId && name !== undefined) {
        result.set(line.id, { accountId, name });
      }
    }
    return result;
  }

  /** Guarda a outra conta da transferência feita pela linha (CX-7.8). */
  private async rememberTransfer(
    companyId: string,
    memo: string,
    transferAccountId: string,
  ) {
    const key = usefulMemoKey(memo);
    if (!key) return;
    await this.prisma.conciliationMemory.upsert({
      where: { companyId_memoKey: { companyId, memoKey: key } },
      create: { companyId, memoKey: key, transferAccountId },
      update: {
        transferAccountId,
        natureId: null,
        subCategoryId: null,
        hits: { increment: 1 },
      },
    });
  }

  /** Guarda a categoria dada ao texto do extrato (CX-7). */
  private async rememberCategory(
    tx: Tx,
    companyId: string,
    memo: string,
    category: { natureId: string | null; id: string },
  ) {
    const key = usefulMemoKey(memo);
    if (!key || !category.natureId) return;
    await tx.conciliationMemory.upsert({
      where: { companyId_memoKey: { companyId, memoKey: key } },
      create: {
        companyId,
        memoKey: key,
        natureId: category.natureId,
        subCategoryId: category.id,
      },
      update: {
        natureId: category.natureId,
        subCategoryId: category.id,
        transferAccountId: null,
        hits: { increment: 1 },
      },
    });
  }

  /** De quem é o lançamento já realizado. */
  private async partyOfTransaction(tx: Tx, transactionId: string | null) {
    if (!transactionId) return { party: null, partyName: null };
    const row = await tx.transaction.findUnique({
      where: { id: transactionId },
      select: {
        receivableInstallment: {
          take: 1,
          select: {
            receivable: {
              select: { client: { select: { id: true, name: true } } },
            },
          },
        },
        payableInstallment: {
          take: 1,
          select: {
            payable: {
              select: { supplier: { select: { id: true, name: true } } },
            },
          },
        },
      },
    });
    return partyOf(
      row?.receivableInstallment[0]?.receivable?.client,
      row?.payableInstallment[0]?.payable?.supplier,
    );
  }

  /** Confirma a sugestão: casa e, sendo parcela prevista, a realiza. */
  async confirm(companyId: string, id: string, actor: CashActor) {
    const line = await this.line(companyId, id);
    if (line.status !== 'SUGGESTED') bad('Esta linha não tem sugestão');
    await this.prisma.$transaction(async (tx) => {
      // Só uma confirmação passa: com duas abas, a segunda encontra a linha
      // já conferida e não realiza a parcela de novo
      const claimed = await tx.bankStatementLine.updateMany({
        where: { id: line.id, companyId, status: 'SUGGESTED' },
        data: { status: 'MATCHED' },
      });
      if (!claimed.count) bad('Esta linha já foi conferida');
      const kind = line.receivableInstallmentId
        ? 'receivable'
        : line.payableInstallmentId
          ? 'payable'
          : null;
      const transactionId = kind
        ? await this.realize(
            tx,
            kind,
            (line.receivableInstallmentId ?? line.payableInstallmentId)!,
            line.bankAccountId,
            lineDay(line.date),
            Math.abs(Math.round(line.amount)),
          )
        : line.transactionId;
      await tx.bankStatementLine.update({
        where: { id: line.id },
        data: {
          status: 'MATCHED',
          transactionId,
          receivableInstallmentId: null,
          payableInstallmentId: null,
          matchedAt: new Date(),
          matchedByName: actor.name,
        },
      });
      await this.remember(
        tx,
        companyId,
        line.memo,
        await this.partyOfTransaction(tx, transactionId),
      );
    });
    if (line.receivableInstallmentId) {
      await releaseHeldSales(this.moduleRef, this.prisma, [
        line.receivableInstallmentId,
      ]);
      await this.afterRealized(
        'receivable',
        line.receivableInstallmentId,
        actor,
      );
    } else if (line.payableInstallmentId) {
      await this.afterRealized('payable', line.payableInstallmentId, actor);
    }
    await this.placeOnInvoice(line.bankAccountId, line.importId);
    return this.lineView(id);
  }

  /**
   * Confirma de uma vez as sugestões da conta (AC-3): cada uma pelo mesmo
   * caminho da confirmação da linha. A que não der certo fica como estava e
   * volta na lista com o motivo.
   */
  async confirmAll(
    companyId: string,
    bankAccountId: string,
    lineIds: string[],
    actor: CashActor,
  ) {
    const account = await this.account(companyId, bankAccountId);
    // Só as linhas que a tela mostrou: as sugestões de outros períodos da
    // conta ficam para quem as conferir
    const lines = await this.prisma.bankStatementLine.findMany({
      where: {
        companyId,
        bankAccountId: account.id,
        status: 'SUGGESTED',
        id: { in: lineIds },
      },
      select: { id: true, memo: true },
      orderBy: { date: 'asc' },
    });
    let confirmed = 0;
    const failed: { id: string; memo: string; message: string }[] = [];
    for (const line of lines) {
      try {
        await this.confirm(companyId, line.id, actor);
        confirmed++;
      } catch (error) {
        failed.push({
          id: line.id,
          memo: line.memo,
          message: (error as Error)?.message ?? 'Não foi possível confirmar',
        });
      }
    }
    return { confirmed, failed };
  }

  /**
   * Lança de uma vez as linhas que sobraram e já têm a categoria lembrada
   * (CX-7), como a confirmação das sugestões (AC-3): cada uma pelo caminho
   * da linha; a que não der certo fica como estava e volta com o motivo.
   */
  async createSuggested(
    companyId: string,
    bankAccountId: string,
    lineIds: string[],
    actor: CashActor,
  ) {
    const account = await this.account(companyId, bankAccountId);
    const lines = await this.prisma.bankStatementLine.findMany({
      where: {
        companyId,
        bankAccountId: account.id,
        status: 'UNMATCHED',
        id: { in: lineIds },
      },
      select: { id: true, memo: true, amount: true },
      orderBy: { date: 'asc' },
    });
    const categories = await this.rememberedCategories(
      companyId,
      lines.map((line) => line.memo),
    );
    const transfers = await this.rememberedTransfers(companyId, account, lines);
    let created = 0;
    let transferred = 0;
    const failed: { id: string; memo: string; message: string }[] = [];
    for (const line of lines) {
      const category = categories.get(usefulMemoKey(line.memo) ?? '');
      const transfer = transfers.get(line.id);
      if (!category && !transfer) continue;
      try {
        if (category) {
          await this.create(
            companyId,
            line.id,
            { natureId: category.natureId, categoryId: category.categoryId },
            actor,
          );
          created++;
        } else {
          // A outra ponta pode ter casado com uma linha desta mesma lista
          const fresh = await this.prisma.bankStatementLine.findFirst({
            where: { id: line.id, status: 'UNMATCHED' },
            select: { id: true },
          });
          if (!fresh) continue;
          await this.transfer(
            companyId,
            line.id,
            { accountId: transfer!.accountId },
            actor,
          );
          transferred++;
        }
      } catch (error) {
        failed.push({
          id: line.id,
          memo: line.memo,
          message: (error as Error)?.message ?? 'Não foi possível lançar',
        });
      }
    }
    return { created, transferred, failed };
  }

  /** Casa à mão com um lançamento ou uma parcela prevista da conta. */
  async match(
    companyId: string,
    id: string,
    dto: ConciliationMatchDto,
    actor: CashActor,
  ) {
    const line = await this.line(companyId, id);
    if (line.status === 'MATCHED' || line.status === 'CREATED') {
      bad('Esta linha já está conciliada');
    }
    const day = lineDay(line.date);
    // À mão vale qualquer lançamento sem casar da conta em dois meses
    const pool = await this.candidates(
      line.bankAccountId,
      lineDay(addDays(day, -60)),
      lineDay(addDays(day, 60)),
    );
    const target = pool.find((row) => row.id === dto.targetId);
    if (!target) bad('Lançamento não encontrado ou já conciliado');
    if (target.amount !== line.amount) {
      bad('O valor do lançamento não bate com o do extrato');
    }
    await this.prisma.$transaction(async (tx) => {
      const transactionId =
        target.kind === 'transaction'
          ? target.id
          : await this.realize(
              tx,
              target.kind,
              target.id,
              line.bankAccountId,
              day,
            );
      await tx.bankStatementLine.update({
        where: { id: line.id },
        data: {
          status: 'MATCHED',
          // Casada à mão: o motivo da sugestão antiga não vale mais
          matchReason: null,
          transactionId,
          receivableInstallmentId: null,
          payableInstallmentId: null,
          matchedAt: new Date(),
          matchedByName: actor.name,
        },
      });
      await this.remember(tx, companyId, line.memo, target);
    });
    if (target.kind === 'receivable') {
      await releaseHeldSales(this.moduleRef, this.prisma, [target.id]);
    }
    if (target.kind !== 'transaction') {
      await this.afterRealized(target.kind, target.id, actor);
    }
    await this.placeOnInvoice(line.bankAccountId, line.importId);
    return this.lineView(id);
  }

  /** Desfaz o casamento (o lançamento realizado fica). */
  async unmatch(companyId: string, id: string) {
    const line = await this.line(companyId, id);
    if (!['MATCHED', 'SUGGESTED', 'IGNORED'].includes(line.status)) {
      bad('Esta linha não está casada');
    }
    await this.prisma.bankStatementLine.update({
      where: { id: line.id },
      data: {
        status: 'UNMATCHED',
        transactionId: null,
        receivableInstallmentId: null,
        payableInstallmentId: null,
        extraTransactionIds: [],
        matchedAt: null,
        matchedByName: null,
        matchReason: null,
      },
    });
    return this.lineView(id);
  }

  /** A linha que não é lançamento (transferência entre contas já lançada…). */
  async ignore(companyId: string, id: string, actor: CashActor) {
    const line = await this.line(companyId, id);
    if (line.status !== 'UNMATCHED') bad('Só a linha sobrando é ignorada');
    await this.prisma.bankStatementLine.update({
      where: { id: line.id },
      data: {
        status: 'IGNORED',
        matchedAt: new Date(),
        matchedByName: actor.name,
      },
    });
    return this.lineView(id);
  }

  /**
   * A linha do extrato que não está no sistema (tarifa, lançamento
   * esquecido) vira lançamento com valor, data e conta preenchidos; o
   * usuário completa o plano de contas (CX-6.6, CX-5).
   */
  /**
   * A forma da baixa: a pedida, se o banco do extrato a aceita; senão a
   * padrão do banco. Só a que baixa na hora: o extrato é dinheiro que já
   * passou pela conta
   */
  private async cashConfig(
    bankAccountId: string,
    kind: 'payable' | 'receivable',
    preferId?: string | null,
  ) {
    const configs = await this.prisma.bankAccountCashControl.findMany({
      where: { bankAccountId },
      select: {
        paymentConditionId: true,
        isDefault: true,
        acceptPayments: true,
        paymentType: true,
        acceptIncomes: true,
        incomeType: true,
      },
    });
    const usable = configs.filter((config) =>
      kind === 'payable'
        ? config.acceptPayments && config.paymentType !== 'PROVISION'
        : config.acceptIncomes && config.incomeType !== 'PROVISION',
    );
    return (
      usable.find((item) => item.paymentConditionId === preferId) ??
      usable.find((item) => item.isDefault) ??
      usable[0]
    );
  }

  async create(
    companyId: string,
    id: string,
    dto: ConciliationCreateDto,
    actor: CashActor,
  ) {
    const line = await this.line(companyId, id);
    if (line.status !== 'UNMATCHED') bad('Esta linha já está conciliada');
    const category = await this.prisma.subCategory.findFirst({
      where: { id: dto.categoryId, companyId, natureId: dto.natureId },
      select: { id: true, natureId: true },
    });
    if (!category) bad('Informe o plano de contas do lançamento');
    const day = lineDay(line.date);
    const date = new Date(`${day}T12:00:00Z`);
    const type: 'INCOME' | 'OUTCOME' = line.amount > 0 ? 'INCOME' : 'OUTCOME';
    const config = await this.cashConfig(
      line.bankAccountId,
      type === 'INCOME' ? 'receivable' : 'payable',
    );
    const description =
      dto.description?.trim() || line.memo || 'Lançamento do extrato';
    await this.prisma.$transaction(async (tx) => {
      const target = await baixaTarget(tx, line.bankAccountId, date);
      const amount = toReais(Math.abs(line.amount));
      const created = await tx.transaction.create({
        data: {
          type,
          amount,
          description,
          transactionDate: date,
          operationDate: date,
          bankAccountId: line.bankAccountId,
          cashRegisterId: target.id,
          retroactive: target.retroactive,
          natureId: category.natureId,
          subCategoryId: category.id,
          paymentConditionId: config?.paymentConditionId ?? null,
          responsibleId: actor.id,
          responsibleName: actor.name,
        },
      });
      if (target.id) {
        await tx.cashRegister.update({
          where: { id: target.id },
          data:
            type === 'INCOME'
              ? { totalIncomes: { increment: amount } }
              : { totalOutcomes: { increment: amount } },
        });
      }
      // O lançamento vira conta paga: aparece no fluxo como as outras
      const title = await attachPaidTitle(tx, {
        companyId,
        transactionId: created.id,
        type,
        amount,
        date,
        bankAccountId: line.bankAccountId,
        natureId: category.natureId!,
        subCategoryId: category.id,
        description,
        paymentConditionId: config?.paymentConditionId ?? null,
        actor,
        origin: 'Lançada pela conciliação bancária',
      });
      await this.rememberCategory(tx, companyId, line.memo, category!);
      await tx.bankStatementLine.update({
        where: { id: line.id },
        data: {
          status: 'CREATED',
          transactionId: created.id,
          ...(title.kind === 'payable'
            ? { payableInstallmentId: title.installmentId }
            : { receivableInstallmentId: title.installmentId }),
          matchedAt: new Date(),
          matchedByName: actor.name,
        },
      });
    });
    await this.placeOnInvoice(line.bankAccountId, line.importId);
    return this.lineView(id);
  }

  /**
   * O depósito da operadora liquida o cartão (CX-6.7, FC-10): a operadora
   * baixa o valor das vendas, a conta recebe o que caiu e a diferença é a
   * taxa de cartão.
   */
  async liquidate(
    companyId: string,
    id: string,
    dto: ConciliationLiquidateDto,
    actor: CashActor,
  ) {
    const line = await this.line(companyId, id);
    if (line.status !== 'UNMATCHED') bad('Esta linha já está conciliada');
    if (line.amount <= 0) bad('Só o depósito da operadora liquida o cartão');
    const card = await this.account(companyId, dto.cardAccountId);
    if (card.kind !== 'CARD') bad('Escolha a conta da operadora de cartão');
    if (dto.gross < line.amount) {
      bad('O valor das vendas não pode ser menor que o depósito');
    }
    const transfer = await this.cashDay.transfer(
      companyId,
      {
        fromId: card.id,
        toId: line.bankAccountId,
        amount: dto.gross,
        fee: dto.gross - line.amount,
        date: lineDay(line.date),
        method: 'Liquidação do cartão',
      },
      actor,
    );
    await this.prisma.bankStatementLine.update({
      where: { id: line.id },
      data: {
        status: 'MATCHED',
        transactionId: transfer.in.id,
        matchedAt: new Date(),
        matchedByName: actor.name,
      },
    });
    return { ...(await this.lineView(id)), fee: dto.gross - line.amount };
  }

  /**
   * A linha que é dinheiro entre as contas da empresa (PIX de um banco para
   * outro, 11/12/2026): vira a transferência do controle de caixa, sem
   * receita nem despesa. A outra conta escolhida é a origem do que entrou ou
   * o destino do que saiu. Se o extrato da outra conta já tem a linha do
   * mesmo valor, ela casa com a outra ponta.
   */
  async transfer(
    companyId: string,
    id: string,
    dto: ConciliationTransferDto,
    actor: CashActor,
  ) {
    const line = await this.line(companyId, id);
    if (line.status !== 'UNMATCHED') bad('Esta linha já está conciliada');
    const other = await this.account(companyId, dto.accountId);
    if (other.id === line.bankAccountId) {
      bad('Escolha a outra conta da transferência');
    }
    if (other.kind === 'CARD') {
      bad('O depósito da operadora de cartão é pela liquidação do cartão');
    }
    const incoming = line.amount > 0;
    const day = lineDay(line.date);
    // A transferência que o sistema já tem para esta linha casa com ela, em
    // vez de nascer outra igual (30/12/2026)
    const existing = await this.existingTransfer(line, other.id, day);
    const transfer =
      existing ??
      (await this.cashDay.transfer(
        companyId,
        {
          fromId: incoming ? other.id : line.bankAccountId,
          toId: incoming ? line.bankAccountId : other.id,
          amount: Math.abs(line.amount),
          date: day,
        },
        actor,
      ));
    const now = new Date();
    // A outra ponta no extrato da outra conta, se já foi importado
    const pair = await this.prisma.bankStatementLine.findMany({
      where: {
        companyId,
        bankAccountId: other.id,
        status: 'UNMATCHED',
        amount: -line.amount,
        date: {
          gte: new Date(`${lineDay(addDays(day, -PAIR_DAYS))}T00:00:00Z`),
          lte: new Date(`${lineDay(addDays(day, PAIR_DAYS))}T00:00:00Z`),
        },
      },
      select: { id: true, date: true },
    });
    const closest = pair.sort(
      (a, b) =>
        Math.abs(a.date.getTime() - line.date.getTime()) -
        Math.abs(b.date.getTime() - line.date.getTime()),
    )[0];
    await this.prisma.$transaction([
      this.prisma.bankStatementLine.update({
        where: { id: line.id },
        data: {
          status: 'MATCHED',
          transactionId: incoming ? transfer.in.id : transfer.out.id,
          matchedAt: now,
          matchedByName: actor.name,
        },
      }),
      ...(closest
        ? [
            this.prisma.bankStatementLine.update({
              where: { id: closest.id },
              data: {
                status: 'MATCHED',
                transactionId: incoming ? transfer.out.id : transfer.in.id,
                matchedAt: now,
                matchedByName: actor.name,
              },
            }),
          ]
        : []),
    ]);
    await this.rememberTransfer(companyId, line.memo, other.id);
    return {
      ...(await this.lineView(id)),
      pairLineId: closest?.id ?? null,
      // A linha casou com uma transferência que já existia
      reused: !!existing,
    };
  }

  /**
   * A transferência que o sistema já tem para a linha (30/12/2026): a que
   * foi feita no Controle de caixa, ou a de uma linha cujo casamento foi
   * desfeito. Mesmo valor e sentido nesta conta, perto do dia do extrato,
   * ainda sem linha casada e com a outra ponta na conta escolhida. Sem isto,
   * lançar a transferência pela linha criava um segundo par.
   */
  private async existingTransfer(
    line: { bankAccountId: string; amount: number; date: Date },
    otherAccountId: string,
    day: string,
  ) {
    const incoming = line.amount > 0;
    const [used, rows] = await Promise.all([
      this.linked(line.bankAccountId),
      this.prisma.transaction.findMany({
        where: {
          bankAccountId: line.bankAccountId,
          type: incoming ? 'TRANSFER_INCOME' : 'TRANSFER_OUTCOME',
          kind: null,
          awaitingApproval: false,
          amount: Math.abs(line.amount),
          linkedId: { not: null },
          transactionDate: {
            gte: new Date(`${lineDay(addDays(day, -PAIR_DAYS))}T00:00:00Z`),
            lte: new Date(`${lineDay(addDays(day, PAIR_DAYS))}T23:59:59Z`),
          },
        },
        select: { id: true, linkedId: true, transactionDate: true },
      }),
    ]);
    const free = rows
      .filter((row) => !used.has(row.id))
      .sort(
        (a, b) =>
          Math.abs(a.transactionDate.getTime() - line.date.getTime()) -
          Math.abs(b.transactionDate.getTime() - line.date.getTime()),
      );
    for (const row of free) {
      const pair = await this.prisma.transaction.findFirst({
        where: {
          linkedId: row.linkedId,
          bankAccountId: otherAccountId,
          type: incoming ? 'TRANSFER_OUTCOME' : 'TRANSFER_INCOME',
          kind: null,
        },
        select: { id: true },
      });
      if (pair) {
        return incoming
          ? { in: { id: row.id }, out: { id: pair.id } }
          : { out: { id: row.id }, in: { id: pair.id } };
      }
    }
    return null;
  }

  /**
   * As contas em aberto do fluxo para a linha que sobrou (11/12/2026): a
   * pagar para o débito, a receber para o crédito, de qualquer data e de
   * qualquer conta. As do mesmo valor vêm primeiro; depois, as de vencimento
   * mais perto da data do extrato. A busca filtra pela descrição, pelo
   * cliente ou fornecedor e pelo valor.
   */
  async openInstallments(companyId: string, id: string, search?: string) {
    const line = await this.line(companyId, id);
    const kind: 'payable' | 'receivable' =
      line.amount < 0 ? 'payable' : 'receivable';
    const text = search?.trim() ?? '';
    const cents = text ? searchCents(text) : null;
    const contains = { contains: text, mode: 'insensitive' as const };
    const used = await this.linked(line.bankAccountId);
    const base = {
      status: { in: ['PENDING', 'OVERDUE'] as ('PENDING' | 'OVERDUE')[] },
      ...(cents !== null ? { amount: cents } : {}),
    };
    const rows =
      kind === 'payable'
        ? (
            await this.prisma.payableInstallment.findMany({
              where: {
                ...base,
                payable: {
                  companyId,
                  status: { not: 'CANCELED' },
                  ...(text && cents === null
                    ? {
                        OR: [
                          { description: contains },
                          { supplier: { name: contains } },
                        ],
                      }
                    : {}),
                },
              },
              select: {
                id: true,
                amount: true,
                additionalFee: true,
                dueDate: true,
                installmentNumber: true,
                payable: {
                  select: {
                    description: true,
                    installmentQty: true,
                    supplier: { select: { name: true } },
                  },
                },
              },
              take: 500,
            })
          ).map((row) => ({
            id: row.id,
            amount: expectedCents(row),
            dueDate: row.dueDate,
            description: row.payable?.description ?? '',
            party: row.payable?.supplier?.name ?? null,
            installment: `${row.installmentNumber}/${row.payable?.installmentQty ?? 1}`,
          }))
        : (
            await this.prisma.receivableInstallment.findMany({
              where: {
                ...base,
                receivable: {
                  companyId,
                  status: { not: 'CANCELED' },
                  ...(text && cents === null
                    ? {
                        OR: [
                          { description: contains },
                          { client: { name: contains } },
                        ],
                      }
                    : {}),
                },
              },
              select: {
                id: true,
                amount: true,
                additionalFee: true,
                dueDate: true,
                installmentNumber: true,
                receivable: {
                  select: {
                    description: true,
                    installmentQty: true,
                    client: { select: { name: true } },
                  },
                },
              },
              take: 500,
            })
          ).map((row) => ({
            id: row.id,
            amount: expectedCents(row),
            dueDate: row.dueDate,
            description: row.receivable?.description ?? '',
            party: row.receivable?.client?.name ?? null,
            installment: `${row.installmentNumber}/${row.receivable?.installmentQty ?? 1}`,
          }));
    const value = Math.abs(line.amount);
    const lineTime = line.date.getTime();
    // O que é a diferença, e a categoria que a empresa já tem para ela: uma
    // consulta por sentido (a mais e a menos), não por conta da lista
    const [more, less] = await Promise.all([
      differenceSuggestionOf(this.prisma, companyId, differenceKindOf(kind, 1)),
      differenceSuggestionOf(
        this.prisma,
        companyId,
        differenceKindOf(kind, -1),
      ),
    ]);
    const items = rows
      .filter((row) => !used.has(row.id))
      .sort(
        (a, b) =>
          Number(b.amount === value) - Number(a.amount === value) ||
          Math.abs(a.dueDate.getTime() - lineTime) -
            Math.abs(b.dueDate.getTime() - lineTime),
      )
      .slice(0, OPEN_LIMIT)
      .map((row) => ({
        kind,
        id: row.id,
        description: row.description,
        party: row.party,
        installment: row.installment,
        dueDate: calendarDayKey(row.dueDate),
        amount: row.amount,
        difference: value - row.amount,
        differenceLabel:
          differenceKindOf(kind, value - row.amount)?.label ?? null,
        differenceSuggestion:
          value === row.amount ? null : value > row.amount ? more : less,
      }));
    // As duas sugestões (a mais e a menos) também vão soltas: com mais de
    // uma conta marcada, a diferença é a da soma, e a tela escolhe a certa
    return {
      kind,
      lineAmount: value,
      items,
      suggestions: { more, less },
      // O nome da diferença em cada sentido, mesmo sem categoria na empresa
      labels: {
        more: differenceKindOf(kind, 1)?.label ?? null,
        less: differenceKindOf(kind, -1)?.label ?? null,
      },
    };
  }

  /**
   * A linha baixa a conta em aberto escolhida (11/12/2026), pela baixa de
   * sempre do a pagar e do a receber: na data e na conta do extrato. O valor
   * que vale é o do extrato; a diferença para o valor da conta vira a
   * "Diferença no pagamento" (juros, multa, desconto), com a natureza e a
   * categoria escolhidas, e não muda o valor da conta.
   *
   * Dois destinos a mais (Maicol, 31/12/2026), para quem quer o valor no
   * lugar certo; o caminho de cima continua sendo o padrão:
   * - "Pagar mais de uma conta": o mesmo lançamento do extrato baixa várias
   *   contas (o PIX de R$ 300 que paga duas contas de R$ 150). A diferença
   *   que sobrar vai com a última;
   * - "Ficou devendo": o extrato é menor que as contas (R$ 80 de uma conta
   *   de R$ 100). A última conta é baixada pelo que foi pago e o resto
   *   continua em aberto, numa parcela nova do mesmo título.
   */
  async settle(
    companyId: string,
    id: string,
    dto: ConciliationSettleDto,
    actor: CashActor,
  ) {
    const line = await this.line(companyId, id);
    if (line.status !== 'UNMATCHED') bad('Esta linha já está conciliada');
    const expected = line.amount < 0 ? 'payable' : 'receivable';
    if (dto.kind !== expected) {
      bad(
        line.amount < 0
          ? 'O débito do extrato baixa uma conta a pagar'
          : 'O crédito do extrato baixa uma conta a receber',
      );
    }
    // A primeira conta e as outras, sem repetir
    const ids = [
      ...new Set([dto.installmentId, ...(dto.extraInstallmentIds ?? [])]),
    ];
    const accounts: {
      id: string;
      value: number;
      paymentConditionId: string | null;
    }[] = [];
    for (const installmentId of ids) {
      const installment =
        dto.kind === 'payable'
          ? await this.prisma.payableInstallment
              .findFirst({
                where: { id: installmentId, payable: { companyId } },
                select: { ...INSTALLMENT_TO_SETTLE, payable: TITLE_TO_SETTLE },
              })
              .then((row) => row && { ...row, title: row.payable })
          : await this.prisma.receivableInstallment
              .findFirst({
                where: { id: installmentId, receivable: { companyId } },
                select: {
                  ...INSTALLMENT_TO_SETTLE,
                  receivable: TITLE_TO_SETTLE,
                },
              })
              .then((row) => row && { ...row, title: row.receivable });
      if (!installment) throw new NotFoundException('Conta não encontrada');
      if (
        installment.status !== 'PENDING' &&
        installment.status !== 'OVERDUE'
      ) {
        bad('Esta conta já foi baixada ou cancelada');
      }
      // A baixa recusa o título sem natureza e categoria. Conferido aqui,
      // antes de qualquer baixa: com várias contas, a recusa no meio do
      // caminho deixava as primeiras baixadas e desfeitas em seguida
      if (!installment.title?.natureId || !installment.title?.subCategoryId) {
        bad(
          `A conta "${installment.title?.description || 'sem descrição'}" está sem natureza e categoria: complete o título antes de baixar`,
        );
      }
      accounts.push({
        id: installmentId,
        // O valor da conta é o da parcela com o acréscimo: sem ele, a conta
        // com juros combinados virava "diferença" mesmo quando o extrato batia
        value: expectedCents(installment),
        paymentConditionId: installment.paymentConditionId,
      });
    }
    const last = accounts[accounts.length - 1];
    const total = accounts.reduce((sum, account) => sum + account.value, 0);
    const lineValue = Math.abs(line.amount);
    // "Ficou devendo": o que o extrato não cobriu fica em aberto na última
    const owed = dto.owing ? total - lineValue : 0;
    if (dto.owing) {
      if (owed <= 0) {
        bad('O extrato cobre as contas escolhidas: não ficou valor devendo');
      }
      if (owed >= last.value) {
        bad('O valor do extrato não chega à última conta marcada: desmarque-a');
      }
      // A folha tem a regra dela (o salário pago fecha a folha)
      if (dto.kind === 'payable') {
        const payroll = await this.prisma.payable.findFirst({
          where: {
            employeeId: { not: null },
            installments: { some: { id: last.id } },
          },
          select: { id: true },
        });
        if (payroll) {
          bad(
            'A conta da folha de pagamento não aceita pagamento parcial pela conciliação',
          );
        }
      }
    }
    const difference = dto.owing ? 0 : lineValue - total;
    // A diferença identificada sozinha (31/12/2026): sem natureza e
    // categoria informadas, vale a categoria padrão da empresa para juros
    // ou desconto. Só pede à pessoa quando a empresa não tem essa categoria
    const differenceKind = differenceKindOf(dto.kind, difference);
    let differenceNatureId = dto.differenceNatureId;
    let differenceCategoryId = dto.differenceCategoryId;
    if (difference !== 0) {
      if (!differenceNatureId || !differenceCategoryId) {
        const suggestion = await differenceSuggestionOf(
          this.prisma,
          companyId,
          differenceKind,
        );
        if (!suggestion) bad('Informe a natureza e a categoria da diferença');
        differenceNatureId = suggestion!.natureId;
        differenceCategoryId = suggestion!.categoryId;
      }
      // Conferidas aqui, antes de qualquer baixa: a baixa só as confere na
      // conta que leva a diferença, que é a última
      const category = await this.prisma.subCategory.findFirst({
        where: {
          id: differenceCategoryId,
          natureId: differenceNatureId,
          isActive: true,
          nature: { companyId, isActive: true },
        },
        select: { nature: { select: { level1: true } } },
      });
      if (!category) {
        bad('A natureza ou a categoria da diferença não foi encontrada');
      }
      if (differenceKind && category!.nature.level1 !== differenceKind.level1) {
        bad(
          `Esta diferença é ${differenceKind.level1 === '01' ? 'receita' : 'despesa'}: escolha uma natureza desse tipo`,
        );
      }
      await this.moduleRef
        .get(PlanControlService, { strict: false })
        .enforceFeature(companyId, 'payment_difference');
    }
    // A forma da baixa: a da conta, se o banco do extrato a aceita; senão a
    // padrão do banco. Só a que baixa na hora: o extrato é dinheiro que já
    // passou pela conta
    const forms: string[] = [];
    for (const account of accounts) {
      const config = await this.cashConfig(
        line.bankAccountId,
        dto.kind,
        account.paymentConditionId,
      );
      if (!config) {
        bad(
          `Esta conta não tem forma de pagamento que ${dto.kind === 'payable' ? 'pague' : 'receba'} na hora: configure em Bancos e contas`,
        );
      }
      forms.push(config!.paymentConditionId);
    }
    const day = lineDay(line.date);
    // O meio do dia do extrato, como nas outras baixas da conciliação: a
    // data sem hora caía na véspera no horário do Brasil, e o caixa e o
    // lançamento da diferença iam para o dia anterior
    const paidDate = `${day}T12:00:00.000Z`;
    const done: string[] = [];
    let split: SplitResult | null = null;
    // A conta que está sendo baixada agora
    let current: string | null = null;
    try {
      for (const [index, account] of accounts.entries()) {
        current = account.id;
        const isLast = account === last;
        const amount = isLast ? account.value - owed : account.value;
        if (isLast && owed > 0) {
          split = await this.prisma.$transaction((tx) =>
            splitInstallment(tx, dto.kind, account.id, amount),
          );
        }
        const payment = {
          amount,
          paidDate,
          paymentConditionId: forms[index],
          bankAccountId: line.bankAccountId,
          ...(isLast && difference !== 0
            ? { difference, differenceNatureId, differenceCategoryId }
            : {}),
        };
        if (dto.kind === 'payable') {
          await this.moduleRef
            .get(PayableService, { strict: false })
            .payInstallment(account.id, payment, actor.id, actor.name);
        } else {
          await this.moduleRef
            .get(ReceivableService, { strict: false })
            .payInstallment(account.id, payment, actor.id, actor.name);
        }
        // A linha só casa com conta que ficou paga de fato
        if (!(await this.isSettled(dto.kind, account.id))) {
          bad(
            'A baixa da conta não foi concluída. Confira se o caixa desta conta bancária está aberto',
          );
        }
        done.push(account.id);
        current = null;
      }
    } catch (error) {
      // A conta que parou no meio pode ter ficado paga (a baixa grava a
      // parcela e só depois compensa): ela também volta
      if (current && (await this.isSettled(dto.kind, current))) {
        done.push(current);
      }
      // A linha não fica pela metade: o que já foi baixado volta a ficar em
      // aberto, e a conta dividida volta ao valor inteiro
      const stuck = await this.undoSettle(
        dto.kind,
        done,
        last.id,
        split,
        actor,
      );
      if (stuck > 0) {
        // Alguma conta não voltou (a venda da frente de caixa, por exemplo):
        // a pessoa precisa saber, para não receber duas vezes
        const why =
          error instanceof Error && error.message
            ? error.message.replace(/\.$/, '')
            : 'A baixa não terminou';
        throw new BadRequestException(
          `${why}. Atenção: ${stuck === 1 ? 'uma conta já baixada não voltou' : `${stuck} contas já baixadas não voltaram`} a ficar em aberto. Confira em ${dto.kind === 'payable' ? 'A pagar' : 'A receber'}`,
        );
      }
      throw error;
    }
    if (split) {
      const made = split;
      await this.prisma
        .$transaction((tx) => recordSplit(tx, dto.kind, made, actor))
        .catch(() => null);
    }
    const transactionIds: string[] = [];
    for (const account of accounts) {
      const paid =
        dto.kind === 'payable'
          ? await this.prisma.payableInstallment.findUnique({
              where: { id: account.id },
              select: { transactionId: true },
            })
          : await this.prisma.receivableInstallment.findUnique({
              where: { id: account.id },
              select: { transactionId: true },
            });
      if (paid?.transactionId) transactionIds.push(paid.transactionId);
    }
    const [first, ...extras] = transactionIds;
    await this.prisma.bankStatementLine.update({
      where: { id: line.id },
      data: {
        status: 'MATCHED',
        transactionId: first ?? null,
        ...(dto.kind === 'payable'
          ? { payableInstallmentId: dto.installmentId }
          : { receivableInstallmentId: dto.installmentId }),
        ...(extras.length ? { extraTransactionIds: extras } : {}),
        matchedAt: new Date(),
        matchedByName: actor.name,
      },
    });
    if (dto.kind === 'receivable') {
      await releaseHeldSales(this.moduleRef, this.prisma, ids);
    }
    await this.placeOnInvoice(line.bankAccountId, line.importId);
    return {
      ...(await this.lineView(id)),
      difference,
      differenceLabel: differenceKind?.label ?? null,
      // Quantas contas a linha baixou e quanto ficou devendo, em centavos
      settled: accounts.length,
      owed,
    };
  }

  /** A parcela ficou paga? A conciliação só usa a forma que baixa na hora. */
  private async isSettled(kind: 'payable' | 'receivable', id: string) {
    const row =
      kind === 'payable'
        ? await this.prisma.payableInstallment.findUnique({
            where: { id },
            select: { status: true },
          })
        : await this.prisma.receivableInstallment.findUnique({
            where: { id },
            select: { status: true },
          });
    return row?.status === 'PAID';
  }

  /**
   * A baixa de várias contas parou no meio: desfaz as que já tinham sido
   * baixadas, da última para a primeira, e a divisão do "Ficou devendo" que
   * não chegou a ser paga. O erro que parou a baixa é o que a pessoa vê.
   * Devolve quantas contas não voltaram a ficar em aberto.
   */
  private async undoSettle(
    kind: 'payable' | 'receivable',
    done: string[],
    lastId: string,
    split: SplitResult | null,
    actor: CashActor,
  ): Promise<number> {
    const reason = 'A baixa pela conciliação não terminou';
    let stuck = 0;
    for (const installmentId of [...done].reverse()) {
      try {
        if (kind === 'payable') {
          await this.moduleRef
            .get(PayableService, { strict: false })
            .undoPaymentInstallment(
              installmentId,
              actor.id ?? undefined,
              actor.name,
              false,
              reason,
            );
        } else {
          // A venda recebida em outro dia pede "Cancelar venda paga": aqui é
          // a própria baixa, feita agora, que está sendo desfeita
          await this.moduleRef
            .get(ReceivableService, { strict: false })
            .undoPaymentInstallment(
              installmentId,
              actor.id ?? undefined,
              actor.name,
              false,
              reason,
              true,
            );
        }
      } catch {
        // Segue para as outras: a que não voltou continua baixada e aparece
        // na lista do que está no sistema e não no extrato
      }
      if (await this.isSettled(kind, installmentId).catch(() => true)) {
        stuck += 1;
      }
    }
    if (split) {
      const made = split;
      // A conta dividida só volta ao valor inteiro se está em aberto. Se a
      // baixa dela não voltou, a divisão fica (o pago e o que ficou devendo)
      // e o histórico do título a explica
      const paid = await this.isSettled(kind, lastId).catch(() => true);
      await this.prisma
        .$transaction((tx) =>
          paid
            ? recordSplit(tx, kind, made, actor)
            : undoSplit(tx, kind, lastId, made),
        )
        .catch(() => null);
    }
    return stuck;
  }

  private async lineView(id: string) {
    const line = await this.prisma.bankStatementLine.findUniqueOrThrow({
      where: { id },
    });
    return {
      id: line.id,
      date: lineDay(line.date),
      amount: line.amount,
      memo: line.memo,
      status: line.status,
      transactionId: line.transactionId,
    };
  }
}
