import {
  Optional,
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { SalaryExpenseService } from '../salary-sheets/salary-expense.service';
import {
  CreatePayableDto,
  UpdatePayableInstallmentsDto,
} from './dto/create-payable.dto';
import {
  CancelPayableDto,
  PayInstallmentDto,
  UpdatePayableDto,
  UndoCancelPayableDto,
} from './dto/update-payable.dto';
import {
  installmentListWhere,
  titleCompanyWhere,
  accountCompaniesWhere,
  pageInstallmentDays,
  payableSearchWhere,
} from '../utils/installment-list-filter';
import { PrismaService } from 'nestjs-prisma';
import { ProductionStorageService } from '../../production/storage/production-storage.service';
import {
  deleteEntryFilesInTx,
  discardEntryFiles,
} from '../files/entry-files-cleanup';
import { PaymentStatus, Prisma, TransactionType } from '@prisma/client';
import { PayableFilterDto } from './dto/payable-filter.dto';
import { add, endOfDay } from 'date-fns';
import { CompensateDto } from '../receivable/dto/create-receivable.dto';
import { FinancialHistoryService } from '../history/history.service';
import { FinancialNotesUtil } from '../utils/financial-notes.util';
import { installmentValueOf } from '../utils/installment-value';
import { wholeCents, wholeCentsOrSame } from '../utils/whole-cents';
import { BaseTransactionService } from '../utils/base-transaction.service';
import { InstallmentStatusCheck } from '../utils/financial.types';
import {
  differenceDescriptionOf,
  undoBaixaExtras,
} from '../utils/baixa-extras';
import { beforeCalendarDayWhere, todayKey } from '../utils/calendar-day';
import { isCanceledInstallment } from '../utils/canceled-installment';
import {
  assertFinancialRefsOfCompany,
  FinancialRefs,
} from '../utils/financial-refs';
import { assertBelongsToCompany } from 'src/shared/tenant/company-scope';
import {
  manualBaixaTarget,
  reverseTransaction,
} from '../cash-control/cash-ledger';
import {
  resolveStatusAfterUndo,
  resolveTitleStatus,
  parcelasComPagamento,
  INSTALLMENT_NOT_OPEN,
  INSTALLMENT_NOT_PROVISIONED,
} from '../utils/title-status.util';

@Injectable()
export class PayableService {
  private readonly logger = new Logger(PayableService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly historyService: FinancialHistoryService,
    private readonly baseService: BaseTransactionService,
    // O armazenamento dos arquivos do lançamento (ARQ-1)
    @Optional() private readonly fileStorage?: ProductionStorageService,
  ) {}

  // A regra do vale da folha mora no serviço da folha; ele só precisa do
  // banco, então é montado aqui, sem ligar os dois módulos
  private get advances(): SalaryExpenseService {
    return new SalaryExpenseService(this.prisma as any);
  }

  private getActualStatus(installment: InstallmentStatusCheck): string {
    return this.baseService.getActualStatus(installment);
  }

  private applyDynamicStatus<T extends InstallmentStatusCheck>(
    installment: T,
  ): T & { status: string } {
    return this.baseService.applyDynamicStatus(installment);
  }

  async create(dto: CreatePayableDto, userId?: string, userName?: string) {
    const { installments, bankAccountId, ...payableData } = dto;
    if (installments.length === 0) {
      throw new Error('At least one installment is required.');
    }
    await assertFinancialRefsOfCompany(this.prisma, dto.companyId, {
      supplierId: dto.supplierId,
      employeeId: dto.employeeId,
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
      const payable = await this.prisma.$transaction(async (tx) => {
        const totalAmount = installments
          .reduce((sum, installment) => {
            const additionalFee = installment.additionalFee ?? 0;
            return sum + installment.amount + additionalFee;
          }, 0)
          .toFixed(2);

        // Converter strings vazias em null para campos de relacionamento
        const sanitizedPayableData = {
          ...payableData,
          supplierId:
            payableData.supplierId === '' ? null : payableData.supplierId,
          employeeId:
            payableData.employeeId === '' ? null : payableData.employeeId,
        };

        const payable = await tx.payable.create({
          data: {
            ...sanitizedPayableData,
            referenceDate: new Date(payableData.referenceDate),
            totalAmount: parseFloat(totalAmount),
            installmentQty: installments.length,
          },
        });

        // Buscar conta bancária padrão se não informada
        let defaultBankAccountId = bankAccountId;
        if (!defaultBankAccountId) {
          const firstBankAccount = await tx.bankAccount.findFirst({
            where: {
              companyId: payableData.companyId,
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
          payableId: payable.id,
          bankAccountId:
            installment.bankAccountId || defaultBankAccountId || null,
        }));

        await tx.payableInstallment.createMany({
          data: installmentsData,
        });

        // Buscar as parcelas criadas para obter seus IDs
        const createdInstallments = await tx.payableInstallment.findMany({
          where: { payableId: payable.id },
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
                  type: 'OUTCOME',
                  amount: amount,
                  description: `Pagamento da parcela ${createdInstallment.installmentNumber} - ${payableData.description || 'Sem descrição'}`,
                  transactionDate: paidDate,
                  payableInstallment: {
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
                  data: { totalOutcomes: { increment: amount } },
                });
            }
          }
        }

        // Buscar dados do fornecedor e funcionário para o histórico
        const supplier = payableData.supplierId
          ? await tx.supplier.findUnique({
              where: { id: payableData.supplierId },
              select: { name: true },
            })
          : null;

        const employee = payableData.employeeId
          ? await tx.employee.findUnique({
              where: { id: payableData.employeeId },
              select: { name: true },
            })
          : null;

        // Registrar no histórico dentro da transação
        if (userId) {
          await tx.payableHistory.create({
            data: {
              payableId: payable.id,
              action: 'CREATE',
              description: this.historyService.getCreateDescription(),
              metadata: {
                totalAmount: payable.totalAmount,
                installmentQty: installments.length,
                supplierName: supplier?.name || null,
                employeeName: employee?.name || null,
                expenseSource: payableData.expenseSource,
              } as any,
              createdBy: userId,
              createdByName: userName,
            },
          });
        }

        // Atualizar status do payable dentro da transação
        const allInstallments = await tx.payableInstallment.findMany({
          where: { payableId: payable.id },
          select: { status: true },
        });

        const newStatus =
          resolveTitleStatus(allInstallments.map((inst) => inst.status)) ??
          PaymentStatus.PENDING;

        await tx.payable.update({
          where: { id: payable.id },
          data: { status: newStatus },
        });

        return { ...payable, status: newStatus };
      });

      return payable;
    } catch (error) {
      this.logger.error('Erro ao criar conta a pagar', error.stack);
      throw new Error('Error creating payable' + error.message);
    }
  }

  async findAll(paginationDto: PayableFilterDto) {
    try {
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
      } = paginationDto;

      // Período, conta e ordem, como no Fluxo financeiro (28/10/2026)
      const listFilter = installmentListWhere(paginationDto);
      const field = listFilter.field;

      const filters: Prisma.PayableInstallmentWhereInput = {
        payable: {
          companyId: paginationDto.companyId,
        } as Prisma.PayableWhereInput,
      };
      Object.assign(filters, listFilter.where);
      // Só os títulos da empresa (CNPJ) escolhida no filtro (LL-1)
      const ofCompany = titleCompanyWhere(
        paginationDto.subCompanyId,
        paginationDto.companyId,
      );
      if (ofCompany) {
        Object.assign(filters.payable as Prisma.PayableWhereInput, {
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

      if (status) {
        if (status === 'OVERDUE') {
          // Atrasado é o que venceu antes de hoje, no dia de calendário: a
          // conta que vence hoje não vira atrasada às 21h (calendar-day.ts)
          filters.status = 'PENDING';
          filters.dueDate = {
            ...((filters.dueDate as Prisma.DateTimeFilter<'PayableInstallment'>) ||
              {}),
            ...beforeCalendarDayWhere('dueDate', todayKey()).dueDate,
          };
        } else if (status === 'CANCELED') {
          // Junto com a que ficou em aberto num título cancelado
          // (canceled-installment.ts)
          filters.AND = [
            ...((filters.AND as Prisma.PayableInstallmentWhereInput[]) ?? []),
            {
              OR: [
                { status: 'CANCELED' },
                {
                  status: { in: ['PENDING', 'OVERDUE'] },
                  payable: { status: 'CANCELED' },
                },
              ],
            },
          ];
        } else {
          filters.status = status as any;
        }
        // Em aberto ou atrasada, só a de título que não foi cancelado
        if (status === 'OVERDUE' || status === 'PENDING') {
          Object.assign(filters.payable as Prisma.PayableWhereInput, {
            status: { not: 'CANCELED' },
          });
        }
      }

      // Filtro de pesquisa para cliente, categoria ou subcategoria
      // A busca, nos mesmos campos dos totais e do Fluxo financeiro
      if (search) {
        (filters.payable as Prisma.PayableWhereInput).OR =
          payableSearchWhere(search);
      }

      // 1. As datas das parcelas da empresa que passam no filtro, agrupadas
      // por dia como no Fluxo. O total é o de dias: antes contava as
      // parcelas de todas as empresas, e a última página saía errada
      const { total, days } = pageInstallmentDays(
        await this.prisma.payableInstallment.findMany({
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
      const installments = await this.prisma.payableInstallment.findMany({
        where: { id: { in: days.flatMap((day) => day.ids) } },
        orderBy: { dueDate: listFilter.sort },
        select: {
          id: true,
          status: true,
          amount: true,
          additionalFee: true,
          paidDate: true,
          dueDate: true,
          payable: {
            select: {
              id: true,
              totalAmount: true,
              description: true,
              notes: true,
              status: true,
              referenceDate: true,
              supplier: { select: { id: true, name: true } },
              employee: {
                select: {
                  id: true,
                  name: true,
                },
              },
              subCategory: { select: { id: true, description: true } },
              nature: { select: { id: true, description: true } },
              expenseSource: true,
              financialType: true,
              installments: {
                select: {
                  id: true,
                  installmentNumber: true,
                  status: true,
                  paymentCondition: {
                    select: { id: true, name: true },
                  },
                  amount: true,
                  paidAmount: true,
                  additionalFee: true,
                  dueDate: true,
                  paidDate: true,
                },
                orderBy: { dueDate: 'desc' },
              },
            },
          },
        },
      });

      const groupedByDate = days.map((day) => {
        const ofDay = new Set(day.ids);
        const dayInstallments = installments.filter((inst) =>
          ofDay.has(inst.id),
        );
        const expectedRevenue = dayInstallments
          // Nem o título cancelado nem a parcela cancelada de um título ativo
          .filter(
            (inst) =>
              inst.payable?.status !== 'CANCELED' && inst.status !== 'CANCELED',
          )
          .reduce(
            (sum, inst) => sum + (inst.amount || 0) + (inst.additionalFee || 0),
            0,
          );
        const payableList = dayInstallments.map((inst) => {
          return {
            type: 'payable',
            id: inst.payable?.id || null,
            totalValue: inst.payable?.totalAmount || 0,
            totalPaid: (inst.payable?.installments || []).reduce(
              (sum, item) => {
                return sum + (item.paidAmount ?? 0);
              },
              0,
            ),
            description: inst.payable?.description || '',
            supplier: inst.payable?.supplier
              ? {
                  id: inst.payable.supplier.id,
                  name: inst.payable.supplier.name,
                }
              : null,
            employee: inst.payable?.employee
              ? {
                  id: inst.payable.employee.id,
                  name: inst.payable.employee.name,
                }
              : null,
            subCategory: inst.payable?.subCategory
              ? {
                  id: inst.payable.subCategory.id,
                  name: inst.payable.subCategory.description,
                }
              : null,
            nature: inst.payable?.nature
              ? {
                  id: inst.payable.nature.id,
                  name: inst.payable.nature.description,
                }
              : null,
            expenseSource: inst.payable?.expenseSource || null,
            financialType: inst.payable?.financialType || null,
            installmentsQuantity: inst.payable?.installments?.length || 0,
            period: inst.payable?.referenceDate || null,
            notes: inst.payable?.notes || '',
            status: inst.payable?.status || 'UNKNOWN',
            // Na listagem, retornamos apenas a parcela atual (correspondente à data da linha)
            currentInstallment: (() => {
              const currentInst = inst.payable?.installments?.find(
                (i) => i.id === inst.id,
              );
              return currentInst
                ? {
                    id: currentInst.id,
                    installmentNumber: currentInst.installmentNumber || 1,
                    status: isCanceledInstallment(
                      currentInst.status,
                      inst.payable?.status,
                    )
                      ? 'CANCELED'
                      : this.getActualStatus(currentInst),
                    value: currentInst.amount || 0,
                    additionalFee: currentInst.additionalFee || 0,
                    dueDate: currentInst.dueDate || null,
                    paidValue: currentInst.paidAmount || 0,
                    paymentDate: currentInst.paidDate || null,
                  }
                : null;
            })(),
          };
        });

        return {
          date: day.date,
          expectedRevenue,
          transactions: payableList,
        };
      });
      return {
        total,
        lastPage,
        data: groupedByDate,
      };
    } catch (error) {
      this.logger.error('Erro ao listar contas a pagar', error.stack);
    }
  }

  async findOne(id: string) {
    const payable = await this.prisma.payable.findUnique({
      where: { id },
      include: {
        supplier: true,
        employee: true,
        nature: true,
        subCategory: true,
        installments: {
          include: {
            paymentCondition: true,
            bankAccount: { include: { bank: true } },
          },
          orderBy: { installmentNumber: 'asc' },
        },
      },
    });
    if (!payable) throw new NotFoundException('Conta a pagar não encontrada.');

    // Aplicar status dinâmico nas parcelas
    return {
      ...payable,
      installments: payable.installments.map((installment) =>
        this.applyDynamicStatus(installment),
      ),
    };
  }

  /**
   * Os cadastros citados no corpo precisam ser da empresa do título. A
   * empresa vem do próprio título (a rota já conferiu que é da sessão).
   */
  private async assertRefsOfPayable(payableId: string, refs: FinancialRefs) {
    const payable = await this.prisma.payable.findUnique({
      where: { id: payableId },
      select: { companyId: true },
    });
    // Sem o título, o fluxo de cada rota responde o 404
    if (!payable) return;
    await assertFinancialRefsOfCompany(this.prisma, payable.companyId, refs);
  }

  async updateTitle(
    id: string,
    dto: UpdatePayableDto,
    userId?: string,
    userName?: string,
  ) {
    // A empresa (CNPJ) nova precisa ser da conta do título (LL-1)
    if (dto.subCompanyId) {
      const owner = await this.prisma.payable.findUnique({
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
    await this.assertRefsOfPayable(id, {
      supplierId: dto.supplierId,
      employeeId: dto.employeeId,
      natureId: dto.natureId,
      subCategoryId: dto.subCategoryId,
    });

    try {
      // Capturar estado anterior
      const before = await this.prisma.payable.findUnique({
        where: { id },
        select: {
          description: true,
          totalAmount: true,
          referenceDate: true,
          supplierId: true,
          employeeId: true,
          natureId: true,
          subCategoryId: true,
          notes: true,
        },
      });

      // Converter strings vazias em null para campos de relacionamento
      const sanitizedDto = {
        ...dto,
        supplierId: dto.supplierId === '' ? null : dto.supplierId,
        employeeId: dto.employeeId === '' ? null : dto.employeeId,
      };

      // Gerar notas automáticas para as alterações
      const notesToAdd: string[] = [];

      // Verificar alteração no valor total
      if (
        sanitizedDto.totalAmount !== undefined &&
        before.totalAmount !== sanitizedDto.totalAmount
      ) {
        notesToAdd.push(
          FinancialNotesUtil.generateTotalAmountChangeNote(
            before.totalAmount,
            sanitizedDto.totalAmount,
          ),
        );
      }

      // Adicionar as notas ao DTO se houver alterações
      let dataToUpdate = { ...sanitizedDto };
      if (notesToAdd.length > 0) {
        const updatedNotes = FinancialNotesUtil.appendNote(
          before.notes,
          FinancialNotesUtil.generateMultipleChangesNote(notesToAdd),
        );
        dataToUpdate = { ...dataToUpdate, notes: updatedNotes };
      }

      const updatedPayable = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.payable.update({
          where: { id },
          data: dataToUpdate,
        });

        // Registrar no histórico
        if (userId) {
          const changedFields = Object.keys(sanitizedDto).filter(
            (key) => sanitizedDto[key] !== before[key],
          );

          if (changedFields.length > 0) {
            await tx.payableHistory.create({
              data: {
                payableId: id,
                action: 'UPDATE_TITLE',
                description: this.historyService.getUpdateTitleDescription({
                  after: sanitizedDto,
                }),
                changes: {
                  before,
                  after: sanitizedDto,
                },
                createdBy: userId,
                createdByName: userName,
              },
            });
          }
        }

        return updated;
      });

      return updatedPayable;
    } catch (error) {
      this.logger.error(
        'Erro ao atualizar título da conta a pagar',
        error.stack,
      );
      throw new Error('Failed to update payable title.');
    }
  }

  async cancel(
    id: string,
    dto: CancelPayableDto,
    userId?: string,
    userName?: string,
  ) {
    const payable = await this.findOne(id);

    // Verifica se o título já está cancelado
    if (payable.status === 'CANCELED') {
      throw new Error('A conta a pagar já foi cancelada.');
    }

    // Despesa paga nao se cancela: o dinheiro saiu e esta no caixa.
    const pagas = parcelasComPagamento(payable.installments);
    if (pagas.length > 0) {
      const total = pagas.reduce(
        (soma, parcela) => soma + (parcela.paidAmount ?? 0),
        0,
      );
      throw new BadRequestException(
        `Não é possível cancelar: esta conta tem ${pagas.length} parcela(s) com pagamento registrado (R$ ${(total / 100).toFixed(2)}). Desfaça o pagamento antes de cancelar.`,
      );
    }

    // Cancela as parcelas em aberto. O `findOne` devolve a vencida como
    // OVERDUE: olhando só PENDING, ela seguia em aberto no banco com o
    // título já cancelado, e continuava nos totais do fluxo
    const updates = payable.installments
      .filter(
        (installment) =>
          installment.status === 'PENDING' || installment.status === 'OVERDUE',
      )
      .map((installment) =>
        this.prisma.payableInstallment.update({
          where: { id: installment.id },
          data: { status: 'CANCELED' },
        }),
      );

    // Realiza a transação
    await this.prisma.$transaction([
      ...updates,
      this.prisma.payable.update({
        where: { id },
        data: {
          status: 'CANCELED',
          ...dto,
        },
      }),
    ]);

    // Registrar no histórico
    if (userId) {
      await this.historyService.createPayableHistory({
        payableId: id,
        action: 'CANCEL',
        description: this.historyService.getCancelDescription(dto.cancelReason),
        metadata: {
          cancelReason: dto.cancelReason,
          cancelNotes: dto.cancelNotes,
        },
        createdBy: userId,
        createdByName: userName,
      });
    }

    // Cancela títulos relacionados se for um título principal da venda
    if (payable.quotationId && payable.financialType === 'MAIN') {
      await this.baseService.cancelRelatedFinancials(payable.quotationId);
    }

    return { message: 'Conta a pagar cancelada com sucesso.' };
  }

  async undoCancel(
    id: string,
    dto: UndoCancelPayableDto,
    userId?: string,
    userName?: string,
  ) {
    const payable = await this.findOne(id);

    // Verifica se o título está cancelado
    if (payable.status !== 'CANCELED') {
      throw new BadRequestException('A conta a pagar não está cancelada.');
    }

    // Atualiza o status de todas as parcelas com status "CANCELED" para "PENDING"
    const updates = payable.installments
      .filter((installment) => installment.status === 'CANCELED')
      .map((installment) =>
        this.prisma.payableInstallment.update({
          where: { id: installment.id },
          data: { status: 'PENDING' },
        }),
      );

    // Realiza a transação
    await this.prisma.$transaction([
      ...updates,
      this.prisma.payable.update({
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
      await this.historyService.createPayableHistory({
        payableId: id,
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
    if (payable.quotationId && payable.financialType === 'MAIN') {
      await this.baseService.reactivateRelatedFinancials(payable.quotationId);
    }

    return { message: 'Cancelamento da conta a pagar desfeito com sucesso.' };
  }

  async remove(id: string) {
    // Os arquivos do lançamento saem com ele (ARQ-1)
    let fileKeys: string[] = [];
    const removed = await this.prisma.$transaction(async (tx) => {
      await tx.payableInstallment.deleteMany({
        where: { payableId: id },
      });
      await tx.payableHistory.deleteMany({
        where: { payableId: id },
      });
      fileKeys = await deleteEntryFilesInTx(tx, 'PAYABLE', id);
      return await tx.payable.delete({ where: { id } });
    });
    await discardEntryFiles(this.prisma, this.fileStorage, fileKeys);
    return removed;
  }

  async count(companyId?: string) {
    return this.prisma.payable.count({
      where: companyId ? { companyId } : undefined,
    });
  }

  async getHistory(id: string) {
    return this.historyService.getPayableHistory(id);
  }

  async payInstallment(
    installmentId: string,
    payInstallmentDto: PayInstallmentDto,
    userId?: string,
    userName?: string,
  ) {
    const {
      paymentConditionId,
      bankAccountId,
      paidDate,
      differenceNatureId,
      differenceCategoryId,
    } = payInstallmentDto;
    // O pago é centavo inteiro (01/01/2027): a parcela gravada com fração
    // baixa pelo valor que a tela mostra, e a sobra de menos de um centavo
    // não é diferença a lançar
    let amount = wholeCents(payInstallmentDto.amount);
    let difference = wholeCentsOrSame(payInstallmentDto.difference);

    // Buscar parcela e título associado para validar natureza e categoria
    const installmentData = await this.prisma.payableInstallment.findFirst({
      where: {
        id: installmentId,
      },
      include: {
        payable: {
          select: {
            natureId: true,
            subCategoryId: true,
            companyId: true,
            // Para o vale da folha pago por outro valor
            financialType: true,
            expenseSource: true,
            employeeId: true,
            description: true,
          },
        },
      },
    });

    if (!installmentData) {
      throw new NotFoundException('Parcela não encontrada.');
    }

    // A conta bancária decide em que caixa o pagamento cai
    await assertFinancialRefsOfCompany(
      this.prisma,
      installmentData.payable.companyId,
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
        'Informe o valor pago para dar baixa na parcela.',
      );
    }

    // Validar se o título possui natureza e categoria configuradas
    if (
      !installmentData.payable.natureId ||
      !installmentData.payable.subCategoryId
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

    // O vale da folha pago por outro valor (Maicol, 15/12/2026): não há
    // diferença a lançar, o valor pago passa a ser o valor do vale na folha.
    // Conferido aqui, antes de qualquer escrita; gravado depois da baixa.
    let advanceResize: Awaited<
      ReturnType<SalaryExpenseService['checkAdvanceResize']>
    > | null = null;
    if (
      installmentData.payable.financialType === 'ADVANCE' &&
      installmentData.payable.expenseSource === 'EMPLOYEE'
    ) {
      amount = amount + (Number(difference) || 0);
      difference = 0;
      if (amount !== installmentData.amount) {
        advanceResize = await this.advances.checkAdvanceResize(
          installmentData.payable,
          installmentData.amount,
          amount,
        );
      }
    }

    // Validação dos campos de diferença
    if (difference && difference !== 0) {
      await this.baseService.validatePaymentDifference(
        difference,
        differenceNatureId,
        differenceCategoryId,
        'payable',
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

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        // O caixa antes de tudo (Lista Lite 24/11, itens 5 e 6): sem caixa
        // aberto, a baixa é recusada aqui e a parcela não fica paga. Antes, a
        // parcela virava paga e só a compensação, depois, recusava: a tela
        // mostrava o erro, a parcela ficava paga e o histórico não gravava
        if (bankAccountData.paymentType !== 'PROVISION') {
          await manualBaixaTarget(tx, bankAccountId, new Date(paidDate));
        }
        const data: Prisma.PayableInstallmentUncheckedUpdateInput = {
          status:
            bankAccountData.paymentType === 'PROVISION'
              ? 'PROVISIONED'
              : 'PAID',
          paidAmount: amount,
          paymentConditionId,
          bankAccountId,
        };
        if (bankAccountData.paymentType === 'PROVISION') {
          data['provisionDate'] = new Date(paidDate);
        } else {
          data['paidDate'] = new Date(paidDate);
        }

        // Só quem pega a parcela como a leu a baixa: dois pedidos ao mesmo
        // tempo (duas pessoas, duas abas) não lançam em dobro na conta
        const claimed = await tx.payableInstallment.updateMany({
          where: { id: installmentId, status: installmentData.status },
          data: data as Prisma.PayableInstallmentUncheckedUpdateManyInput,
        });
        if (!claimed.count) {
          throw new BadRequestException(INSTALLMENT_NOT_OPEN);
        }
        const installment = await tx.payableInstallment.findUniqueOrThrow({
          where: { id: installmentId },
        });

        // Criar lançamento para diferença se necessário
        if (difference && difference !== 0) {
          const originalPayable = await tx.payable.findUnique({
            where: { id: installmentData.payableId },
            select: {
              companyId: true,
              clientId: true,
              supplierId: true,
              referenceDate: true,
              description: true,
            },
          });

          // Para payables: difference > 0 = despesa adicional, difference < 0 = receita adicional (economia)
          const transactionType = difference < 0 ? 'receivable' : 'payable';
          const differenceDescription = differenceDescriptionOf(
            installmentData.installmentNumber,
            originalPayable.description,
          );

          if (transactionType === 'payable') {
            // Criar conta a pagar para diferença positiva (paguei mais = despesa adicional)
            const newPayable = await tx.payable.create({
              data: {
                referenceDate: originalPayable.referenceDate, // Herdar data de referência da transação original
                description: differenceDescription,
                // A parcela que criou este título: sai junto no desfazer
                fromInstallmentId: installmentId,
                companyId: originalPayable.companyId,
                clientId: originalPayable.clientId, // Herdar clientId da transação original
                supplierId: originalPayable.supplierId, // Herdar supplierId da transação original
                natureId: differenceNatureId,
                subCategoryId: differenceCategoryId,
                totalAmount: Math.abs(difference),
                installmentQty: 1,
              },
            });

            // CORREÇÃO: Diferença segue o mesmo padrão da transação original
            const differenceStatus =
              bankAccountData.paymentType === 'PROVISION'
                ? 'PROVISIONED'
                : 'PAID';
            const dateField =
              bankAccountData.paymentType === 'PROVISION'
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
                paymentConditionId: paymentConditionId,
                bankAccountId,
                payableId: newPayable.id,
              },
            });

            // NOVO: Só impacta o caixa se não for PROVISION
            if (bankAccountData.paymentType !== 'PROVISION') {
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
            // Criar conta a receber para diferença negativa (paguei menos = receita adicional)
            const newReceivable = await tx.receivable.create({
              data: {
                referenceDate: originalPayable.referenceDate, // Herdar data de referência da transação original
                description: differenceDescription,
                // A parcela que criou este título: sai junto no desfazer
                fromInstallmentId: installmentId,
                companyId: originalPayable.companyId,
                clientId: originalPayable.clientId, // Herdar clientId da transação original
                supplierId: originalPayable.supplierId, // Herdar supplierId da transação original
                natureId: differenceNatureId,
                subCategoryId: differenceCategoryId,
                totalAmount: Math.abs(difference),
                installmentQty: 1,
              },
            });

            // CORREÇÃO: Diferença segue o mesmo padrão da transação original
            const differenceStatus =
              bankAccountData.paymentType === 'PROVISION'
                ? 'PROVISIONED'
                : 'PAID';
            const dateField =
              bankAccountData.paymentType === 'PROVISION'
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
            if (bankAccountData.paymentType !== 'PROVISION') {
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

      // O vale pago por outro valor: o vale, a despesa dele e o salário da
      // folha passam ao valor pago
      if (advanceResize) {
        await this.advances.applyAdvanceResize(
          advanceResize,
          result.payableId,
          installmentId,
          amount,
        );
      }

      await this.updatePayableStatus(result.payableId);

      // Chama compensateInstallment após atualizar a parcela
      if (bankAccountData.paymentType !== 'PROVISION') {
        await this.compensateInstallment(
          installmentId,
          { paidDate },
          { afterBaixa: true },
        );
      }

      // Se expenseSource for EMPLOYEE e financialType for MAIN, fechar a folha de pagamento
      // Isso ocorre tanto para pagamento (PAID) quanto para provisionamento (PROVISIONED)
      const payableData = await this.prisma.payable.findUnique({
        where: { id: result.payableId },
        select: {
          expenseSource: true,
          financialType: true,
          employeeId: true,
          referenceDate: true,
        },
      });

      if (
        payableData?.expenseSource === 'EMPLOYEE' &&
        payableData?.financialType === 'MAIN' &&
        payableData?.employeeId
      ) {
        // Extrair mês e ano da referenceDate
        const referenceDate = new Date(payableData.referenceDate);
        const month = referenceDate.getMonth();
        const year = referenceDate.getFullYear();

        // Buscar a folha de pagamento correspondente
        const payroll = await this.prisma.payroll.findFirst({
          where: {
            employeeId: payableData.employeeId,
            month,
            year,
          },
        });

        // Se encontrou a folha, atualizar o status para CLOSED
        // O status da parcela já foi definido como PAID ou PROVISIONED na transação acima
        if (payroll && payroll.status !== 'CLOSED') {
          await this.prisma.payroll.update({
            where: { id: payroll.id },
            data: { status: 'CLOSED' },
          });
        }
      }

      // Buscar dados completos da parcela atualizada para retornar
      const updatedInstallment =
        await this.prisma.payableInstallment.findUnique({
          where: { id: installmentId },
          include: {
            paymentCondition: true,
            bankAccount: { include: { bank: true } },
          },
        });

      // Registrar no histórico
      if (userId) {
        await this.historyService.createPayableHistory({
          payableId: result.payableId,
          action: 'PAY_INSTALLMENT',
          description: this.historyService.getPayInstallmentDescription(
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
          },
          createdBy: userId,
          createdByName: userName,
        });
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
      // O erro chega a quem pediu a baixa (31/12/2026), como no a receber.
      // Engolido, a tela dizia "Pagamento confirmado!" com a parcela ainda em
      // aberto (o caixa fechado, por exemplo), e a conciliação casava a linha
      // do extrato com uma conta que não tinha sido paga
      if (error instanceof HttpException) throw error;
      throw new BadRequestException(
        'Não foi possível dar baixa na parcela. Tente de novo.',
      );
    }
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
      const installment = await tx.payableInstallment.findFirst({
        where: { id: installmentId },
        include: {
          payable: { select: { description: true } },
          bankAccount: { select: { name: true } },
        },
      });
      if (!installment) {
        throw new BadRequestException('Parcela não encontrada.');
      }

      const amount = installment.paidAmount || 0;
      const bankAccountId = installment.bankAccountId;

      // Compensar e a baixa de um pagamento que ja existe. Sem valor
      // registrado, a parcela virava PAGA com paidAmount zerado e o caixa
      // recebia um lancamento de R$ 0,00.
      if (amount <= 0) {
        throw new BadRequestException(
          'Esta parcela não tem pagamento registrado para compensar. Registre o pagamento antes de compensar.',
        );
      }

      if (!bankAccountId) {
        throw new BadRequestException(
          'Conta bancária não definida na parcela.',
        );
      }

      // O "Compensar" só pega a parcela ainda provisionada (01/01/2027).
      // Antes ele não olhava a situação: compensar de novo a parcela já
      // compensada (tela desatualizada, ou a conciliação ter passado antes)
      // tirava o valor outra vez da conta. Quem chega depois encontra a
      // parcela paga e é recusado
      if (!options.afterBaixa) {
        const claimed = await tx.payableInstallment.updateMany({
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
          type: TransactionType.OUTCOME,
          amount: amount,
          // O número da parcela e o título, como na criação (N1b, 17/11/2026):
          // antes ia o id da parcela, que aparecia no caixa e na conciliação
          description: `Pagamento da parcela ${installment.installmentNumber} - ${installment.payable?.description || 'Sem descrição'}`,
          transactionDate: new Date(paidDateFormatted),
          payableInstallment: { connect: { id: installment.id } },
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
          data: { totalOutcomes: { increment: amount } },
        });

      await tx.payableInstallment.update({
        where: { id: installmentId },
        data: { status: 'PAID', paidDate: new Date(paidDate) },
      });

      return {
        payableId: installment.payableId,
        installmentNumber: installment.installmentNumber,
        paidAmount: amount,
        bankAccountName: installment.bankAccount?.name,
      };
    });

    // Compensada pela tela (01/01/2027): o título passa a Pago quando esta
    // era a última parcela, e o histórico guarda quem compensou. Na baixa,
    // quem chama já faz as duas coisas. Nada aqui desfaz a compensação, que
    // já está gravada
    if (!options.afterBaixa) {
      try {
        await this.updatePayableStatus(done.payableId);
        if (options.userId) {
          await this.historyService.createPayableHistory({
            payableId: done.payableId,
            action: 'COMPENSATE',
            description: this.historyService.getCompensateDescription(
              done.installmentNumber,
            ),
            metadata: {
              installmentNumber: done.installmentNumber,
              bankAccountName: done.bankAccountName,
              paidAmount: done.paidAmount,
              paidDate,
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
  ) {
    try {
      const installmentData = await this.prisma.payableInstallment.findFirst({
        where: { id: installmentId },
      });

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

      const previousStatus = installmentData.status;
      const previousPaidDate = installmentData.paidDate;
      const previousPaidAmount = installmentData.paidAmount;

      const statusAfterUndo = await this.prisma.$transaction(async (tx) => {
        const originalPayable = await tx.payable.findUnique({
          where: { id: installmentData.payableId },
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
            companyId: originalPayable?.companyId,
            installmentNumber: installmentData.installmentNumber,
            titleDescription: originalPayable?.description,
          },
          { id: userId ?? null, name: userName || 'Usuário', isAdmin },
          reason,
        );

        const nextStatus = resolveStatusAfterUndo(originalPayable);

        // Reverte o status da parcela e remove os dados de pagamento/provisionamento
        // MANTÉM paymentConditionId e bankAccountId para facilitar novo pagamento
        await tx.payableInstallment.update({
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
                payableInstallment: {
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

      await this.updatePayableStatus(installmentData.payableId);

      // Registrar no histórico
      if (userId) {
        await this.historyService.createPayableHistory({
          payableId: installmentData.payableId,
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
        await this.prisma.payableInstallment.findUnique({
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
    payableId: string,
    dto: UpdatePayableInstallmentsDto,
    userId?: string,
    userName?: string,
  ): Promise<any> {
    // A parcela do corpo é atualizada pelo id: precisa ser deste título
    await assertBelongsToCompany(
      this.prisma.payableInstallment,
      dto.installments?.map((installment) => installment.id),
      { payableId },
      'Parcela não encontrada.',
    );
    await this.assertRefsOfPayable(payableId, {
      bankAccountId: dto.installments?.map((i) => i.bankAccountId),
      paymentConditionId: dto.installments?.map((i) => i.paymentConditionId),
    });

    try {
      const { installments, totalAmount, changeNotes, changeReason } = dto;
      // let totalAmount = 0;

      // Capturar estado antes da alteração (incluindo o totalAmount do payable)
      const payableBefore = await this.prisma.payable.findUnique({
        where: { id: payableId },
        select: { totalAmount: true },
      });

      const installmentsBefore = await this.prisma.payableInstallment.findMany({
        where: { payableId },
        select: {
          id: true,
          installmentNumber: true,
          amount: true,
          dueDate: true,
          status: true,
        },
      });

      const updatedPayable = await this.prisma.$transaction(async (prisma) => {
        // Buscar o payable para obter o companyId
        const payable = await prisma.payable.findUnique({
          where: { id: payableId },
          select: { companyId: true },
        });

        if (!payable) {
          throw new NotFoundException('Payable não encontrado.');
        }

        // Buscar conta bancária padrão para novas parcelas
        let defaultBankAccountId: string | null = null;
        const firstBankAccount = await prisma.bankAccount.findFirst({
          where: {
            companyId: payable.companyId,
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
              const updatedInstallment = await prisma.payableInstallment.update(
                {
                  where: { id: installmentDto.id },
                  data: updateData,
                },
              );
              updatedInstallments.push(updatedInstallment);
            } catch (error) {
              this.logger.error('Erro ao atualizar parcela', error.stack);
            }
          } else {
            const newInstallment = await prisma.payableInstallment.create({
              data: {
                payableId,
                amount: installmentDto.amount,
                dueDate: new Date(installmentDto.dueDate),
                status: 'PENDING',
                paymentConditionId: installmentDto.paymentConditionId,
                installmentNumber: installments.indexOf(installmentDto) + 1,
                bankAccountId:
                  installmentDto.bankAccountId || defaultBankAccountId || null,
              },
            });
            updatedInstallments.push(newInstallment);
          }
          // totalAmount += installmentDto.amount;
        }

        // Busca parcelas existentes no banco
        const existingInstallments = await prisma.payableInstallment.findMany({
          where: { payableId },
        });

        const installmentIdsToKeep = updatedInstallments.map((inst) => inst.id);

        // Filtra parcelas a serem deletadas
        const installmentsToDelete = existingInstallments
          .filter((inst) => !installmentIdsToKeep.includes(inst.id))
          .map((inst) => inst.id);

        // Deleta parcelas que não estão no array de entrada
        await prisma.payableInstallment.deleteMany({
          where: {
            id: { in: installmentsToDelete },
            payableId,
          },
        });

        // Rearranja os números das parcelas restantes
        const allInstallments = await prisma.payableInstallment.findMany({
          where: { payableId },
          orderBy: { installmentNumber: 'asc' }, // Ordena por data de vencimento para manter a sequência lógica
        });

        for (const [index, installment] of allInstallments.entries()) {
          await prisma.payableInstallment.update({
            where: { id: installment.id },
            data: { installmentNumber: index + 1 },
          });
        }
        const updateData: Record<string, any> = {};
        if (totalAmount !== undefined) updateData.totalAmount = totalAmount;
        if (changeReason !== undefined) updateData.changeReason = changeReason;
        if (changeNotes !== undefined) updateData.changeNotes = changeNotes;

        // Atualiza a quantidade de parcelas
        updateData.installmentQty = allInstallments.length;

        if (Object.keys(updateData).length > 0) {
          await prisma.payable.update({
            where: { id: payableId },
            data: updateData,
          });
        }

        return payable;
      });

      await this.updatePayableStatus(payableId);

      // Capturar estado depois da alteração
      const installmentsAfter = await this.prisma.payableInstallment.findMany({
        where: { payableId },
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
        payableBefore?.totalAmount !== totalAmount
      ) {
        notesToAdd.push(
          FinancialNotesUtil.generateTotalAmountChangeNote(
            payableBefore.totalAmount,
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

        await this.historyService.createPayableHistory({
          payableId,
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
            totalAmountBefore: payableBefore?.totalAmount,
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
        const currentPayable = await this.prisma.payable.findUnique({
          where: { id: payableId },
          select: { notes: true },
        });

        const updatedNotes = FinancialNotesUtil.appendNote(
          currentPayable.notes,
          FinancialNotesUtil.generateMultipleChangesNote(notesToAdd),
        );

        await this.prisma.payable.update({
          where: { id: payableId },
          data: { notes: updatedNotes },
        });
      }

      return updatedPayable;
    } catch (error) {
      this.logger.error('Erro ao compensar parcela', error.stack);
    }
  }

  async updatePayableStatus(payableId: string): Promise<void> {
    // Busca as parcelas vinculadas à movimentação
    const installments = await this.prisma.payableInstallment.findMany({
      where: { payableId },
      select: {
        status: true,
        dueDate: true,
      },
    });

    if (!installments || installments.length === 0) {
      this.logger.warn(
        `Nenhuma parcela encontrada para a movimentação ${payableId}`,
      );
      return;
    }

    // PENDING cobre o vencido: OVERDUE e calculado nas consultas.
    const newStatus = resolveTitleStatus(
      installments.map((inst) => inst.status),
    );

    if (!newStatus) {
      this.logger.error(
        `Não foi possível determinar o status para a movimentação ${payableId}`,
      );
      return;
    }

    // Atualiza o status da movimentação
    await this.prisma.payable.update({
      where: { id: payableId },
      data: { status: newStatus },
    });
  }
}
