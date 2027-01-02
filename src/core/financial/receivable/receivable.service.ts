import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  DEPOSIT_ABOVE_RECEIVED,
  DEPOSIT_REQUIRED,
  cardFeeDescription,
  postCardFee,
  resolveCardFee,
  splitFee,
} from './card-fee';
import {
  autoCompensateCovers,
  autoCompensateDay,
  autoCompensateSinceBR,
} from './auto-compensate-day';
import {
  allSettledNote,
  autoNotCoveredNote,
  autoProvisionedNote,
  partlySettledNote,
} from './settlement-notes';
import {
  differenceDescriptionOf,
  undoBaixaExtras,
} from '../utils/baixa-extras';
import {
  beforeCalendarDayWhere,
  calendarDateBR,
  calendarDayParts,
  todayKey,
} from '../utils/calendar-day';
import { isCanceledInstallment } from '../utils/canceled-installment';
import {
  CURRENT_INSTALLMENT_SELECT,
  currentInstallmentView,
} from '../utils/current-installment';
import { installmentValueOf, receiptValueOf } from '../utils/installment-value';
import { wholeCents, wholeCentsOrSame } from '../utils/whole-cents';
import {
  installmentListWhere,
  titleCompanyWhere,
  accountCompaniesWhere,
  pageInstallmentDays,
  receivableSearchWhere,
} from '../utils/installment-list-filter';
import { PrismaService } from 'nestjs-prisma';
import { ProductionStorageService } from '../../production/storage/production-storage.service';
import {
  deleteEntryFilesInTx,
  discardEntryFiles,
} from '../files/entry-files-cleanup';
import {
  CompensateDto,
  CreateReceivableDto,
  UpdateReceivableInstallmentsDto,
} from './dto/create-receivable.dto';
import {
  CancelReceivableDto,
  PayInstallmentDto,
  UpdateReceivableDto,
  UndoCancelReceivableDto,
} from './dto/update-receivable.dto';
import { ReceivableFilterDto } from './dto/receivable-filter.dto';
import { ReceiptDataResponseDto } from './dto/receipt-data.dto';
import { PaymentStatus, Prisma, TransactionType } from '@prisma/client';
import { endOfDay, add } from 'date-fns';
import { FinancialHistoryService } from '../history/history.service';
import { FinancialNotesUtil } from '../utils/financial-notes.util';
import { BaseTransactionService } from '../utils/base-transaction.service';
import { InstallmentStatusCheck } from '../utils/financial.types';
import {
  assertFinancialRefsOfCompany,
  FinancialRefs,
} from '../utils/financial-refs';
import { assertBelongsToCompany } from 'src/shared/tenant/company-scope';
import {
  manualBaixaTarget,
  dayOf,
  reverseTransaction,
} from '../cash-control/cash-ledger';
import { ModuleRef } from '@nestjs/core';
import {
  PAYMENT_HOLD_RELEASER,
  PaymentHoldReleaser,
  releaseHeldSales,
} from 'src/core/sale/quotation/payment-hold';
import {
  resolveStatusAfterUndo,
  resolveTitleStatus,
  parcelasComPagamento,
  INSTALLMENT_NOT_OPEN,
  INSTALLMENT_NOT_PROVISIONED,
} from '../utils/title-status.util';

/**
 * A marcação "⚠️ Pendência" do título (PA-5): a venda que ele libera,
 * enquanto ela está pendente. Depois de liberada, o título é como os outros.
 */
export function pendencyOf(
  receivable?: {
    releasesQuotation?: boolean;
    quotation?: {
      id: string;
      status: string;
      quotationNumber: number | null;
      series: { code: string | null } | null;
    } | null;
  } | null,
) {
  const quotation = receivable?.quotation;
  if (
    !receivable?.releasesQuotation ||
    quotation?.status !== 'PENDING_PAYMENT'
  ) {
    return null;
  }
  return {
    quotationId: quotation.id,
    reference: `${quotation.quotationNumber ?? ''}-${quotation.series?.code ?? ''}`,
  };
}

/** O título "⚠️ Pendência" da venda pendente não se cancela no financeiro (PA-8). */
export const HOLD_RECEIVABLE_CANCEL =
  'Este título libera uma venda pendente de pagamento. Para desistir da venda, rejeite-a em Orçamentos, na aba ⚠️ Pendente: o título é cancelado junto.';
export const HOLD_RELEASE_ADMIN_ONLY =
  'Só quem tem a permissão "Liberar sem pagamento" libera a venda sem o pagamento antecipado. Peça ao administrador, ou faça a baixa do título quando o cliente pagar.';
export const HOLD_RECEIVABLE_ONLY =
  'Este título não libera nenhuma venda pendente: a liberação sem pagamento é só nos títulos marcados ⚠️ Pendência.';

export { INSTALLMENT_NOT_OPEN };

@Injectable()
export class ReceivableService {
  private readonly logger = new Logger(ReceivableService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly historyService: FinancialHistoryService,
    private readonly baseService: BaseTransactionService,
    private readonly moduleRef: ModuleRef,
    // O armazenamento dos arquivos do lançamento (ARQ-1)
    @Optional() private readonly fileStorage?: ProductionStorageService,
  ) {}

  /**
   * Liberar a venda pendente sem o pagamento (PA-7, 12/11/2026): no título
   * "⚠️ Pendência", com motivo, por quem tem "Liberar sem pagamento"
   * ('financial:receivable_release_sale', D4, 03/12/2026; de fábrica só o
   * administrador). O título continua a receber.
   */
  async releaseSale(
    id: string,
    options: {
      userId: string;
      userName?: string;
      isAdmin: boolean;
      canRelease?: boolean;
      reason?: string;
    },
  ) {
    if (!options.isAdmin && !options.canRelease) {
      throw new ForbiddenException(HOLD_RELEASE_ADMIN_ONLY);
    }
    const receivable = await this.prisma.receivable.findUnique({
      where: { id },
      select: { releasesQuotation: true, quotationId: true },
    });
    if (!receivable) {
      throw new NotFoundException('Conta a receber não encontrada.');
    }
    if (!receivable.releasesQuotation || !receivable.quotationId) {
      throw new BadRequestException(HOLD_RECEIVABLE_ONLY);
    }
    const releaser = this.moduleRef.get<PaymentHoldReleaser>(
      PAYMENT_HOLD_RELEASER,
      { strict: false },
    );
    const result = await releaser.releaseHold(receivable.quotationId, {
      userId: options.userId,
      manualReason: options.reason ?? '',
    });
    // Outra liberação (ou a baixa) pode ter ganhado no meio: só registra a
    // que liberou de fato
    if (!result.released) return result;
    await this.historyService.createReceivableHistory({
      receivableId: id,
      action: 'RELEASE_SALE',
      description: `Venda liberada sem o pagamento: ${(options.reason ?? '').trim()}`,
      metadata: { quotationId: receivable.quotationId },
      createdBy: options.userId,
      createdByName: options.userName,
    });
    return result;
  }

  private getActualStatus(installment: InstallmentStatusCheck): string {
    return this.baseService.getActualStatus(installment);
  }

  private applyDynamicStatus<T extends InstallmentStatusCheck>(
    installment: T,
  ): T & { status: string } {
    return this.baseService.applyDynamicStatus(installment);
  }

  async create(dto: CreateReceivableDto, userId?: string, userName?: string) {
    const { installments, bankAccountId, ...receivableData } = dto;

    if (installments.length === 0) {
      throw new Error('At least one installment is required.');
    }
    await assertFinancialRefsOfCompany(this.prisma, dto.companyId, {
      clientId: dto.clientId,
      natureId: dto.natureId,
      subCategoryId: dto.subCategoryId,
      bankAccountId: [
        bankAccountId,
        ...installments.map((installment) => installment.bankAccountId),
      ],
      paymentConditionId: installments.map(
        (installment) => installment.paymentConditionId,
      ),
    });
    // A empresa (CNPJ) do título precisa ser da conta (LL-1)
    await assertBelongsToCompany(
      this.prisma.company,
      dto.subCompanyId,
      accountCompaniesWhere(dto.companyId),
      'Empresa não encontrada.',
    );
    try {
      const receivable = await this.prisma.$transaction(async (tx) => {
        const totalAmount = installments
          .reduce((sum, installment) => {
            const additionalFee = installment.additionalFee ?? 0;
            return sum + installment.amount + additionalFee;
          }, 0)
          .toFixed(2);

        const receivable = await tx.receivable.create({
          data: {
            ...receivableData,
            referenceDate: new Date(receivableData.referenceDate),
            totalAmount: parseFloat(totalAmount),
            installmentQty: installments.length,
          },
        });

        // Buscar conta bancária padrão se não informada
        let defaultBankAccountId = bankAccountId;
        if (!defaultBankAccountId) {
          const firstBankAccount = await tx.bankAccount.findFirst({
            where: {
              companyId: receivableData.companyId,
              isActive: true,
            },
            orderBy: {
              createdAt: 'asc',
            },
          });

          if (firstBankAccount) {
            defaultBankAccountId = firstBankAccount.id;
          }
        }

        // Cria as parcelas vinculadas e coleta IDs das parcelas PAID
        const installmentsData = installments.map((installment, index) => ({
          ...installment,
          installmentNumber: index + 1,
          dueDate: new Date(installment.dueDate),
          paidDate: installment.paidDate
            ? new Date(installment.paidDate)
            : null,
          status: installment.status || 'PENDING',
          // Se status é PAID, o pago é o valor da parcela, com o acréscimo
          paidAmount:
            installment.status === 'PAID'
              ? installmentValueOf(installment)
              : null,
          receivableId: receivable.id,
          bankAccountId:
            installment.bankAccountId || defaultBankAccountId || null,
        }));

        await tx.receivableInstallment.createMany({
          data: installmentsData,
        });

        // Buscar as parcelas criadas para obter seus IDs
        const createdInstallments = await tx.receivableInstallment.findMany({
          where: { receivableId: receivable.id },
          orderBy: { installmentNumber: 'asc' },
        });

        // Para cada parcela criada como PAID, fazer a compensação no caixa
        for (let i = 0; i < createdInstallments.length; i++) {
          const createdInstallment = createdInstallments[i];
          const originalInstallment = installments[i];

          if (
            originalInstallment.status === 'PAID' &&
            originalInstallment.paidDate &&
            createdInstallment.bankAccountId
          ) {
            const amount =
              createdInstallment.paidAmount || createdInstallment.amount || 0;
            const paidDate = new Date(originalInstallment.paidDate);

            // Busca o caixa aberto
            // O caixa em que a baixa entra: o do dia, o aberto, ou retroativo no
            // aberto quando o dia do fato fechou (CX-3)
            const openCashRegister = await manualBaixaTarget(
              tx,
              createdInstallment.bankAccountId,
              paidDate,
            );

            if (openCashRegister) {
              await tx.transaction.create({
                data: {
                  type: 'INCOME',
                  amount: amount,
                  description: `Recebimento da parcela ${createdInstallment.installmentNumber} - ${receivableData.description || 'Sem descrição'}`,
                  transactionDate: paidDate,
                  receivableInstallment: {
                    connect: { id: createdInstallment.id },
                  },
                  ...(openCashRegister.id
                    ? { cashRegister: { connect: { id: openCashRegister.id } } }
                    : {}),
                  bankAccount: {
                    connect: { id: openCashRegister.bankAccountId },
                  },
                  retroactive: openCashRegister.retroactive,
                  operationDate: openCashRegister.operationDate,
                },
              });

              // Atualiza o valor total do caixa
              if (openCashRegister.id)
                await tx.cashRegister.update({
                  where: { id: openCashRegister.id },
                  data: { totalIncomes: { increment: amount } },
                });
            }
          }
        }

        // Buscar dados do cliente para o histórico
        const client = await tx.client.findUnique({
          where: { id: receivableData.clientId },
          select: { name: true },
        });

        // Registrar no histórico dentro da transação
        if (userId) {
          await tx.receivableHistory.create({
            data: {
              receivableId: receivable.id,
              action: 'CREATE',
              description: this.historyService.getCreateDescription(),
              metadata: {
                totalAmount: receivable.totalAmount,
                installmentQty: installments.length,
                clientName: client?.name || null,
              } as any,
              createdBy: userId,
              createdByName: userName,
            },
          });
        }

        // Atualizar status do receivable dentro da transação
        const allInstallments = await tx.receivableInstallment.findMany({
          where: { receivableId: receivable.id },
          select: { status: true },
        });

        const newStatus =
          resolveTitleStatus(allInstallments.map((inst) => inst.status)) ??
          PaymentStatus.PENDING;

        await tx.receivable.update({
          where: { id: receivable.id },
          data: { status: newStatus },
        });

        return { ...receivable, status: newStatus };
      });

      return receivable;
    } catch (error) {
      this.logger.error('Erro ao criar conta a receber', error.stack);
      throw new Error('Error creating receivable' + error.message);
    }
  }

