import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CreateConditionDto } from './dto/create-condition.dto';
import { UpdateConditionDto } from './dto/update-condition.dto';
import { PrismaService } from 'nestjs-prisma';
import { ConditionFilterDto } from './dto/filter.dto';
import { Prisma } from '@prisma/client';

const CONDITION_NOT_FOUND = 'Condição de pagamento não encontrada.';

@Injectable()
export class ConditionService {
  constructor(private readonly prisma: PrismaService) {}

  async findInUse(companyId: string) {
    try {
      const conditions = await this.prisma.paymentCondition.findMany({
        where: {
          companyId,
          OR: [
            {
              payableInstallments: {
                some: {},
              },
            },
            {
              receivableInstallments: {
                some: {},
              },
            },
          ],
        },
        include: {
          paymentMethod: {
            select: {
              id: true,
              name: true,
              code: true,
            },
          },
          _count: {
            select: {
              payableInstallments: true,
              receivableInstallments: true,
            },
          },
        },
        orderBy: {
          name: 'asc',
        },
      });
      return conditions;
    } catch (error) {
      console.error(error);
      throw new Error('Error on find payment conditions in use');
    }
  }

  async findAvailable(companyId: string, type: string) {
    if (!type) {
      throw new BadRequestException('Informe o tipo.');
    }
    if (type !== 'receivable' && type !== 'payable') {
      throw new BadRequestException('Tipo inválido.');
    }
    const typePayment = type === 'receivable' ? 'RECEIVABLE' : 'PAYABLE';

    const where: Prisma.PaymentConditionWhereInput = {
      companyId,
      isActive: true,
      bankAccountCashControls: {
        some: {
          ...(typePayment === 'RECEIVABLE' && { acceptIncomes: true }),
          ...(typePayment === 'PAYABLE' && { acceptPayments: true }),
          bankAccount: {
            isActive: true,
          },
        },
      },
    };

    try {
      const conditions = await this.prisma.paymentCondition.findMany({
        where: where,
        include: {
          paymentMethod: {
            select: {
              id: true,
              name: true,
              code: true,
            },
          },
        },
      });
      return conditions;
    } catch (error) {
      console.error(error);
      throw new Error('Error on find payment conditions');
    }
  }

