import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'nestjs-prisma';

const formatBrl = (cents: number) =>
  `R$ ${(cents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** O vale não passa do que o colaborador tem a receber na folha. */
export const advanceAboveBalance = (available: number) =>
  `O vale não pode passar do que o colaborador tem a receber nesta folha (${formatBrl(Math.max(available, 0))}). Para um valor maior, pague até esse valor e lance a diferença nas próximas folhas.`;

@Injectable()
export class SalaryExpenseService {
  private readonly logger = new Logger(SalaryExpenseService.name);

  constructor(private readonly prisma: PrismaService) {}

  async findSalaryCategories(companyId: string) {
    try {
      const nature = await this.prisma.nature.findFirst({
        where: {
          companyId,
          isActive: true,
          description: {
            contains: 'Colaboradores',
            mode: 'insensitive',
          },
        },
      });

      if (!nature) {
        this.logger.warn(
          `Natureza "Colaboradores / RH" não encontrada para empresa ${companyId}`,
        );
        return {
          natureId: null,
          subCategoryId: null,
        };
      }

      const subCategory = await this.prisma.subCategory.findFirst({
        where: {
          companyId,
          isActive: true,
          natureId: nature.id,
          description: {
            contains: 'Salários',
            mode: 'insensitive',
          },
        },
      });

      if (!subCategory) {
        this.logger.warn(
          `Subcategoria "Salários" não encontrada para natureza "${nature.description}" na empresa ${companyId}`,
        );
      }

      return {
        natureId: nature.id,
        subCategoryId: subCategory?.id || null,
      };
    } catch (error) {
      this.logger.warn(
        `Erro ao buscar categorias de salário: ${error.message}`,
      );
      return {
        natureId: null,
        subCategoryId: null,
      };
    }
  }

  async createSalaryExpense(payroll: any, netAmount: number) {
    try {
      if (netAmount < 0) {
        this.logger.log(
          `Despesa de salário não criada (valor negativo): R$ ${(netAmount / 100).toFixed(2)}`,
        );
        return null;
      }

      const referenceDate = new Date(payroll.year, payroll.month, 1);
      const dueDate = new Date(payroll.year, payroll.month, 5);

      const { natureId, subCategoryId } = await this.findSalaryCategories(
        payroll.companyId,
      );

      const defaultBankAccount = await this.prisma.bankAccount.findFirst({
        where: {
          companyId: payroll.companyId,
          isActive: true,
        },
        orderBy: {
          createdAt: 'asc',
        },
      });
      const defaultBankAccountId = defaultBankAccount?.id || null;

      const payable = await this.prisma.payable.create({
        data: {
          referenceDate: referenceDate,
          description: `Folha ${String(payroll.month + 1).padStart(2, '0')}/${payroll.year} - Salário`,
          totalAmount: netAmount,
          totalValue: netAmount,
          mainAdditionalFee: 0,
          installmentQty: 1,
          status: 'PENDING',
          companyId: payroll.companyId,
          expenseSource: 'EMPLOYEE',
          employeeId: payroll.employeeId,
          natureId,
          subCategoryId,
        },
      });

      await this.prisma.payableInstallment.create({
        data: {
          payableId: payable.id,
          installmentNumber: 1,
          dueDate: dueDate,
          amount: netAmount,
          additionalFee: 0,
          bankAccountId: defaultBankAccountId,
          status: 'PENDING',
        },
      });

      this.logger.log(
        `Despesa de salário criada automaticamente: ${payable.id} - R$ ${(netAmount / 100).toFixed(2)}`,
      );

      return payable;
    } catch (error) {
      this.logger.error(`Erro ao criar despesa de salário: ${error.message}`);
    }
  }

  async createAdvanceExpense(
    payroll: any,
    amount: number,
    description: string,
    paymentDate?: string,
  ) {
    try {
      // O vale vence na data de pagamento informada; sem ela, no dia do
      // lançamento
      const currentDate = paymentDate ? new Date(paymentDate) : new Date();
      const referenceDate = new Date(payroll.year, payroll.month, 1);

      const { natureId, subCategoryId } = await this.findSalaryCategories(
        payroll.companyId,
      );

      const defaultBankAccount = await this.prisma.bankAccount.findFirst({
        where: {
          companyId: payroll.companyId,
          isActive: true,
        },
        orderBy: {
          createdAt: 'asc',
        },
      });
      const defaultBankAccountId = defaultBankAccount?.id || null;

      const payable = await this.prisma.payable.create({
        data: {
          referenceDate,
          description: `Folha ${String(payroll.month + 1).padStart(2, '0')}/${payroll.year} - ${description}`,
          totalAmount: amount,
          totalValue: amount,
          mainAdditionalFee: 0,
          installmentQty: 1,
          status: 'PENDING',
          companyId: payroll.companyId,
          expenseSource: 'EMPLOYEE',
          financialType: 'ADVANCE',
          employeeId: payroll.employeeId,
          natureId,
          subCategoryId,
        },
      });

      await this.prisma.payableInstallment.create({
        data: {
          payableId: payable.id,
          installmentNumber: 1,
          dueDate: currentDate,
          amount: amount,
          additionalFee: 0,
          bankAccountId: defaultBankAccountId,
          status: 'PENDING',
        },
      });

      this.logger.log(
        `Despesa criada automaticamente para adiantamento: ${payable.id}`,
      );

      return payable;
    } catch (error) {
      this.logger.error(
        `Erro ao criar despesa para adiantamento: ${error.message}`,
      );
    }
  }

  async updateSalaryExpense(payroll: any) {
    try {
      const salaryDescription = `Folha ${String(payroll.month + 1).padStart(2, '0')}/${payroll.year} - Salário`;

      const existingSalaryPayable = await this.prisma.payable.findFirst({
        where: {
          companyId: payroll.companyId,
          employeeId: payroll.employeeId,
          expenseSource: 'EMPLOYEE',
          description: salaryDescription,
        },
        include: {
          installments: true,
        },
      });

      if (existingSalaryPayable) {
        const currentItems = await this.prisma.payrollItem.findMany({
          where: { payrollId: payroll.id },
        });

        const totalIncreases = currentItems
          .filter((item) => item.type === 'INCREASE')
          .reduce((sum, item) => sum + item.amount, 0);

        const totalDiscounts = currentItems
          .filter((item) => item.type === 'DISCOUNT')
          .reduce((sum, item) => sum + item.amount, 0);

        const totalAdvances = currentItems
          .filter((item) => item.type === 'ADVANCE')
          .reduce((sum, item) => sum + item.amount, 0);

        const newNetSalary = totalIncreases - totalDiscounts - totalAdvances;
        const expenseAmount = newNetSalary < 0 ? 0 : newNetSalary;

        if (
          expenseAmount !== existingSalaryPayable.totalAmount &&
          expenseAmount >= 0
        ) {
          await this.prisma.$transaction(async (prisma) => {
            await prisma.payable.update({
              where: { id: existingSalaryPayable.id },
              data: {
                totalAmount: expenseAmount,
                totalValue: expenseAmount,
              },
            });

            if (existingSalaryPayable.installments.length > 0) {
              await prisma.payableInstallment.update({
                where: { id: existingSalaryPayable.installments[0].id },
                data: {
                  amount: expenseAmount,
                },
              });
            }
          });

          this.logger.log(
            `Despesa de salário atualizada: ${existingSalaryPayable.id} - Novo valor: R$ ${(expenseAmount / 100).toFixed(2)}`,
          );
        } else if (expenseAmount < 0) {
          await this.prisma.payable.delete({
            where: { id: existingSalaryPayable.id },
          });

          this.logger.log(
            `Despesa de salário removida (valor da despesa negativo): ${existingSalaryPayable.id}`,
          );
        }
      } else {
        const currentItems = await this.prisma.payrollItem.findMany({
          where: { payrollId: payroll.id },
        });

        const totalIncreases = currentItems
          .filter((item) => item.type === 'INCREASE')
          .reduce((sum, item) => sum + item.amount, 0);

        const totalDiscounts = currentItems
          .filter((item) => item.type === 'DISCOUNT')
          .reduce((sum, item) => sum + item.amount, 0);

        const totalAdvances = currentItems
          .filter((item) => item.type === 'ADVANCE')
          .reduce((sum, item) => sum + item.amount, 0);

        const newNetSalary = totalIncreases - totalDiscounts - totalAdvances;
        const expenseAmount = newNetSalary < 0 ? 0 : newNetSalary;

        if (expenseAmount >= 0) {
          await this.createSalaryExpense(payroll, expenseAmount);
        }
      }
    } catch (error) {
      this.logger.error(
        `Erro ao atualizar despesa de salário: ${error.message}`,
      );
    }
  }

  async updateAdvanceExpense(
    payrollItem: any,
    oldAmount?: number,
    paymentDate?: string,
  ) {
    try {
      if (payrollItem.type !== 'ADVANCE') {
        return;
      }

      const payroll = await this.prisma.payroll.findUnique({
        where: { id: payrollItem.payrollId },
      });

      if (!payroll) {
        return;
      }

      const advanceDescription = `Folha ${String(payroll.month + 1).padStart(2, '0')}/${payroll.year} - ${payrollItem.description}`;

      const existingAdvancePayable = await this.prisma.payable.findFirst({
        where: {
          companyId: payroll.companyId,
          employeeId: payroll.employeeId,
          expenseSource: 'EMPLOYEE',
          description: advanceDescription,
        },
        include: {
          installments: true,
        },
      });

      if (existingAdvancePayable && oldAmount !== undefined) {
        await this.prisma.$transaction(async (prisma) => {
          await prisma.payable.update({
            where: { id: existingAdvancePayable.id },
            data: {
              totalAmount: payrollItem.amount,
              totalValue: payrollItem.amount,
            },
          });

          if (existingAdvancePayable.installments.length > 0) {
            await prisma.payableInstallment.update({
              where: { id: existingAdvancePayable.installments[0].id },
              data: {
                amount: payrollItem.amount,
                // A data só muda no vale ainda não pago
                ...(paymentDate &&
                existingAdvancePayable.installments[0].status !== 'PAID'
                  ? { dueDate: new Date(paymentDate) }
                  : {}),
              },
            });
          }
        });

        this.logger.log(
          `Despesa de adiantamento atualizada: ${existingAdvancePayable.id} - Novo valor: R$ ${(payrollItem.amount / 100).toFixed(2)}`,
        );
      }
    } catch (error) {
      this.logger.error(
        `Erro ao atualizar despesa de adiantamento: ${error.message}`,
      );
    }
  }

  /**
   * O vale pago por um valor diferente do lançado (Maicol, 15/12/2026): o
   * valor pago passa a ser o valor do vale na folha. Confere antes de pagar:
   * a folha precisa estar aberta, e o vale não passa do que o colaborador
   * tem a receber nela. Devolve o que `applyAdvanceResize` precisa.
   */
  async checkAdvanceResize(
    payable: {
      companyId: string;
      employeeId?: string | null;
      description?: string | null;
    },
    currentAmount: number,
    newAmount: number,
  ) {
    const match = /^Folha (\d{2})\/(\d{4}) - (.*)$/.exec(
      payable.description ?? '',
    );
    const payroll =
      match && payable.employeeId
        ? await this.prisma.payroll.findFirst({
            where: {
              companyId: payable.companyId,
              employeeId: payable.employeeId,
              month: Number(match[1]) - 1,
              year: Number(match[2]),
            },
          })
        : null;
    const items = payroll
      ? await this.prisma.payrollItem.findMany({
          where: { payrollId: payroll.id },
        })
      : [];
    const advances = items.filter(
      (item) => item.type === 'ADVANCE' && item.description === match?.[3],
    );
    const item =
      advances.find((advance) => advance.amount === currentAmount) ??
      advances[0];

    if (!payroll || payroll.status !== 'OPEN' || !item) {
      throw new BadRequestException(
        `A folha deste vale não está aberta, então o valor dele não pode mudar. Pague o valor do vale (${formatBrl(currentAmount)}).`,
      );
    }

    const sum = (type: string) =>
      items
        .filter((other) => other.type === type && other.id !== item.id)
        .reduce((total, other) => total + other.amount, 0);
    const available = sum('INCREASE') - sum('DISCOUNT') - sum('ADVANCE');
    if (newAmount > available) {
      throw new BadRequestException(advanceAboveBalance(available));
    }

    return { payroll, item };
  }

  /** Grava o valor novo do vale na folha e na despesa dele, e refaz o salário. */
  async applyAdvanceResize(
    resize: { payroll: any; item: { id: string } },
    payableId: string,
    installmentId: string,
    newAmount: number,
  ) {
    await this.prisma.$transaction([
      this.prisma.payrollItem.update({
        where: { id: resize.item.id },
        data: { amount: newAmount },
      }),
      this.prisma.payable.update({
        where: { id: payableId },
        data: { totalAmount: newAmount, totalValue: newAmount },
      }),
      this.prisma.payableInstallment.update({
        where: { id: installmentId },
        data: { amount: newAmount },
      }),
    ]);
    await this.updateSalaryExpense(resize.payroll);
    this.logger.log(
      `Vale ${resize.item.id} passou a ${formatBrl(newAmount)} no pagamento`,
    );
  }

  async deleteAdvanceExpense(payroll: any, description: string) {
    try {
      const advanceDescription = `Folha ${String(payroll.month + 1).padStart(2, '0')}/${payroll.year} - ${description}`;

      const existingAdvancePayable = await this.prisma.payable.findFirst({
        where: {
          companyId: payroll.companyId,
          employeeId: payroll.employeeId,
          expenseSource: 'EMPLOYEE',
          description: advanceDescription,
        },
        include: {
          installments: true,
        },
      });

      if (!existingAdvancePayable) {
        this.logger.warn(
          `Despesa de adiantamento não encontrada para exclusão: ${advanceDescription}`,
        );
        return;
      }

      // Verificar se alguma parcela já foi paga
      const hasPaidInstallment = existingAdvancePayable.installments.some(
        (installment) => installment.status === 'PAID',
      );

      if (hasPaidInstallment) {
        this.logger.warn(
          `Despesa de adiantamento ${existingAdvancePayable.id} possui parcelas pagas, não será excluída`,
        );
        return;
      }

      await this.prisma.$transaction(async (prisma) => {
        // Excluir installments primeiro
        await prisma.payableInstallment.deleteMany({
          where: { payableId: existingAdvancePayable.id },
        });

        // Excluir payable
        await prisma.payable.delete({
          where: { id: existingAdvancePayable.id },
        });
      });

      this.logger.log(
        `Despesa de adiantamento excluída: ${existingAdvancePayable.id}`,
      );
    } catch (error) {
      this.logger.error(
        `Erro ao excluir despesa de adiantamento: ${error.message}`,
      );
      throw error;
    }
  }
}