  async findAll(paginationDto: ReceivableFilterDto) {
    if (!paginationDto.companyId) {
      throw new BadRequestException('Empresa não identificada.');
    }

    const {
      page = 1,
      limit = 10,
      search,
      dueDate,
      status,
      paymentConditionId,
      pendency,
    } = paginationDto;

    // Período, conta e ordem, como no Fluxo financeiro (28/10/2026)
    const listFilter = installmentListWhere(paginationDto);
    const field = listFilter.field;

    const filters: Prisma.ReceivableInstallmentWhereInput = {
      receivable: {
        companyId: paginationDto.companyId,
      } as Prisma.ReceivableWhereInput,
    };
    Object.assign(filters, listFilter.where);
    // Só os títulos da empresa (CNPJ) escolhida no filtro (LL-1)
    const ofCompany = titleCompanyWhere(
      paginationDto.subCompanyId,
      paginationDto.companyId,
    );
    if (ofCompany) {
      Object.assign(filters.receivable as Prisma.ReceivableWhereInput, {
        AND: [ofCompany],
      });
    }

    // Filtro de data baseado em dueDate
    if (dueDate) {
      filters.dueDate = {
        ...((filters.dueDate as object) || {}),
        gt: new Date(dueDate),
      };
    }

    if (paymentConditionId) {
      filters.paymentConditionId = paymentConditionId;
    }

    // O filtro "Pendências" (PA-5): os títulos que liberam venda pendente
    if (pendency === 'true') {
      Object.assign(filters.receivable as Prisma.ReceivableWhereInput, {
        releasesQuotation: true,
        quotation: { status: 'PENDING_PAYMENT' },
      });
    }

    if (status) {
      if (status === 'OVERDUE') {
        // Atrasado é o que venceu antes de hoje, no dia de calendário: a
        // conta que vence hoje não vira atrasada às 21h (calendar-day.ts)
        filters.status = 'PENDING';
        filters.dueDate = {
          ...((filters.dueDate as Prisma.DateTimeFilter<'ReceivableInstallment'>) ||
            {}),
          ...beforeCalendarDayWhere('dueDate', todayKey()).dueDate,
        };
      } else if (status === 'CANCELED') {
        // Junto com a que ficou em aberto num título cancelado
        // (canceled-installment.ts)
        filters.AND = [
          ...((filters.AND as Prisma.ReceivableInstallmentWhereInput[]) ?? []),
          {
            OR: [
              { status: 'CANCELED' },
              {
                status: { in: ['PENDING', 'OVERDUE'] },
                receivable: { status: 'CANCELED' },
              },
            ],
          },
        ];
      } else {
        filters.status = status as any;
      }
      // Em aberto ou atrasada, só a de título que não foi cancelado
      if (status === 'OVERDUE' || status === 'PENDING') {
        Object.assign(filters.receivable as Prisma.ReceivableWhereInput, {
          status: { not: 'CANCELED' },
        });
      }
    }

    // A busca, nos mesmos campos dos totais e do Fluxo financeiro
    if (search) {
      (filters.receivable as Prisma.ReceivableWhereInput).OR =
        receivableSearchWhere(search);
    }

    // 1. As datas das parcelas da empresa que passam no filtro, agrupadas por
    // dia como no Fluxo. O total é o de dias: antes contava as parcelas de
    // todas as empresas, e a última página saía errada
    const { total, days } = pageInstallmentDays(
      await this.prisma.receivableInstallment.findMany({
        where: filters,
        select: {
          id: true,
          dueDate: true,
          paidDate: true,
          provisionDate: true,
        },
      }),
      field,
      listFilter.sort,
      +page,
      +limit,
    );
    const lastPage = Math.ceil(total / +limit);

    // 2. Os detalhes só das parcelas dos dias da página
    const installments = await this.prisma.receivableInstallment.findMany({
      where: { id: { in: days.flatMap((day) => day.ids) } },
      orderBy: { dueDate: listFilter.sort },
      select: {
        id: true,
        status: true,
        amount: true,
        additionalFee: true,
        paidDate: true,
        dueDate: true,
        receivable: {
          select: {
            id: true,
            totalAmount: true,
            totalValue: true,
            mainAdditionalFee: true,
            description: true,
            notes: true,
            status: true,
            referenceDate: true,
            releasesQuotation: true,
            quotation: {
              select: {
                id: true,
                status: true,
                quotationNumber: true,
                series: { select: { code: true } },
              },
            },
            client: { select: { id: true, name: true, cnpj: true, cpf: true } },
            // supplier: { select: { id: true, name: true } },
            nature: { select: { id: true, description: true } },
            subCategory: { select: { id: true, description: true } },
            installments: {
              // Com a forma, a conta e a data do recebimento, como no Fluxo
              select: CURRENT_INSTALLMENT_SELECT,
              orderBy: { dueDate: 'desc' },
            },
          },
        },
      },
    });

    const groupedByDate = days.map((day) => {
      const ofDay = new Set(day.ids);
      const dayInstallments = installments.filter((inst) => ofDay.has(inst.id));
      const expectedRevenue = dayInstallments
        // Nem o título cancelado nem a parcela cancelada de um título ativo
        .filter(
          (inst) =>
            inst.receivable?.status !== 'CANCELED' &&
            inst.status !== 'CANCELED',
        )
        .reduce(
          (sum, inst) => sum + (inst.amount || 0) + (inst.additionalFee || 0),
          0,
        );

      const receivables = dayInstallments.map((inst) => {
        return {
          type: 'receivable',
          id: inst.receivable?.id || null,
          totalValue: inst.receivable?.totalValue || 0,
          totalAdditionalFee: inst.receivable?.mainAdditionalFee || 0,
          totalAmount: inst.receivable?.totalAmount || 0,
          totalPaid: (inst.receivable?.installments || []).reduce(
            (sum, item) => {
              return sum + (item.paidAmount ?? 0);
            },
            0,
          ),
          description: inst.receivable?.description || '',
          client: inst.receivable?.client
            ? {
                id: inst.receivable.client.id,
                name: inst.receivable.client.name,
                cnpj: inst.receivable.client.cnpj,
                cpf: inst.receivable.client.cpf,
              }
            : null,
          subCategory: inst.receivable?.subCategory
            ? {
                id: inst.receivable.subCategory.id,
                name: inst.receivable.subCategory.description,
              }
            : null,
          nature: inst.receivable?.nature
            ? {
                id: inst.receivable.nature.id,
                name: inst.receivable.nature.description,
              }
            : null,
          installmentsQuantity: inst.receivable?.installments?.length || 0,
          period: inst.receivable?.referenceDate || null,
          notes: inst.receivable?.notes || '',
          status: inst.receivable?.status || 'UNKNOWN',
          // "⚠️ Pendência" (PA-5): ao receber, libera esta venda
          pendency: pendencyOf(inst.receivable),
          // Na listagem, retornamos apenas a parcela atual (correspondente à data da linha)
          currentInstallment: (() => {
            const currentInst = inst.receivable?.installments?.find(
              (i) => i.id === inst.id,
            );
            // A mesma parcela que o Fluxo manda (current-installment.ts). A
            // lista montava a sua, sem a forma de pagamento nem a conta
            return currentInst
              ? currentInstallmentView(
                  currentInst,
                  isCanceledInstallment(
                    currentInst.status,
                    inst.receivable?.status,
                  )
                    ? 'CANCELED'
                    : this.getActualStatus(currentInst),
                )
              : null;
          })(),
        };
      });

      return {
        date: day.date,
        expectedRevenue,
        transactions: receivables,
      };
    });
    return {
      total,
      lastPage,
      data: groupedByDate,
    };
  }

  async findOne(id: string) {
    const receivable = await this.prisma.receivable.findUnique({
      where: { id },
      include: {
        client: true,
        nature: true,
        subCategory: true,
        installments: {
          include: {
            paymentCondition: true,
            bankAccount: { include: { bank: true } },
          },
          orderBy: { installmentNumber: 'asc' },
        },
        quotation: {
          select: {
            quotationPayment: { select: { type: true } },
            // A venda que o título "⚠️ Pendência" libera (PA-5)
            id: true,
            status: true,
            quotationNumber: true,
            series: { select: { code: true } },
          },
        },
      },
    });
    if (!receivable)
      throw new NotFoundException('Conta a receber não encontrada.');

    const invoiceType = receivable.quotation?.quotationPayment?.type ?? null;

    // Aplicar status dinâmico nas parcelas
    return {
      ...receivable,
      invoiceType,
      pendency: pendencyOf(receivable),
      installments: receivable.installments.map((installment) =>
        this.applyDynamicStatus(installment),
      ),
    };
  }