  async findDownPayment(companyId: string) {
    try {
      const conditions = await this.prisma.paymentCondition.findMany({
        where: {
          companyId,
          OR: [
            {
              acceptInstallments: false,
              paymentMethod: {
                name: { not: 'Boleto' },
              },
            },
            {
              acceptInstallments: true,
              minInstallments: 1,
              maxInstallments: 1,
              paymentMethod: {
                name: { not: 'Boleto' },
              },
            },
          ],
        },
        include: {
          installments: true, // Inclui as parcelas
          company: {
            select: {
              id: true,
              name: true,
            },
          },
          paymentMethod: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      });
      const groupedByPaymentMethod = conditions.reduce((acc, condition) => {
        const { paymentMethod } = condition;
        if (!acc[paymentMethod.id]) {
          acc[paymentMethod.id] = {
            paymentMethod,
            conditions: [],
          };
        }
        acc[paymentMethod.id].conditions.push(condition);
        return acc;
      }, {});

      const data = Object.values(groupedByPaymentMethod).map((group: any) => ({
        paymentMethod: group.paymentMethod,
        conditions: group.conditions.map(({ company, ...rest }) => ({
          ...rest,
          company,
        })),
      }));

      return { data };
    } catch (error) {
      console.error(error);
      throw new Error('Error fetching down payment conditions');
    }
  }

  /** O fornecedor da taxa precisa ser da empresa da condição. */
  private async assertFeeSupplier(
    feeSupplierId: string | null | undefined,
    companyId: string,
  ) {
    if (!feeSupplierId) return;
    const supplier = await this.prisma.supplier.findFirst({
      where: { id: feeSupplierId, companyId },
      select: { id: true },
    });
    if (!supplier) throw new NotFoundException('Fornecedor não encontrado.');
  }

  async create(dto: CreateConditionDto) {
    await this.assertFeeSupplier(dto.feeSupplierId, dto.companyId);
    try {
      const { installments, ...conditionData } = dto;

      // Cria a condição de pagamento com as parcelas relacionadas
      const paymentCondition = await this.prisma.paymentCondition.create({
        data: {
          ...conditionData,
          minInstallments: +dto.minInstallments,
          maxInstallments: +dto.maxInstallments,
          installments: {
            create: installments.map((installment, index) => ({
              installment: index + 1,
              operatorFeeRate: +installment.operatorFeeRate,
              operatorFeeTransfer: +installment.operatorFeeTransfer,
            })),
          },
        },
        include: {
          installments: true,
        },
      });

      return paymentCondition;
    } catch (error) {
      console.error(error);
      throw new BadRequestException(
        'Não foi possível carregar a condição de pagamento.',
      );
    }
  }

  async findAll(filter: ConditionFilterDto) {
    try {
      const where = {};

      if (filter.clientId) where['clientId'] = filter.clientId;
      if (filter.companyId) where['companyId'] = filter.companyId;
      if (filter.paymentMethodId)
        where['paymentMethodId'] = filter.paymentMethodId;
      if (filter.isActive !== undefined) where['isActive'] = filter.isActive;

      // Obter o total de condições para paginação
      const total = await this.prisma.paymentCondition.count({
        where,
      });

      // Calcular o número da última página
      const limit = +filter.limit || 10; // Limite padrão de 10 se não for fornecido
      const page = +filter.page || 1; // Página padrão 1 se não for fornecida
      const lastPage = Math.ceil(total / limit);

      const conditions = await this.prisma.paymentCondition.findMany({
        where,
        include: {
          installments: true, // Inclui as parcelas
          feeSupplier: { select: { id: true, name: true } },
          company: {
            select: {
              id: true,
              name: true,
            },
          },
          paymentMethod: {
            select: {
              id: true,
              name: true,
              // O tipo da forma (CRD, DEB, PIX…): a baixa oferece "todas as
              // parcelas" no cartão (01/01/2027)
              code: true,
            },
          },
        },
        take: limit,
        skip: (page - 1) * limit,
      });

      // Se grouped for true, agrupa por método de pagamento
      if (filter.grouped === true) {
        const groupedByPaymentMethod = conditions.reduce((acc, condition) => {
          const { paymentMethod } = condition;
          if (!acc[paymentMethod.id]) {
            acc[paymentMethod.id] = {
              paymentMethod,
              conditions: [],
            };
          }
          acc[paymentMethod.id].conditions.push(condition);
          return acc;
        }, {});

        const result = Object.values(groupedByPaymentMethod).map(
          (group: any) => ({
            paymentMethod: group.paymentMethod,
            conditions: group.conditions.map(({ company, ...rest }) => ({
              ...rest,
              company,
            })),
          }),
        );

        return {
          total,
          lastPage,
          data: result,
        };
      }

      // Comportamento padrão: lista simples
      return {
        total,
        lastPage,
        data: conditions,
      };
    } catch (error) {
      console.error(error);
      throw new Error('Error fetching conditions');
    }
  }

  /**
   * Toda operação por id confere a empresa da sessão: sem isso, um id de
   * outra empresa era lido, alterado ou desativado. O id de outra empresa
   * responde 404, como um id que não existe.
   */
  async findOne(id: string, companyId: string) {
    const condition = await this.prisma.paymentCondition.findFirst({
      where: {
        id,
        companyId,
      },
      include: {
        installments: true,
        feeSupplier: { select: { id: true, name: true } },
      },
    });

    if (!condition) {
      throw new NotFoundException(CONDITION_NOT_FOUND);
    }

    return condition;
  }

  /**
   * A forma de pagamento de uma condição já usada não muda: as vendas e os
   * títulos lançados com ela continuam dizendo como foram pagos. Parcelas,
   * prazos e taxas mudam (valem para o que vier depois).
   */
  private async assertMethodKept(id: string, paymentMethodId?: string) {
    if (paymentMethodId === undefined) return;
    const condition = await this.prisma.paymentCondition.findUnique({
      where: { id },
      select: {
        paymentMethodId: true,
        _count: {
          select: {
            quotationPayments: true,
            downPaymentConditions: true,
            quotationInstallments: true,
            payableInstallments: true,
            receivableInstallments: true,
          },
        },
      },
    });
    if (!condition || condition.paymentMethodId === paymentMethodId) return;
    const used = Object.values(condition._count).some((count) => count > 0);
    if (used) {
      throw new ConflictException(
        'Esta condição já foi usada: a forma de pagamento não muda. Para outra forma, crie uma condição nova.',
      );
    }
  }

  private async assertOfCompany(id: string, companyId: string) {
    const condition = await this.prisma.paymentCondition.findFirst({
      where: { id, companyId },
      select: { id: true },
    });

    if (!condition) {
      throw new NotFoundException(CONDITION_NOT_FOUND);
    }
  }

  async update(id: string, companyId: string, dto: UpdateConditionDto) {
    await this.assertOfCompany(id, companyId);
    await this.assertMethodKept(id, dto.paymentMethodId);
    await this.assertFeeSupplier(dto.feeSupplierId, companyId);

    try {
      const { installments, ...conditionData } = dto;

      // Atualiza a condição de pagamento
      const updatedCondition = await this.prisma.paymentCondition.update({
        where: { id },
        data: {
          ...conditionData,
          installments: {
            deleteMany: {},
            create: installments.map((installment, index) => ({
              installment: index + 1,
              operatorFeeRate: +installment.operatorFeeRate,
              operatorFeeTransfer: +installment.operatorFeeTransfer,
            })),
          },
        },
        include: {
          installments: true,
        },
      });

      return updatedCondition;
    } catch (error) {
      console.error(error);
      throw new Error('Error updating payment condition');
    }
  }

  /**
   * Reativa a condição inativada (relatório do START, 02/12/2026), no lugar
   * de cadastrar outra igual. As contas bancárias que recebiam por ela
   * perderam o vínculo ao inativar: a pessoa liga de novo em Contas
   * bancárias, para a condição voltar a aparecer na venda.
   */
  async reactivate(id: string, companyId: string) {
    await this.assertOfCompany(id, companyId);
    return this.prisma.paymentCondition.update({
      where: { id },
      data: { isActive: true },
      select: { id: true, isActive: true },
    });
  }

  async remove(id: string, companyId: string) {
    await this.assertOfCompany(id, companyId);

    try {
      return await this.prisma.$transaction(async (tx) => {
        const updatedCondition = await tx.paymentCondition.update({
          where: { id },
          data: { isActive: false },
        });

        // Remover controles de caixa associados à condição desativada
        await tx.bankAccountCashControl.deleteMany({
          where: {
            paymentConditionId: updatedCondition.id,
          },
        });

        return updatedCondition;
      });
    } catch (error) {
      console.error(error);
      throw new Error('Error removing payment condition');
    }
  }
}