  /**
   * Os cadastros citados no corpo precisam ser da empresa do título. A
   * empresa vem do próprio título (a rota já conferiu que é da sessão).
   */
  private async assertRefsOfReceivable(
    receivableId: string,
    refs: FinancialRefs,
  ) {
    const receivable = await this.prisma.receivable.findUnique({
      where: { id: receivableId },
      select: { companyId: true },
    });
    // Sem o título, o fluxo de cada rota responde o 404
    if (!receivable) return;
    await assertFinancialRefsOfCompany(this.prisma, receivable.companyId, refs);
  }

  async updateTitle(
    id: string,
    dto: UpdateReceivableDto,
    userId?: string,
    userName?: string,
  ) {
    // A empresa (CNPJ) nova precisa ser da conta do título (LL-1)
    if (dto.subCompanyId) {
      const owner = await this.prisma.receivable.findUnique({
        where: { id },
        select: { companyId: true },
      });
      if (owner) {
        await assertBelongsToCompany(
          this.prisma.company,
          dto.subCompanyId,
          accountCompaniesWhere(owner.companyId),
          'Empresa não encontrada.',
        );
      }
    }
    await this.assertRefsOfReceivable(id, {
      clientId: dto.clientId,
      natureId: dto.natureId,
      subCategoryId: dto.subCategoryId,
    });

    try {
      // Capturar estado anterior
      const before = await this.prisma.receivable.findUnique({
        where: { id },
        select: {
          description: true,
          totalAmount: true,
          referenceDate: true,
          clientId: true,
          supplierId: true,
          natureId: true,
          subCategoryId: true,
          notes: true,
        },
      });

      // Gerar notas automáticas para as alterações
      const notesToAdd: string[] = [];

      // Verificar alteração no valor total
      if (
        dto.totalAmount !== undefined &&
        before.totalAmount !== dto.totalAmount
      ) {
        notesToAdd.push(
          FinancialNotesUtil.generateTotalAmountChangeNote(
            before.totalAmount,
            dto.totalAmount,
          ),
        );
      }

      // Adicionar as notas ao DTO se houver alterações
      let dataToUpdate = { ...dto };
      if (notesToAdd.length > 0) {
        const updatedNotes = FinancialNotesUtil.appendNote(
          before.notes,
          FinancialNotesUtil.generateMultipleChangesNote(notesToAdd),
        );
        dataToUpdate = { ...dataToUpdate, notes: updatedNotes };
      }

      const updatedReceivable = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.receivable.update({
          where: { id },
          data: dataToUpdate,
        });

        // Registrar no histórico
        if (userId) {
          const changedFields = Object.keys(dto).filter(
            (key) => dto[key] !== before[key],
          );

          if (changedFields.length > 0) {
            await tx.receivableHistory.create({
              data: {
                receivableId: id,
                action: 'UPDATE_TITLE',
                description: this.historyService.getUpdateTitleDescription({
                  after: dto,
                }),
                changes: {
                  before,
                  after: dto,
                } as any,
                createdBy: userId,
                createdByName: userName,
              },
            });
          }
        }

        return updated;
      });

      return updatedReceivable;
    } catch (error) {
      this.logger.error(
        'Erro ao atualizar título da conta a receber',
        error.stack,
      );
      throw new Error('Failed to update receivable title.');
    }
  }

  async cancel(
    id: string,
    dto: CancelReceivableDto,
    userId?: string,
    userName?: string,
  ) {
    try {
      const receivable = await this.findOne(id);

      // Verifica se o título já está cancelado
      if (receivable.status === 'CANCELED') {
        throw new Error('A conta a receber já foi cancelada.');
      }
      if ((receivable as { releasesQuotation?: boolean }).releasesQuotation) {
        const held = await this.prisma.quotation.count({
          where: { id: receivable.quotationId, status: 'PENDING_PAYMENT' },
        });
        if (held) throw new Error(HOLD_RECEIVABLE_CANCEL);
      }

      // Receita recebida nao se cancela: o dinheiro entrou e esta no caixa.
      // Cancelar sumia com ele do relatorio financeiro sem estornar nada.
      const recebidas = parcelasComPagamento(receivable.installments);
      if (recebidas.length > 0) {
        const total = recebidas.reduce(
          (soma, parcela) => soma + (parcela.paidAmount ?? 0),
          0,
        );
        throw new BadRequestException(
          `Não é possível cancelar: esta conta tem ${recebidas.length} parcela(s) com pagamento registrado (R$ ${(total / 100).toFixed(2)}). Desfaça o pagamento antes de cancelar.`,
        );
      }

      // Cancela as parcelas em aberto. O `findOne` devolve a vencida como
      // OVERDUE: olhando só PENDING, ela seguia em aberto no banco com o
      // título já cancelado, e continuava nos totais do fluxo
      const updates = receivable.installments
        .filter(
          (installment) =>
            installment.status === 'PENDING' ||
            installment.status === 'OVERDUE',
        )
        .map((installment) =>
          this.prisma.receivableInstallment.update({
            where: { id: installment.id },
            data: { status: 'CANCELED' },
          }),
        );

      // Realiza a transação
      await this.prisma.$transaction([
        ...updates,
        this.prisma.receivable.update({
          where: { id },
          data: {
            status: 'CANCELED',
            ...dto,
          },
        }),
      ]);

      // Registrar no histórico
      if (userId) {
        await this.historyService.createReceivableHistory({
          receivableId: id,
          action: 'CANCEL',
          description: this.historyService.getCancelDescription(
            dto.cancelReason,
          ),
          metadata: {
            cancelReason: dto.cancelReason,
            cancelNotes: dto.cancelNotes,
          },
          createdBy: userId,
          createdByName: userName,
        });
      }

      // Cancela títulos relacionados se for um título principal da venda
      if (receivable.quotationId && receivable.financialType === 'MAIN') {
        await this.baseService.cancelRelatedFinancials(receivable.quotationId);
      }

      return { message: 'Conta a receber cancelada com sucesso.' };
    } catch (error) {
      // Erro de regra de negocio precisa chegar na tela: sem isso a guarda
      // virava falha silenciosa e a tela achava que tinha cancelado. O resto
      // segue engolido como antes (divida tecnica ja registrada nos testes).
      if (error instanceof HttpException) throw error;
      this.logger.error('Erro ao cancelar conta a receber', error.stack);
    }
  }

  async undoCancel(
    id: string,
    dto: UndoCancelReceivableDto,
    userId?: string,
    userName?: string,
  ) {
    try {
      const receivable = await this.findOne(id);

      // Verifica se o título está cancelado
      if (receivable.status !== 'CANCELED') {
        throw new BadRequestException('A conta a receber não está cancelada.');
      }

      // Atualiza o status de todas as parcelas com status "CANCELED" para "PENDING"
      const updates = receivable.installments
        .filter((installment) => installment.status === 'CANCELED')
        .map((installment) =>
          this.prisma.receivableInstallment.update({
            where: { id: installment.id },
            data: { status: 'PENDING' },
          }),
        );

      // Realiza a transação
      await this.prisma.$transaction([
        ...updates,
        this.prisma.receivable.update({
          where: { id },
          data: {
            status: 'PENDING',
            changeNotes: dto.undoCancelNotes,
            changeReason: dto.undoCancelReason,
            cancelReason: null,
            cancelNotes: null,
          },
        }),
      ]);

      // Registrar no histórico
      if (userId) {
        await this.historyService.createReceivableHistory({
          receivableId: id,
          action: 'UNDO_CANCEL',
          description: this.historyService.getUndoCancelDescription(),
          metadata: {
            undoCancelReason: dto.undoCancelReason,
            undoCancelNotes: dto.undoCancelNotes,
          },
          createdBy: userId,
          createdByName: userName,
        });
      }

      // Reativa títulos relacionados se for um título principal da venda
      if (receivable.quotationId && receivable.financialType === 'MAIN') {
        await this.baseService.reactivateRelatedFinancials(
          receivable.quotationId,
        );
      }

      return {
        message: 'Cancelamento da conta a receber desfeito com sucesso.',
      };
    } catch (error) {
      this.logger.error(
        'Erro ao desfazer cancelamento da conta a receber',
        error.stack,
      );
      throw error;
    }
  }

  async remove(id: string) {
    // Os arquivos do lançamento saem com ele (ARQ-1)
    let fileKeys: string[] = [];
    const removed = await this.prisma.$transaction(async (tx) => {
      await tx.receivableInstallment.deleteMany({
        where: { receivableId: id },
      });
      await tx.receivableHistory.deleteMany({
        where: { receivableId: id },
      });
      fileKeys = await deleteEntryFilesInTx(tx, 'RECEIVABLE', id);
      return await tx.receivable.delete({ where: { id } });
    });
    await discardEntryFiles(this.prisma, this.fileStorage, fileKeys);
    return removed;
  }

  async count(companyId?: string) {
    return this.prisma.receivable.count({
      where: companyId ? { companyId } : undefined,
    });
  }

  async getHistory(id: string) {
    return this.historyService.getReceivableHistory(id);
  }

  async payInstallment(
    installmentId: string,
    payInstallmentDto: PayInstallmentDto,
    userId?: string,
    userName?: string,
    // `batch`: a parcela faz parte da baixa de todas as parcelas do título,
    // que escreve uma nota só para o conjunto
    options: { batch?: boolean } = {},
  ) {
    const {
      paymentConditionId,
      bankAccountId,
      paidDate,
      differenceNatureId,
      differenceCategoryId,
    } = payInstallmentDto;
    // O recebido é centavo inteiro (01/01/2027): a parcela gravada com
    // fração (R$ 91,354437) baixa pelos R$ 91,35 que a tela mostra, e a
    // sobra de R$ 0,004 não é diferença a lançar
    const amount = wholeCents(payInstallmentDto.amount);
    const difference = wholeCentsOrSame(payInstallmentDto.difference);

    // Buscar parcela e título associado para validar natureza e categoria
    const installmentData = await this.prisma.receivableInstallment.findFirst({
      where: {
        id: installmentId,
      },
      include: {
        receivable: {
          select: {
            natureId: true,
            subCategoryId: true,
            companyId: true,
          },
        },
      },
    });

    if (!installmentData) {
      throw new NotFoundException('Parcela não encontrada.');
    }

    // A conta bancária decide em que caixa o recebimento cai
    await assertFinancialRefsOfCompany(
      this.prisma,
      installmentData.receivable.companyId,
      {
        bankAccountId,
        paymentConditionId,
        natureId: differenceNatureId,
        subCategoryId: differenceCategoryId,
      },
    );

    // Barrado aqui, antes de qualquer escrita: a baixa grava a parcela
    // numa transacao e so depois compensa, entao valor zerado deixaria a
    // parcela PAGA com paidAmount zerado e a compensacao falhando fora dela.
    if (!(amount > 0)) {
      throw new BadRequestException(
        'Informe o valor recebido para dar baixa na parcela.',
      );
    }

    // Validar se o título possui natureza e categoria configuradas
    if (
      !installmentData.receivable.natureId ||
      !installmentData.receivable.subCategoryId
    ) {
      throw new BadRequestException(
        'Natureza e categoria devem estar configuradas no título para realizar o pagamento.',
      );
    }

    // Validar status da parcela
    if (
      installmentData.status !== 'PENDING' &&
      installmentData.status !== 'PROVISIONED'
    ) {
      throw new BadRequestException(
        'Parcela deve estar pendente ou provisionada para ser paga.',
      );
    }

    // Validação dos campos de diferença
    if (difference && difference !== 0) {
      await this.baseService.validatePaymentDifference(
        difference,
        differenceNatureId,
        differenceCategoryId,
        'receivable',
      );
    }

    const bankAccountData = await this.prisma.bankAccountCashControl.findFirst({
      where: {
        bankAccountId: bankAccountId,
        paymentCondition: {
          id: paymentConditionId,
        },
      },
    });

    if (!bankAccountData) {
      throw new BadRequestException(
        'Configuração de conta bancária não encontrada para os dados fornecidos.',
      );
    }

    // A taxa da operadora na baixa em uma etapa (Maicol, 15/12/2026): quem
    // não concilia informa na baixa o valor que caiu na conta. Conferida aqui,
    // antes de qualquer escrita; lançada na compensação, logo abaixo. Na conta
    // que provisiona, a taxa fica para a compensação, quando o dinheiro cai.
    const cardFee =
      payInstallmentDto.deposited != null &&
      bankAccountData.incomeType !== 'PROVISION'
        ? await resolveCardFee(this.prisma, {
            received: amount,
            deposited: payInstallmentDto.deposited,
            feeSupplierId:
              payInstallmentDto.feeSupplierId ??
              (
                await this.prisma.paymentCondition.findFirst({
                  where: { id: paymentConditionId },
                  select: { feeSupplierId: true },
                })
              )?.feeSupplierId,
            companyId: installmentData.receivable.companyId,
          })
        : null;

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        // O caixa antes de tudo (Lista Lite 24/11, itens 5 e 6): sem caixa
        // aberto, a baixa é recusada aqui e a parcela não fica paga. Antes, a
        // parcela virava paga e só a compensação, depois, recusava: a tela
        // mostrava o erro, a parcela ficava paga e o histórico não gravava
        if (bankAccountData.incomeType !== 'PROVISION') {
          await manualBaixaTarget(tx, bankAccountId, new Date(paidDate));
        }
        // Atualiza o status da parcela para "PAGO" e adiciona a data do pagamento
        const data: Prisma.ReceivableInstallmentUncheckedUpdateInput = {
          status:
            bankAccountData.incomeType === 'PROVISION' ? 'PROVISIONED' : 'PAID',
          paidAmount: amount,
          paymentConditionId,
          bankAccountId,
        };
        if (bankAccountData.incomeType === 'PROVISION') {
          data['provisionDate'] = new Date(paidDate);
        } else {
          data['paidDate'] = new Date(paidDate);
        }

        // Só quem pega a parcela como a leu a baixa: dois pedidos ao mesmo
        // tempo (duas pessoas, duas abas) não lançam em dobro na conta. Na
        // baixa de todas as parcelas, só a que ainda está em aberto
        const claimed = await tx.receivableInstallment.updateMany({
          where: {
            id: installmentId,
            status: options.batch ? 'PENDING' : installmentData.status,
          },
          data: data as Prisma.ReceivableInstallmentUncheckedUpdateManyInput,
        });
        if (!claimed.count) {
          throw new BadRequestException(INSTALLMENT_NOT_OPEN);
        }
        const installment = await tx.receivableInstallment.findUniqueOrThrow({
          where: { id: installmentId },
        });

        // Criar lançamento para diferença se necessário
        if (difference && difference !== 0) {
          const originalReceivable = await tx.receivable.findUnique({
            where: { id: installmentData.receivableId },
            select: {
              companyId: true,
              clientId: true,
              supplierId: true,
              referenceDate: true,
              description: true,
            },
          });

          // Para receivables: difference > 0 = receita adicional, difference < 0 = despesa adicional
          const transactionType = difference < 0 ? 'payable' : 'receivable';
          const differenceDescription = differenceDescriptionOf(
            installmentData.installmentNumber,
            originalReceivable.description,
          );

          if (transactionType === 'payable') {
            // Criar conta a pagar para diferença negativa (recebi menos = despesa adicional)
            const newPayable = await tx.payable.create({
              data: {
                referenceDate: originalReceivable.referenceDate, // Herdar data de referência da transação original
                description: differenceDescription,
                // A parcela que criou este título: sai junto no desfazer
                fromInstallmentId: installmentId,
                companyId: originalReceivable.companyId,
                clientId: originalReceivable.clientId, // Herdar clientId da transação original
                supplierId: originalReceivable.supplierId, // Herdar supplierId da transação original
                natureId: differenceNatureId,
                subCategoryId: differenceCategoryId,
                totalAmount: Math.abs(difference),
                installmentQty: 1,
              },
            });

            // CORREÇÃO: Diferença segue o mesmo padrão da transação original
            const differenceStatus =
              bankAccountData.incomeType === 'PROVISION'
                ? 'PROVISIONED'
                : 'PAID';
            const dateField =
              bankAccountData.incomeType === 'PROVISION'
                ? 'provisionDate'
                : 'paidDate';

            const newPayableInstallment = await tx.payableInstallment.create({
              data: {
                installmentNumber: 1,
                dueDate: new Date(paidDate),
                amount: Math.abs(difference),
                paidAmount: Math.abs(difference),
                status: differenceStatus,
                [dateField]: new Date(paidDate),
                paymentConditionId,
                bankAccountId,
                payableId: newPayable.id,
              },
            });

            // NOVO: Só impacta o caixa se não for PROVISION
            if (bankAccountData.incomeType !== 'PROVISION') {
              // Fazer compensação dentro da mesma transação
              const amount = newPayableInstallment.paidAmount || 0;

              // Busca o caixa aberto
              // O caixa em que a baixa entra: o do dia, o aberto, ou retroativo no
              // aberto quando o dia do fato fechou (CX-3)
              const openCashRegister = await manualBaixaTarget(
                tx,
                bankAccountId,
                new Date(paidDate),
              );

              if (openCashRegister) {
                await tx.transaction.create({
                  data: {
                    type: 'OUTCOME',
                    amount: amount,
                    description: differenceDescription,
                    transactionDate: new Date(paidDate),
                    payableInstallment: {
                      connect: { id: newPayableInstallment.id },
                    },
                    ...(openCashRegister.id
                      ? {
                          cashRegister: {
                            connect: { id: openCashRegister.id },
                          },
                        }
                      : {}),
                    bankAccount: {
                      connect: { id: openCashRegister.bankAccountId },
                    },
                    retroactive: openCashRegister.retroactive,
                    operationDate: openCashRegister.operationDate,
                  },
                });

                // Atualiza o valor total do caixa
                if (openCashRegister.id)
                  await tx.cashRegister.update({
                    where: { id: openCashRegister.id },
                    data: { totalOutcomes: { increment: amount } },
                  });
              }
            }
          } else {
            // Criar conta a receber para diferença positiva (recebi mais = receita adicional)
            const newReceivable = await tx.receivable.create({
              data: {
                referenceDate: originalReceivable.referenceDate, // Herdar data de referência da transação original
                description: differenceDescription,
                // A parcela que criou este título: sai junto no desfazer
                fromInstallmentId: installmentId,
                companyId: originalReceivable.companyId,
                clientId: originalReceivable.clientId, // Herdar clientId da transação original
                supplierId: originalReceivable.supplierId, // Herdar supplierId da transação original
                natureId: differenceNatureId,
                subCategoryId: differenceCategoryId,
                totalAmount: Math.abs(difference),
                installmentQty: 1,
              },
            });

            // CORREÇÃO: Diferença segue o mesmo padrão da transação original
            const differenceStatus =
              bankAccountData.incomeType === 'PROVISION'
                ? 'PROVISIONED'
                : 'PAID';
            const dateField =
              bankAccountData.incomeType === 'PROVISION'
                ? 'provisionDate'
                : 'paidDate';

            const newReceivableInstallment =
              await tx.receivableInstallment.create({
                data: {
                  installmentNumber: 1,
                  dueDate: new Date(paidDate),
                  amount: Math.abs(difference),
                  paidAmount: Math.abs(difference),
                  status: differenceStatus,
                  [dateField]: new Date(paidDate),
                  paymentConditionId,
                  bankAccountId,
                  receivableId: newReceivable.id,
                },
              });

            // NOVO: Só impacta o caixa se não for PROVISION
            if (bankAccountData.incomeType !== 'PROVISION') {
              // Fazer compensação dentro da mesma transação
              const amount = newReceivableInstallment.paidAmount || 0;

              // Busca o caixa aberto
              // O caixa em que a baixa entra: o do dia, o aberto, ou retroativo no
              // aberto quando o dia do fato fechou (CX-3)
              const openCashRegister = await manualBaixaTarget(
                tx,
                bankAccountId,
                new Date(paidDate),
              );

              if (openCashRegister) {
                await tx.transaction.create({
                  data: {
                    type: 'INCOME',
                    amount: amount,
                    description: differenceDescription,
                    transactionDate: new Date(paidDate),
                    receivableInstallment: {
                      connect: { id: newReceivableInstallment.id },
                    },
                    ...(openCashRegister.id
                      ? {
                          cashRegister: {
                            connect: { id: openCashRegister.id },
                          },
                        }
                      : {}),
                    bankAccount: {
                      connect: { id: openCashRegister.bankAccountId },
                    },
                    retroactive: openCashRegister.retroactive,
                    operationDate: openCashRegister.operationDate,
                  },
                });

                // Atualiza o valor total do caixa
                if (openCashRegister.id)
                  await tx.cashRegister.update({
                    where: { id: openCashRegister.id },
                    data: { totalIncomes: { increment: amount } },
                  });
              }
            }
          }
        }

        return installment;
      });

      await this.updateReceivableStatus(result.receivableId);

      // Chama compensateInstallment após atualizar a parcela. A taxa da
      // operadora informada na baixa sai junto, pela mesma regra
      if (bankAccountData.incomeType !== 'PROVISION') {
        await this.compensateInstallment(
          installmentId,
          {
            paidDate,
            ...(cardFee
              ? {
                  amount: payInstallmentDto.deposited,
                  feeSupplierId: cardFee.supplierId,
                }
              : {}),
          },
          { afterBaixa: true },
        );
      }

      // Buscar dados completos da parcela atualizada para retornar
      const updatedInstallment =
        await this.prisma.receivableInstallment.findUnique({
          where: { id: installmentId },
          include: {
            paymentCondition: true,
            bankAccount: { include: { bank: true } },
          },
        });

      // Registrar no histórico
      if (userId) {
        const hasDifference = difference && difference !== 0;
        await this.historyService.createReceivableHistory({
          receivableId: result.receivableId,
          action: hasDifference ? 'PAID_WITH_DIFFERENCE' : 'PAY_INSTALLMENT',
          description: hasDifference
            ? this.historyService.getPayInstallmentDescription(
                updatedInstallment.installmentNumber,
              ) + ` (com diferença de ${(difference / 100).toFixed(2)})`
            : this.historyService.getPayInstallmentDescription(
                updatedInstallment.installmentNumber,
              ),
          metadata: {
            installmentNumber: updatedInstallment.installmentNumber,
            amount: updatedInstallment.amount,
            paidAmount: updatedInstallment.paidAmount,
            paidDate,
            paymentConditionId: updatedInstallment.paymentConditionId,
            paymentConditionName: updatedInstallment.paymentCondition?.name,
            bankAccountId: updatedInstallment.bankAccountId,
            bankAccountName: updatedInstallment.bankAccount?.name,
            hasDifference: !!hasDifference,
            differenceAmount: hasDifference ? difference : undefined,
            differenceType: hasDifference
              ? difference < 0
                ? 'expense'
                : 'income'
              : undefined,
          },
          createdBy: userId,
          createdByName: userName,
        });
      }

      // A baixa do título "⚠️ Pendência" libera a venda (PA-6)
      await releaseHeldSales(this.moduleRef, this.prisma, [installmentId]);

      // A provisionada que vai virar paga sozinha na data (01/01/2027): o
      // que o sistema fará sozinho fica explicado nas Observações do título.
      // A que tem data de antes de a opção ser ligada não entra, e a nota
      // diz isso
      if (
        !options.batch &&
        bankAccountData.incomeType === 'PROVISION' &&
        bankAccountData.autoCompensate
      ) {
        const explained = {
          installmentNumber: updatedInstallment.installmentNumber,
          method: updatedInstallment.paymentCondition?.name ?? '',
          account: updatedInstallment.bankAccount?.name ?? '',
        };
        await this.appendTitleNote(result.receivableId, () =>
          autoCompensateCovers(
            autoCompensateDay(updatedInstallment),
            bankAccountData.autoCompensateSince,
          )
            ? autoProvisionedNote(explained)
            : autoNotCoveredNote({
                ...explained,
                since: autoCompensateSinceBR(
                  bankAccountData.autoCompensateSince,
                ),
              }),
        );
      }

      return {
        message: 'Parcela paga com sucesso.',
        installment: {
          id: updatedInstallment.id,
          installmentNumber: updatedInstallment.installmentNumber,
          status: updatedInstallment.status,
          amount: updatedInstallment.amount,
          paidAmount: updatedInstallment.paidAmount,
          dueDate: updatedInstallment.dueDate,
          paidDate: updatedInstallment.paidDate,
          bankAccount: updatedInstallment.bankAccount,
        },
      };
    } catch (error) {
      this.logger.error('Erro ao pagar parcela', error.stack);
      throw new BadRequestException(error.message);
    }
  }

  /**
   * Uma nota do sistema nas Observações do título. Nunca derruba a baixa,
   * que já está gravada quando a nota é escrita: por isso o texto é montado
   * aqui dentro (`note`), e o que falhar ao montá-lo só fica no registro.
   */
  private async appendTitleNote(
    receivableId: string,
    note: () => string | Promise<string>,
  ) {
    try {
      const text = await note();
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
    } catch (error) {
      this.logger.error(
        `Nota não gravada nas observações do título ${receivableId}: ${error?.message}`,
      );
    }
  }

  /**
   * O cartão parcelado (Maicol, 01/01/2027): o cliente passa o cartão uma
   * vez só, e a baixa de uma parcela leva junto as outras parcelas em aberto
   * do título. Cada uma é baixada pela regra de sempre (`payInstallment`):
   * na conta que provisiona, ficam provisionadas; na que compensa na baixa,
   * ficam pagas, e a taxa da operadora (o total recebido menos o total que
   * caiu na conta) é repartida entre elas. Nenhuma fica em aberto para
   * vencer, e as Observações do título explicam o que aconteceu.
   *
   * `amount` é a soma das parcelas em aberto e `deposited`, o total que
   * caiu na conta. Diferença (juros, desconto) não entra: é de uma parcela.
   */
  async payAllOpenInstallments(
    installmentId: string,
    dto: PayInstallmentDto,
    userId?: string,
    userName?: string,
  ) {
    if (
      (dto.difference != null && Number(dto.difference) !== 0) ||
      dto.differenceNatureId ||
      dto.differenceCategoryId
    ) {
      throw new BadRequestException(
        'Para baixar todas as parcelas de uma vez, o valor recebido precisa ser o total delas. Com diferença a lançar, baixe uma parcela por vez.',
      );
    }

    const clicked = await this.prisma.receivableInstallment.findFirst({
      where: { id: installmentId },
      select: { receivableId: true },
    });
    if (!clicked) throw new NotFoundException('Parcela não encontrada.');

    // PENDING cobre a vencida: o vencido é calculado nas consultas
    const open = await this.prisma.receivableInstallment.findMany({
      where: { receivableId: clicked.receivableId, status: 'PENDING' },
      orderBy: { installmentNumber: 'asc' },
      select: {
        id: true,
        installmentNumber: true,
        amount: true,
        additionalFee: true,
        dueDate: true,
      },
    });
    if (!open.some((row) => row.id === installmentId)) {
      throw new BadRequestException(INSTALLMENT_NOT_OPEN);
    }

    const values = open.map((row) => wholeCents(installmentValueOf(row)));
    const total = values.reduce((sum, value) => sum + value, 0);
    if (values.some((value) => !(value > 0))) {
      throw new BadRequestException(
        'Este título tem parcela em aberto sem valor: baixe uma parcela por vez.',
      );
    }
    // A tela mostrou a soma das parcelas em aberto: se ela mudou (outra
    // pessoa baixou ou editou uma parcela), nada é baixado às cegas
    if (wholeCents(dto.amount) !== total) {
      throw new BadRequestException(
        'As parcelas em aberto deste título mudaram. Atualize a tela e tente de novo.',
      );
    }

    const deposited = wholeCentsOrSame(dto.deposited);
    if (deposited != null && !(deposited > 0)) {
      throw new BadRequestException(DEPOSIT_REQUIRED);
    }
    if (deposited != null && deposited > total) {
      throw new BadRequestException(DEPOSIT_ABOVE_RECEIVED);
    }
    const fees =
      deposited != null && deposited < total
        ? splitFee(total - deposited, values)
        : null;
    if (fees?.some((fee, index) => !(values[index] - fee > 0))) {
      throw new BadRequestException(
        'O valor que caiu na conta é baixo demais para repartir a taxa entre as parcelas: baixe uma parcela por vez.',
      );
    }

    const single = {
      paidDate: dto.paidDate,
      paymentConditionId: dto.paymentConditionId,
      bankAccountId: dto.bankAccountId,
    };
    // Só esta parcela está em aberto: é a baixa de sempre
    if (open.length === 1) {
      return this.payInstallment(
        installmentId,
        {
          ...single,
          amount: total,
          ...(deposited != null
            ? { deposited, feeSupplierId: dto.feeSupplierId }
            : {}),
        },
        userId,
        userName,
      );
    }

    // A regra da conta para a forma escolhida: é o que a nota das
    // Observações conta (provisiona ou não, compensa sozinha ou não)
    const ruleOfAccount = () =>
      this.prisma.bankAccountCashControl.findFirst({
        where: {
          bankAccountId: dto.bankAccountId,
          paymentCondition: { id: dto.paymentConditionId },
        },
        select: {
          incomeType: true,
          autoCompensate: true,
          autoCompensateSince: true,
          paymentCondition: { select: { name: true } },
          bankAccount: { select: { name: true } },
        },
      });

    let done = 0;
    let clickedResult: Awaited<ReturnType<typeof this.payInstallment>> | null =
      null;
    for (const [index, row] of open.entries()) {
      try {
        const paid = await this.payInstallment(
          row.id,
          {
            ...single,
            amount: values[index],
            ...(fees
              ? {
                  deposited: values[index] - fees[index],
                  feeSupplierId: dto.feeSupplierId,
                }
              : {}),
          },
          userId,
          userName,
          { batch: true },
        );
        if (row.id === installmentId) clickedResult = paid;
        done += 1;
      } catch (error) {
        // A primeira recusa acontece antes de qualquer escrita: vale a
        // mensagem dela. Depois disso, a pessoa precisa saber o que entrou
        if (!done) throw error;
        // O que entrou fica explicado no título, como na baixa inteira
        await this.appendTitleNote(clicked.receivableId, async () => {
          const rule = await ruleOfAccount();
          return partlySettledNote({
            settled: open.slice(0, done).map((item) => item.installmentNumber),
            left: open.slice(done).map((item) => item.installmentNumber),
            method: rule?.paymentCondition?.name ?? '',
            account: rule?.bankAccount?.name ?? '',
            day: calendarDateBR(new Date(dto.paidDate)),
            provisioned: rule?.incomeType === 'PROVISION',
            reason: error?.message ?? '',
          });
        });
        throw new BadRequestException(
          `Foram baixadas ${done} de ${open.length} parcelas. A parcela ${row.installmentNumber} não foi baixada: ${error?.message}`,
        );
      }
    }

    await this.appendTitleNote(clicked.receivableId, async () => {
      const rule = await ruleOfAccount();
      const provisioned = rule?.incomeType === 'PROVISION';
      // As parcelas com data de antes de a opção ser ligada: essas o
      // sistema não compensa sozinho, e a nota diz quais são
      const notCovered =
        provisioned && rule?.autoCompensate
          ? open
              .filter(
                (row) =>
                  !autoCompensateCovers(
                    autoCompensateDay({
                      dueDate: row.dueDate,
                      provisionDate: new Date(dto.paidDate),
                    }),
                    rule.autoCompensateSince,
                  ),
              )
              .map((row) => row.installmentNumber)
          : [];
      return allSettledNote({
        count: open.length,
        method: rule?.paymentCondition?.name ?? '',
        account: rule?.bankAccount?.name ?? '',
        day: calendarDateBR(new Date(dto.paidDate)),
        provisioned,
        autoCompensate: !!rule?.autoCompensate,
        fee: !provisioned && fees ? total - deposited : 0,
        since: autoCompensateSinceBR(rule?.autoCompensateSince),
        notCovered,
      });
    });

    return {
      ...clickedResult,
      message: `${open.length} parcelas baixadas com sucesso.`,
      settled: open.length,
    };
  }

  async compensateInstallment(
    installmentId: string,
    compensateDto: CompensateDto,
    // `afterBaixa`: a baixa na conta que não provisiona já deixou a parcela
    // paga e chama aqui só para lançar na conta. Sem ele é o "Compensar" da
    // tela, feito por `userId`
    options: { afterBaixa?: boolean; userId?: string; userName?: string } = {},
  ): Promise<void> {
    const { paidDate } = compensateDto;
    const paidDateFormatted = add(new Date(paidDate), { days: 0 });

    const done = await this.prisma.$transaction(async (tx) => {
      const installment = await tx.receivableInstallment.findFirst({
        where: { id: installmentId },
        include: {
          receivable: { select: { description: true, companyId: true } },
          paymentCondition: {
            select: { id: true, name: true, feeSupplierId: true },
          },
          bankAccount: { select: { name: true } },
        },
      });
      if (!installment) {
        throw new BadRequestException('Parcela não encontrada.');
      }

      const amount = installment.paidAmount || 0;
      const bankAccountId = installment.bankAccountId;

      // A taxa da operadora (Maicol, 15/12/2026): o valor que caiu na conta é
      // menor que o recebido, e a diferença vira despesa do fornecedor que
      // fica com ela. O recebimento entra cheio e a taxa sai ao lado: a conta
      // fica com o líquido, e a taxa aparece no fluxo.
      const fee = await resolveCardFee(tx, {
        received: amount,
        deposited: compensateDto.amount,
        feeSupplierId:
          compensateDto.feeSupplierId ??
          installment.paymentCondition?.feeSupplierId,
        companyId: installment.receivable?.companyId,
      });

      // Compensar e a baixa de um pagamento que ja existe. Sem valor
      // registrado, a parcela virava PAGA com paidAmount zerado e o caixa
      // recebia um lancamento de R$ 0,00 — dinheiro que o relatorio
      // financeiro exibia pelo valor de face da parcela.
      if (amount <= 0) {
        throw new BadRequestException(
          'Esta parcela não tem pagamento registrado para compensar. Registre o recebimento antes de compensar.',
        );
      }

      if (!bankAccountId) {
        throw new BadRequestException(
          'Conta bancária não definida na parcela.',
        );
      }

      // O "Compensar" só pega a parcela ainda provisionada (01/01/2027).
      // Antes ele não olhava a situação: compensar de novo a parcela já
      // compensada (tela desatualizada, ou a conciliação e a opção "Compensar
      // sozinho na data" terem passado antes) lançava o valor outra vez na
      // conta. Quem chega depois encontra a parcela paga e é recusado
      if (!options.afterBaixa) {
        const claimed = await tx.receivableInstallment.updateMany({
          where: { id: installmentId, status: 'PROVISIONED' },
          data: { status: 'PAID', paidDate: new Date(paidDate) },
        });
        if (!claimed.count) {
          throw new BadRequestException(INSTALLMENT_NOT_PROVISIONED);
        }
      }

      // Busca o caixa aberto
      // O caixa em que a baixa entra: o do dia, o aberto, ou retroativo no
      // aberto quando o dia do fato fechou (CX-3)
      const openCashRegister = await manualBaixaTarget(
        tx,
        bankAccountId,
        endOfDay(new Date(paidDateFormatted)),
      );

      await tx.transaction.create({
        data: {
          type: TransactionType.INCOME,
          amount: amount,
          // O número da parcela e o título, como na criação (N1b, 17/11/2026):
          // antes ia o id da parcela, que aparecia no caixa e na conciliação
          description: `Recebimento da parcela ${installment.installmentNumber} - ${installment.receivable?.description || 'Sem descrição'}`,
          transactionDate: new Date(paidDateFormatted),
          receivableInstallment: { connect: { id: installment.id } },
          ...(openCashRegister.id
            ? { cashRegister: { connect: { id: openCashRegister.id } } }
            : {}),
          bankAccount: { connect: { id: openCashRegister.bankAccountId } },
          retroactive: openCashRegister.retroactive,
          operationDate: openCashRegister.operationDate,
        },
      });

      // Atualiza o valor total do caixa
      if (openCashRegister.id)
        await tx.cashRegister.update({
          where: { id: openCashRegister.id },
          data: { totalIncomes: { increment: amount } },
        });

      if (fee) {
        await postCardFee(tx, {
          fee,
          installmentId,
          companyId: installment.receivable.companyId,
          description: cardFeeDescription(
            installment.paymentCondition?.name,
            installment.receivable?.description,
          ),
          date: new Date(paidDateFormatted),
          paymentConditionId: installment.paymentConditionId,
          bankAccountId,
          register: openCashRegister,
        });
        // O fornecedor informado na hora vira o padrão da forma que ainda
        // não tinha um
        if (
          installment.paymentCondition &&
          !installment.paymentCondition.feeSupplierId
        ) {
          await tx.paymentCondition.update({
            where: { id: installment.paymentCondition.id },
            data: { feeSupplierId: fee.supplierId },
          });
        }
      }

      await tx.receivableInstallment.update({
        where: { id: installmentId },
        data: {
          status: 'PAID',
          paidDate: new Date(paidDate),
        },
      });

      return {
        receivableId: installment.receivableId,
        installmentNumber: installment.installmentNumber,
        paidAmount: amount,
        bankAccountName: installment.bankAccount?.name,
        fee: fee?.amount ?? 0,
      };
    });
    // A compensação do título "⚠️ Pendência" libera a venda (PA-6)
    await releaseHeldSales(this.moduleRef, this.prisma, [installmentId]);

    // Compensada pela tela (01/01/2027): o título passa a Pago quando esta
    // era a última parcela, e o histórico guarda quem compensou. Na baixa,
    // quem chama já faz as duas coisas. Nada aqui desfaz a compensação, que
    // já está gravada
    if (!options.afterBaixa) {
      try {
        await this.updateReceivableStatus(done.receivableId);
        if (options.userId) {
          await this.historyService.createReceivableHistory({
            receivableId: done.receivableId,
            action: 'COMPENSATE',
            description: this.historyService.getCompensateDescription(
              done.installmentNumber,
            ),
            metadata: {
              installmentNumber: done.installmentNumber,
              bankAccountName: done.bankAccountName,
              paidAmount: done.paidAmount,
              paidDate,
              fee: done.fee,
            },
            createdBy: options.userId,
            createdByName: options.userName,
          });
        }
      } catch (error) {
        this.logger.error(
          `Parcela ${installmentId} compensada, mas o registro depois dela falhou: ${error?.message}`,
        );
      }
    }
  }

  async undoPaymentInstallment(
    installmentId: string,
    userId?: string,
    userName?: string,
    isAdmin = false,
    reason?: string,
    canCancelPaid = false,
  ) {
    try {
      const installmentData = await this.prisma.receivableInstallment.findFirst(
        {
          where: { id: installmentId },
        },
      );

      if (!installmentData) {
        throw new BadRequestException('Parcela não encontrada.');
      }

      if (
        installmentData.status !== 'PAID' &&
        installmentData.status !== 'PROVISIONED'
      ) {
        throw new BadRequestException(
          'A parcela não está paga ou provisionada.',
        );
      }

      // A venda recebida na frente de caixa se estorna pelo cancelamento
      // dela no caixa (FC-13): o dinheiro está na gaveta, não na conta.
      // Menos a parcela que tem o lançamento dela na conta (02/01/2027): a
      // do cartão parcelado já compensada entrou na conta depois do caixa, e
      // desfazer a baixa estorna esse lançamento
      const atCashier = installmentData.transactionId
        ? null
        : await this.prisma.pendingSale.findFirst({
            where: {
              path: 'POS',
              cancelled: false,
              quotation: {
                receivable: { some: { id: installmentData.receivableId } },
              },
            },
            select: { id: true },
          });
      if (atCashier) {
        throw new BadRequestException(
          'Esta venda foi recebida na frente de caixa: o estorno é pelo cancelamento da venda no caixa',
        );
      }

      // A venda recebida fora da frente de caixa (a conta sem fechamento
      // obrigatório): quem recebeu desfaz no mesmo dia; em outro dia, ou
      // outra pessoa, só com "Cancelar venda paga" (FC-13, D3, 03/12/2026)
      if (!isAdmin && !canCancelPaid) {
        const receivable = await this.prisma.receivable.findUnique({
          where: { id: installmentData.receivableId },
          select: { quotationId: true },
        });
        if (receivable?.quotationId) {
          const posting = await this.prisma.transaction.findFirst({
            where: { receivableInstallment: { some: { id: installmentId } } },
            select: { responsibleId: true, transactionDate: true },
          });
          const receivedAt =
            posting?.transactionDate ?? installmentData.paidDate;
          const sameDay =
            !!receivedAt && dayOf(receivedAt) === dayOf(new Date());
          const sameUser =
            !posting?.responsibleId || posting.responsibleId === userId;
          if (!sameDay || !sameUser) {
            throw new ForbiddenException(
              'Esta venda foi recebida em outro dia ou por outra pessoa: só com a permissão "Cancelar venda paga"',
            );
          }
        }
      }

      const previousStatus = installmentData.status;
      const previousPaidDate = installmentData.paidDate;
      const previousPaidAmount = installmentData.paidAmount;

      const statusAfterUndo = await this.prisma.$transaction(async (tx) => {
        const originalReceivable = await tx.receivable.findUnique({
          where: { id: installmentData.receivableId },
          select: {
            description: true,
            companyId: true,
            cancelReason: true,
            quotation: { select: { order: { select: { status: true } } } },
          },
        });

        // O que nasceu desta baixa sai junto: o título da diferença e o da
        // taxa da operadora são cancelados, e o que eles puseram na conta é
        // estornado. Antes só o título da diferença mudava de status
        await undoBaixaExtras(
          tx,
          {
            installmentId,
            companyId: originalReceivable?.companyId,
            installmentNumber: installmentData.installmentNumber,
            titleDescription: originalReceivable?.description,
          },
          { id: userId ?? null, name: userName || 'Usuário', isAdmin },
          reason,
        );

        const nextStatus = resolveStatusAfterUndo(originalReceivable);

        // Reverte o status da parcela e remove os dados de pagamento/provisionamento
        // MANTÉM paymentConditionId e bankAccountId para facilitar novo pagamento
        await tx.receivableInstallment.update({
          where: { id: installmentId },
          data: {
            status: nextStatus,
            paidAmount: null,
            paidDate: null,
            provisionDate: null,
            // O lançamento estornado fica; a parcela se solta dele
            transactionId: null,
            // paymentConditionId e bankAccountId são mantidos
          },
        });

        if (installmentData.status === 'PAID') {
          // Busca a transação usando o transactionId da parcela (direto via FK)
          // ou fallback via relação reversa com `some`
          let relatedTransaction = null;
          if (installmentData.transactionId) {
            relatedTransaction = await tx.transaction.findUnique({
              where: { id: installmentData.transactionId },
            });
          }
          if (!relatedTransaction) {
            relatedTransaction = await tx.transaction.findFirst({
              where: {
                receivableInstallment: {
                  some: {
                    id: installmentId,
                  },
                },
              },
            });
          }

          if (relatedTransaction) {
            // Nada com histórico é apagado (CX-2): entra o lançamento
            // inverso, ligado ao original, como movimentação do dia
            await reverseTransaction(
              tx,
              relatedTransaction.id,
              { id: userId ?? null, name: userName || 'Usuário', isAdmin },
              reason,
            );
          }
        }

        return nextStatus;
      });

      await this.updateReceivableStatus(installmentData.receivableId);

      // Registrar no histórico
      if (userId) {
        await this.historyService.createReceivableHistory({
          receivableId: installmentData.receivableId,
          action: 'UNDO_PAYMENT',
          description: this.historyService.getUndoPaymentDescription(
            installmentData.installmentNumber,
          ),
          changes: {
            before: {
              status: previousStatus,
              paidAmount: previousPaidAmount,
              paidDate: previousPaidDate,
            },
            after: {
              status: statusAfterUndo,
              paidAmount: null,
              paidDate: null,
            },
          },
          metadata: {
            installmentNumber: installmentData.installmentNumber,
            revertedAmount: previousPaidAmount,
          },
          createdBy: userId,
          createdByName: userName,
        });
      }

      // Buscar dados completos da parcela atualizada para retornar
      const updatedInstallment =
        await this.prisma.receivableInstallment.findUnique({
          where: { id: installmentId },
          include: {
            paymentCondition: true,
            bankAccount: { include: { bank: true } },
          },
        });

      return {
        message: 'Pagamento da parcela desfeito com sucesso.',
        installment: {
          id: updatedInstallment.id,
          installmentNumber: updatedInstallment.installmentNumber,
          status: updatedInstallment.status,
          amount: updatedInstallment.amount,
          paidAmount: updatedInstallment.paidAmount,
          dueDate: updatedInstallment.dueDate,
          paidDate: updatedInstallment.paidDate,
          bankAccount: updatedInstallment.bankAccount,
        },
      };
    } catch (error) {
      this.logger.error('Erro ao desfazer pagamento de parcela', error.stack);
      throw new BadRequestException(error.message);
    }
  }

  async updateInstallments(
    receivableId: string,
    dto: UpdateReceivableInstallmentsDto,
    userId?: string,
    userName?: string,
  ): Promise<any> {
    // A parcela do corpo é atualizada pelo id: precisa ser deste título
    await assertBelongsToCompany(
      this.prisma.receivableInstallment,
      dto.installments?.map((installment) => installment.id),
      { receivableId },
      'Parcela não encontrada.',
    );
    await this.assertRefsOfReceivable(receivableId, {
      bankAccountId: dto.installments?.map((i) => i.bankAccountId),
      paymentConditionId: dto.installments?.map((i) => i.paymentConditionId),
    });

    try {
      const { installments, totalAmount, changeNotes, changeReason } = dto;
      // let totalAmount = 0;

      // Capturar estado antes da alteração (incluindo o totalAmount do receivable)
      const receivableBefore = await this.prisma.receivable.findUnique({
        where: { id: receivableId },
        select: { totalAmount: true },
      });

      const installmentsBefore =
        await this.prisma.receivableInstallment.findMany({
          where: { receivableId },
          select: {
            id: true,
            installmentNumber: true,
            amount: true,
            dueDate: true,
            status: true,
          },
        });

      const updatedReceivable = await this.prisma.$transaction(
        async (prisma) => {
          // Buscar o receivable para obter o companyId
          const receivable = await prisma.receivable.findUnique({
            where: { id: receivableId },
            select: { companyId: true },
          });

          if (!receivable) {
            throw new NotFoundException('Receivable não encontrado.');
          }

          // Buscar conta bancária padrão para novas parcelas
          let defaultBankAccountId: string | null = null;
          const firstBankAccount = await prisma.bankAccount.findFirst({
            where: {
              companyId: receivable.companyId,
              isActive: true,
            },
            orderBy: {
              createdAt: 'asc',
            },
          });

          if (firstBankAccount) {
            defaultBankAccountId = firstBankAccount.id;
          }

          const updatedInstallments = [];
          for (const installmentDto of installments) {
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const { id, originalId, ...rest } = installmentDto;

            if (id) {
              const updateData: Record<string, any> = { ...rest };
              if (updateData.dueDate) {
                updateData.dueDate = new Date(updateData.dueDate);
                if (updateData.status === 'PENDING') {
                  updateData.status = 'PENDING';
                }
              }

              // Se a parcela existe, atualiza
              try {
                const updatedInstallment =
                  await prisma.receivableInstallment.update({
                    where: { id: installmentDto.id },
                    data: updateData,
                  });
                updatedInstallments.push(updatedInstallment);
              } catch (error) {
                this.logger.error('Erro ao atualizar parcela', error.stack);
              }
            } else {
              const newInstallment = await prisma.receivableInstallment.create({
                data: {
                  receivableId,
                  amount: installmentDto.amount,
                  dueDate: new Date(installmentDto.dueDate),
                  status: 'PENDING',
                  paymentConditionId: installmentDto.paymentConditionId,
                  installmentNumber: installments.indexOf(installmentDto) + 1,
                  bankAccountId:
                    installmentDto.bankAccountId ||
                    defaultBankAccountId ||
                    null,
                },
              });
              updatedInstallments.push(newInstallment);
            }
            // totalAmount += installmentDto.amount;
          }

          // Busca parcelas existentes no banco
          const existingInstallments =
            await prisma.receivableInstallment.findMany({
              where: { receivableId },
            });

          const installmentIdsToKeep = updatedInstallments.map(
            (inst) => inst.id,
          );

          // Filtra parcelas a serem deletadas
          const installmentsToDelete = existingInstallments
            .filter((inst) => !installmentIdsToKeep.includes(inst.id))
            .map((inst) => inst.id);

          // Deleta parcelas que não estão no array de entrada
          await prisma.receivableInstallment.deleteMany({
            where: {
              id: { in: installmentsToDelete },
              receivableId,
            },
          });

          // Rearranja os números das parcelas restantes
          const allInstallments = await prisma.receivableInstallment.findMany({
            where: { receivableId },
            orderBy: { installmentNumber: 'asc' }, // Ordena por data de vencimento para manter a sequência lógica
          });

          for (const [index, installment] of allInstallments.entries()) {
            await prisma.receivableInstallment.update({
              where: { id: installment.id },
              data: { installmentNumber: index + 1 },
            });
          }
          const updateData: Record<string, any> = {};
          if (totalAmount !== undefined) updateData.totalAmount = totalAmount;
          if (changeReason !== undefined)
            updateData.changeReason = changeReason;
          if (changeNotes !== undefined) updateData.changeNotes = changeNotes;

          // Atualiza a quantidade de parcelas
          updateData.installmentQty = allInstallments.length;

          if (Object.keys(updateData).length > 0) {
            await prisma.receivable.update({
              where: { id: receivableId },
              data: updateData,
            });
          }

          return receivable;
        },
      );

      await this.updateReceivableStatus(receivableId);

      // Capturar estado depois da alteração
      const installmentsAfter =
        await this.prisma.receivableInstallment.findMany({
          where: { receivableId },
          select: {
            id: true,
            installmentNumber: true,
            amount: true,
            dueDate: true,
            status: true,
          },
        });

      // Gerar notas automáticas para as alterações
      const notesToAdd: string[] = [];

      // Verificar alterações individuais nas parcelas
      installmentsAfter.forEach((after) => {
        const before = installmentsBefore.find((b) => b.id === after.id);
        if (before) {
          // Verificar mudança de valor
          if (before.amount !== after.amount) {
            notesToAdd.push(
              FinancialNotesUtil.generateInstallmentValueChangeNote(
                after.installmentNumber,
                before.amount,
                after.amount,
              ),
            );
          }
          // Verificar mudança de data de vencimento
          if (before.dueDate.getTime() !== after.dueDate.getTime()) {
            notesToAdd.push(
              FinancialNotesUtil.generateInstallmentDueDateChangeNote(
                after.installmentNumber,
                before.dueDate,
                after.dueDate,
              ),
            );
          }
        }
      });

      // Verificar alteração no valor total
      if (
        totalAmount !== undefined &&
        receivableBefore?.totalAmount !== totalAmount
      ) {
        notesToAdd.push(
          FinancialNotesUtil.generateTotalAmountChangeNote(
            receivableBefore.totalAmount,
            totalAmount,
          ),
        );
      }

      // Registrar no histórico
      if (userId) {
        // Contar parcelas adicionadas (que existem em after mas não em before)
        const addedCount = installmentsAfter.filter(
          (after) =>
            !installmentsBefore.some((before) => before.id === after.id),
        ).length;

        // Contar parcelas removidas (que existem em before mas não em after)
        const removedCount = installmentsBefore.filter(
          (before) =>
            !installmentsAfter.some((after) => after.id === before.id),
        ).length;
        const modifiedCount = installmentsAfter.filter((after) => {
          const before = installmentsBefore.find((b) => b.id === after.id);
          return (
            before &&
            (before.amount !== after.amount ||
              before.dueDate.getTime() !== after.dueDate.getTime())
          );
        }).length;

        // Adicionar nota sobre quantidade de parcelas alteradas
        // Só adiciona o resumo se houver parcelas adicionadas ou removidas
        // Modificações individuais já foram registradas acima
        if (addedCount > 0 || removedCount > 0) {
          const changeNote = FinancialNotesUtil.generateInstallmentChangesNote(
            addedCount,
            removedCount,
          );
          if (changeNote) {
            notesToAdd.push(changeNote);
          }
        }

        await this.historyService.createReceivableHistory({
          receivableId,
          action: 'UPDATE_INSTALLMENTS',
          description: this.historyService.getUpdateInstallmentsDescription(
            addedCount,
            modifiedCount,
            removedCount,
          ),
          changes: {
            before: installmentsBefore,
            after: installmentsAfter,
          },
          metadata: {
            totalInstallmentsBefore: installmentsBefore.length,
            totalInstallmentsAfter: installmentsAfter.length,
            addedCount,
            modifiedCount,
            removedCount,
            changeReason,
            changeNotes,
            totalAmountBefore: receivableBefore?.totalAmount,
            totalAmountAfter: totalAmount,
          },
          createdBy: userId,
          createdByName: userName,
        });
      }

      // Incluir motivo e observação do usuário nas notas
      if (changeReason) {
        notesToAdd.push(
          `Motivo: ${FinancialNotesUtil.formatChangeReason(changeReason)}`,
        );
      }
      if (changeNotes) {
        notesToAdd.push(`Observação: ${changeNotes}`);
      }

      // Atualizar o campo notes com as alterações registradas
      if (notesToAdd.length > 0) {
        const currentReceivable = await this.prisma.receivable.findUnique({
          where: { id: receivableId },
          select: { notes: true },
        });

        const updatedNotes = FinancialNotesUtil.appendNote(
          currentReceivable.notes,
          FinancialNotesUtil.generateMultipleChangesNote(notesToAdd),
        );

        await this.prisma.receivable.update({
          where: { id: receivableId },
          data: { notes: updatedNotes },
        });
      }

      return updatedReceivable;
    } catch (error) {
      this.logger.error('Erro ao compensar parcela', error.stack);
    }
  }

  async getBatchReceiptData(
    installmentIds: string[],
    userId: string | undefined,
    companyId: string,
  ): Promise<ReceiptDataResponseDto> {
    if (!installmentIds || installmentIds.length === 0) {
      throw new BadRequestException('Nenhuma parcela informada.');
    }

    // Só parcelas da empresa da sessão: as de outra empresa contam como não
    // encontradas (o recibo trazia o cliente e os valores dela)
    const installments = await this.prisma.receivableInstallment.findMany({
      where: { id: { in: installmentIds }, receivable: { companyId } },
      include: {
        paymentCondition: true,
        receivable: { include: { client: true } },
      },
      orderBy: { installmentNumber: 'asc' },
    });

    if (installments.length === 0) {
      throw new NotFoundException('Parcelas não encontradas.');
    }

    if (installments.length !== installmentIds.length) {
      throw new NotFoundException(
        'Uma ou mais parcelas não foram encontradas.',
      );
    }

    const normalizeDocument = (value?: string | null) =>
      (value || '').replace(/\D/g, '');

    const clientKeys = installments.map((i) => {
      const client = i.receivable.client;
      return normalizeDocument(client?.cnpj) || normalizeDocument(client?.cpf);
    });

    if (clientKeys.some((clientKey) => !clientKey)) {
      throw new BadRequestException(
        'Todas as parcelas devem possuir CPF/CNPJ do cliente.',
      );
    }

    const uniqueClientKeys = [...new Set(clientKeys)];

    if (uniqueClientKeys.length > 1) {
      throw new BadRequestException(
        'Todas as parcelas devem ser do mesmo CPF/CNPJ.',
      );
    }

    const company = await this.prisma.company.findUnique({
      where: { id: installments[0].receivable.companyId },
      select: {
        name: true,
        cnpj: true,
        email: true,
        phone: true,
        siteUrl: true,
        logoUrl: true,
        headerImageUrl: true,
        instagram: true,
        facebook: true,
        linkedin: true,
        address: {
          where: { type: 'Principal' },
          select: {
            street: true,
            number: true,
            complement: true,
            neighborhood: true,
            city: true,
            state: true,
            zipcode: true,
          },
        },
      },
    });

    if (!company) {
      throw new NotFoundException('Empresa não encontrada.');
    }

    // Buscar funcionário (colaborador logado) para assinatura no recibo
    const employee = userId
      ? await this.prisma.employee.findFirst({
          where: {
            userId,
            companyId: installments[0].receivable.companyId,
          },
          select: {
            name: true,
            signatureUrl: true,
            user: { select: { name: true } },
          },
        })
      : null;

    const totalValue = installments.reduce(
      (sum, inst) => sum + (inst.amount || 0) + (inst.additionalFee || 0),
      0,
    );

    const { day, month, year } = calendarDayParts(new Date());

    const clientName = installments[0].receivable.client?.name || 'Cliente';
    const principalAddress = company.address?.[0];

    const items = installments.map((inst) => ({
      reference: String(inst.installmentNumber || 1).padStart(2, '0'),
      description: inst.receivable.description || 'Descrição do serviço',
      date: calendarDateBR(inst.paidDate || inst.dueDate),
      paymentMethod: inst.paymentCondition?.name || 'N/D',
      value: installmentValueOf(inst),
    }));

    return {
      company: {
        name: company.name,
        cnpj: company.cnpj || '',
        email: company.email || '',
        siteUrl: company.siteUrl || undefined,
        address: principalAddress
          ? {
              street: principalAddress.street || '',
              number: principalAddress.number || '',
              complement: principalAddress.complement || undefined,
              neighborhood: principalAddress.neighborhood || '',
              city: principalAddress.city || '',
              state: principalAddress.state || '',
              zipCode: principalAddress.zipcode || '',
            }
          : {
              street: '',
              number: '',
              neighborhood: '',
              city: '',
              state: '',
              zipCode: '',
            },
        logo: company.logoUrl || undefined,
        headerImageUrl: company.headerImageUrl || undefined,
        socialNetworks: {
          instagram: company.instagram || undefined,
          facebook: company.facebook || undefined,
          linkedin: company.linkedin || undefined,
        },
      },
      clientName,
      totalValue,
      day,
      month,
      year,
      items,
      employeeName: employee?.user?.name || employee?.name || undefined,
      employeeSignatureUrl: employee?.signatureUrl || undefined,
    };
  }

  async updateReceivableStatus(receivableId: string): Promise<void> {
    // Busca as parcelas vinculadas à movimentação
    const installments = await this.prisma.receivableInstallment.findMany({
      where: { receivableId },
      select: {
        status: true,
        dueDate: true,
      },
    });

    if (!installments || installments.length === 0) {
      this.logger.warn(
        `Nenhuma parcela encontrada para a movimentação ${receivableId}`,
      );
      return;
    }

    // PENDING cobre o vencido: OVERDUE e calculado nas consultas.
    const newStatus = resolveTitleStatus(
      installments.map((inst) => inst.status),
    );

    if (!newStatus) {
      this.logger.error(
        `Não foi possível determinar o status para a movimentação ${receivableId}`,
      );
      return;
    }

    // Atualiza o status da movimentação
    await this.prisma.receivable.update({
      where: { id: receivableId },
      data: { status: newStatus },
    });
  }

  async getReceiptData(
    installmentId: string,
    paidDate?: string,
    paidAmount?: string,
    userId?: string,
    /** O valor pago informado já traz o acréscimo (a baixa de hoje) */
    feeIncluded = false,
  ): Promise<ReceiptDataResponseDto> {
    // Buscar a parcela com todas as informações necessárias
    const installment = await this.prisma.receivableInstallment.findUnique({
      where: { id: installmentId },
      include: {
        paymentCondition: true,
        receivable: {
          include: {
            client: true,
          },
        },
      },
    });

    if (!installment) {
      throw new NotFoundException('Parcela não encontrada.');
    }

    // Buscar dados da empresa
    const company = await this.prisma.company.findUnique({
      where: { id: installment.receivable.companyId },
      select: {
        name: true,
        cnpj: true,
        email: true,
        phone: true,
        siteUrl: true,
        logoUrl: true,
        headerImageUrl: true,
        instagram: true,
        facebook: true,
        linkedin: true,
        address: {
          where: {
            type: 'Principal',
          },
          select: {
            street: true,
            number: true,
            complement: true,
            neighborhood: true,
            city: true,
            state: true,
            zipcode: true,
          },
        },
      },
    });

    if (!company) {
      throw new NotFoundException('Empresa não encontrada.');
    }

    // Buscar funcionário (colaborador logado) para assinatura no recibo
    const employee = userId
      ? await this.prisma.employee.findFirst({
          where: {
            userId,
            companyId: installment.receivable.companyId,
          },
          select: {
            name: true,
            signatureUrl: true,
            user: { select: { name: true } },
          },
        })
      : null;

    // O valor do recibo: o pago informado pela tela, ou o gravado na parcela
    // paga; sem pagamento, o valor da parcela. O acréscimo faz parte do
    // valor (31/12/2026) e não é somado duas vezes (`receiptValueOf`)
    const typed =
      paidAmount && !isNaN(Number(paidAmount)) ? Number(paidAmount) : null;
    const stored =
      installment.status === 'PAID' ? installment.paidAmount : null;
    const totalValue = receiptValueOf(
      installment,
      typed ?? stored,
      typed !== null && feeIncluded,
    );

    // Formatar data do recibo (usar data de pagamento se existir, senão data de vencimento)
    let receiptDate = installment.paidDate || installment.dueDate || new Date();

    if (paidDate) {
      receiptDate = new Date(paidDate);
    }

    // O dia do recibo é o de Brasília (calendar-day.ts): a baixa feita
    // depois das 21h saía com a data do dia seguinte
    const { day, month, year } = calendarDayParts(receiptDate);

    // Nome do cliente
    const clientName = installment.receivable.client?.name || 'Cliente';

    // Obter endereço principal da empresa
    const principalAddress = company.address?.[0];

    // Retornar dados do recibo (mesmo formato do PDF de orçamento)
    return {
      company: {
        name: company.name,
        cnpj: company.cnpj || '',
        email: company.email || '',
        siteUrl: company.siteUrl || undefined,
        address: principalAddress
          ? {
              street: principalAddress.street || '',
              number: principalAddress.number || '',
              complement: principalAddress.complement || undefined,
              neighborhood: principalAddress.neighborhood || '',
              city: principalAddress.city || '',
              state: principalAddress.state || '',
              zipCode: principalAddress.zipcode || '',
            }
          : {
              street: '',
              number: '',
              neighborhood: '',
              city: '',
              state: '',
              zipCode: '',
            },
        logo: company.logoUrl || undefined,
        headerImageUrl: company.headerImageUrl || undefined,
        socialNetworks: {
          instagram: company.instagram || undefined,
          facebook: company.facebook || undefined,
          linkedin: company.linkedin || undefined,
        },
      },
      clientName,
      totalValue,
      day,
      month,
      year,
      items: [
        {
          reference: String(installment.installmentNumber || 1).padStart(
            2,
            '0',
          ),
          description:
            installment.receivable.description || 'Descrição do serviço',
          date: calendarDateBR(installment.dueDate),
          paymentMethod: installment.paymentCondition?.name || 'N/D',
          value: totalValue,
        },
      ],
      employeeName: employee?.user?.name || employee?.name || undefined,
      employeeSignatureUrl: employee?.signatureUrl || undefined,
    };
  }
}
