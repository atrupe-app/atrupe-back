import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CloseCashRegisterDto,
  CreateCashRegisterDto,
} from './dto/create-cash-control.dto';
import { PrismaService } from 'nestjs-prisma';
import {
  EditCashRegisterDto,
  TransferDto,
} from './dto/update-cash-control.dto';
import { ListCashRegistersDto } from './dto/cash-control-filters.dto';
import { startOfDay, endOfDay } from 'date-fns';
import { CashRegisterStatus, Prisma } from '@prisma/client';
import { assertBelongsToCompany } from 'src/shared/tenant/company-scope';

@Injectable()
export class CashControlService {
  constructor(private readonly prisma: PrismaService) {}

  async findAllQuantity(companyId: string) {
    const allStatuses: CashRegisterStatus[] = ['OPEN', 'CLOSED'];

    const result = await this.prisma.cashRegister.groupBy({
      by: ['status'],
      where: { companyId, status: { in: allStatuses } },
      _count: true,
    });

    const statusCount = allStatuses.reduce(
      (acc, status) => {
        acc[status] = 0;
        return acc;
      },
      {} as { [K in CashRegisterStatus]: number },
    );

    result.forEach((cur) => {
      statusCount[cur.status] = cur._count;
    });

    const total = Object.values(statusCount).reduce((acc, cur) => acc + cur, 0);

    return {
      ...statusCount,
      TOTAL: total,
    };
  }
  async openCashRegister(createCashRegisterDto: CreateCashRegisterDto) {
    // Com a conta de outra empresa, o caixa abria sobre ela, com o saldo de
    // fechamento dela, e religava os controles dela a este caixa
    await assertBelongsToCompany(
      this.prisma.bankAccount,
      createCashRegisterDto.bankAccountId,
      { companyId: createCashRegisterDto.companyId },
      'Conta bancária não encontrada.',
    );

    try {
      const { companyId, openingDate, bankAccountId } = createCashRegisterDto;
      const date = openingDate
        ? startOfDay(new Date(openingDate))
        : startOfDay(new Date());
      // Verifica se existe qualquer caixa nesta data para esta conta
      const existingRegister = await this.prisma.cashRegister.findFirst({
        where: {
          openingDate: {
            gte: startOfDay(date),
            lt: endOfDay(date),
          },
          bankAccountId,
        },
      });

      if (existingRegister) {
        throw new BadRequestException(
          'Já existe um caixa para esta conta nesta data.',
        );
      }

      // Busca o último caixa fechado para esta conta
      const lastClosedRegister = await this.prisma.cashRegister.findFirst({
        where: {
          bankAccountId,
          status: 'CLOSED',
        },
        orderBy: {
          closingDate: 'desc',
        },
      });

      // Define o saldo inicial baseado no último caixa fechado
      const openingBalance = lastClosedRegister?.closingBalance ?? 0;

      const cashControls = await this.prisma.bankAccountCashControl.findMany({
        where: {
          bankAccountId,
        },
      });

      if (!cashControls.length) {
        throw new BadRequestException(
          'Nenhuma configuração de método de pagamento encontrada para esta conta bancária.',
        );
      }

      return this.prisma.cashRegister.create({
        data: {
          openingDate: date,
          openingBalance,
          bankAccount: {
            connect: { id: bankAccountId },
          },
          company: {
            connect: {
              id: companyId,
            },
          },
          cashControls: {
            connect: cashControls.map((control) => ({ id: control.id })),
          },
        },
      });
    } catch (error) {
      throw new BadRequestException('Erro ao abrir caixa ' + error.message);
    }
  }

  async closeCashRegister(closeCashRegisterDto: CloseCashRegisterDto) {
    const { cashRegisterId, notes } = closeCashRegisterDto;

    const register = await this.prisma.cashRegister.findUnique({
      where: { id: cashRegisterId },
      include: { transactions: true },
    });

    if (!register || register.status === 'CLOSED') {
      throw new BadRequestException('Caixa inválido ou já fechado.');
    }

    const totalIncomes = register.transactions
      .filter((t) => t.type.includes('INCOME'))
      .reduce((sum, t) => sum + t.amount, 0);

    const totalOutcomes = register.transactions
      .filter((t) => t.type.includes('OUTCOME'))
      .reduce((sum, t) => sum + t.amount, 0);

    const closingBalance =
      register.openingBalance +
      totalIncomes -
      totalOutcomes +
      register.retroactive;
    return this.prisma.cashRegister.update({
      where: { id: cashRegisterId },
      data: {
        closingDate: new Date(),
        totalIncomes,
        totalOutcomes,
        closingBalance,
        notes,
        status: 'CLOSED',
      },
    });
  }

  async editCashRegister(editDto: EditCashRegisterDto) {
    const { cashRegisterId, type, amount, reason } = editDto;

    const cashRegister = await this.prisma.cashRegister.findUnique({
      where: { id: cashRegisterId },
    });

    if (!cashRegister || cashRegister.status !== 'OPEN') {
      throw new BadRequestException('Caixa inválido ou fechado.');
    }

    if (amount <= 0) {
      throw new BadRequestException('O valor deve ser maior que zero.');
    }

    // Atualizar valores do caixa com base no tipo de transação
    const updatedValues =
      type === 'INCOME'
        ? { totalIncomes: cashRegister.totalIncomes + amount }
        : { totalOutcomes: cashRegister.totalOutcomes + amount };

    // Registrar a transação e atualizar o caixa
    return this.prisma.$transaction([
      this.prisma.transaction.create({
        data: {
          cashRegisterId,
          type,
          amount,
          reason,
          transactionDate: new Date(),
        },
      }),
      this.prisma.cashRegister.update({
        where: { id: cashRegisterId },
        data: updatedValues,
      }),
    ]);
  }

  async transferFunds(transferDto: TransferDto, companyId: string) {
    // As mesmas travas da transferência em par (30/12/2026): o corpo antigo
    // aceitava a mesma conta nas duas pontas e valor zero ou negativo
    if (!transferDto.sourceBankAccountId || !transferDto.targetBankAccountId) {
      throw new BadRequestException('Escolha a origem e o destino');
    }
    if (transferDto.sourceBankAccountId === transferDto.targetBankAccountId) {
      throw new BadRequestException('Origem e destino precisam ser diferentes');
    }
    if (!(transferDto.amount > 0)) {
      throw new BadRequestException('O valor precisa ser maior que zero');
    }
    // As duas contas precisam ser da empresa: com a de outra, a saída ou a
    // entrada da transferência caía no caixa aberto dela
    await assertBelongsToCompany(
      this.prisma.bankAccount,
      [transferDto.sourceBankAccountId, transferDto.targetBankAccountId],
      { companyId },
      'Conta bancária não encontrada.',
    );

    const {
      sourceBankAccountId,
      targetBankAccountId,
      amount,
      transferMethod,
      transferDate,
    } = transferDto;

    const sourceCashRegister = await this.prisma.cashRegister.findFirst({
      where: {
        bankAccountId: sourceBankAccountId,
        status: 'OPEN',
        openingDate: {
          gte: startOfDay(new Date()),
          lt: endOfDay(new Date()),
        },
      },
      include: { bankAccount: true },
    });
    if (!sourceCashRegister || sourceCashRegister.status !== 'OPEN') {
      throw new BadRequestException('Caixa de origem inválido ou fechado.');
    }

    let targetCashRegister = await this.prisma.cashRegister.findFirst({
      where: {
        bankAccountId: targetBankAccountId,
        status: 'OPEN',
        openingDate: {
          gte: startOfDay(new Date()),
          lt: endOfDay(new Date()),
        },
      },
    });

    if (!targetCashRegister) {
      targetCashRegister = await this.prisma.cashRegister.create({
        data: {
          openingDate: new Date(),
          openingBalance: 0,
          bankAccount: {
            connect: { id: targetBankAccountId },
          },
          company: {
            connect: { id: sourceCashRegister.companyId },
          },
        },
      });
    }

    // Registrar transações em ambos os caixas
    return this.prisma.$transaction([
      this.prisma.transaction.create({
        data: {
          cashRegisterId: sourceCashRegister.id,
          type: 'TRANSFER_OUTCOME',
          amount,
          description: `Transferência para caixa ${targetCashRegister.id}`,
          reason: transferMethod,
          transactionDate: new Date(transferDate),
        },
      }),
      this.prisma.transaction.create({
        data: {
          cashRegisterId: targetCashRegister.id,
          type: 'TRANSFER_INCOME',
          amount,
          description: `Transferência do caixa ${sourceCashRegister.id}`,
          reason: transferMethod,
          transactionDate: new Date(transferDate),
        },
      }),
      this.prisma.cashRegister.update({
        where: { id: sourceCashRegister.id },
        data: {
          totalOutcomes: sourceCashRegister.totalOutcomes + amount,
        },
      }),

      this.prisma.cashRegister.update({
        where: { id: targetCashRegister.id },
        data: {
          totalIncomes: targetCashRegister.totalIncomes + amount,
        },
      }),
    ]);
  }

  async listCashRegisters(query: ListCashRegistersDto) {
    const {
      page = 1,
      limit = 10,
      bankAccountName,
      bankName,
      status,
      companyId,
    } = query;

    // Calcular offset para paginação
    const offset = (+page - 1) * +limit;

    // Construir os filtros dinamicamente
    const whereFilters: Prisma.CashRegisterWhereInput = { companyId };
    if (!companyId) throw new BadRequestException('Empresa não encontrada.');
    whereFilters.status = status;
    if (status) {
      whereFilters.status = status;
    }
    if (bankAccountName) {
      whereFilters.bankAccount = {
        is: { name: { contains: bankAccountName, mode: 'insensitive' } },
      };
    }

    if (bankName) {
      whereFilters.bankAccount = {
        ...whereFilters.bankAccount,
        is: {
          ...(whereFilters.bankAccount as Prisma.BankAccountRelationFilter)?.is,
          bank: {
            name: { contains: bankName, mode: 'insensitive' },
          },
        },
      } as Prisma.BankAccountRelationFilter;
    }

    // Consultar caixas abertos e agrupar por dia
    const cashRegisters = await this.prisma.cashRegister.findMany({
      where: whereFilters,
      include: {
        bankAccount: {
          include: { bank: true },
        },
      },
      orderBy: { openingDate: 'desc' },
      skip: offset,
      take: +limit,
    });

    // Agrupar por dia
    const groupedByDate = cashRegisters.reduce(
      (acc: Record<string, typeof cashRegisters>, register) => {
        const dateKey = register.openingDate.toISOString().split('T')[0];
        if (!acc[dateKey]) {
          acc[dateKey] = [];
        }
        acc[dateKey].push(register);
        return acc;
      },
      {},
    );

    // Formatar resposta
    const formattedData = Object.entries(groupedByDate).map(
      ([date, registers]) => ({
        date: new Date(date).toISOString().split('T')[0],
        //TODO: Ajustar o retorno para incluir: movimentações: (totalIncomes - totalOutcomes)  e Saldo (abertura - movimentações)
        cashRegisters: (registers as typeof cashRegisters).map((register) => ({
          id: register.id,
          bankAccountName: register.bankAccount.name,
          bank: {
            name: register.bankAccount.bank.name,
            icon: register.bankAccount.bank.icon,
            code: register.bankAccount.bank.code,
          },
          status: register.status,
          value:
            register.openingBalance +
            (register.totalIncomes - register.totalOutcomes),
          openingBalance: register.openingBalance,
          totalIncomes: register.totalIncomes,
          totalOutcomes: register.totalOutcomes,
          retroactive: register.retroactive,
          closingBalance: register.closingBalance,
          transactionsAmount: register.totalIncomes - register.totalOutcomes,
        })),
      }),
    );

    // Retornar dados com paginação
    const total = await this.prisma.cashRegister.count({ where: whereFilters });
    return {
      total,
      data: formattedData,
      currentPage: page,
      totalPages: Math.ceil(total / +limit),
    };
  }

  async findOneCashRegister(id: string) {
    const cashRegister = await this.prisma.cashRegister.findUnique({
      where: { id },
      include: {
        bankAccount: {
          include: { bank: true },
        },
        transactions: {
          orderBy: { transactionDate: 'desc' }, // Ordenar transações pela data
        },
      },
    });

    if (!cashRegister) {
      throw new NotFoundException('Caixa não encontrado.');
    }

    return {
      id: cashRegister.id,
      status: cashRegister.status,
      openingDate: cashRegister.openingDate,
      closingDate: cashRegister.closingDate,
      openingBalance: cashRegister.openingBalance,
      totalIncomes: cashRegister.totalIncomes,
      totalOutcomes: cashRegister.totalOutcomes,
      retroactive: cashRegister.retroactive,
      closingBalance: cashRegister.closingBalance,
      bankAccount: {
        name: cashRegister.bankAccount.name,
        bank: cashRegister.bankAccount.bank.name,
      },
      transactions: cashRegister.transactions.map((transaction) => ({
        id: transaction.id,
        type: transaction.type,
        amount: transaction.amount,
        reason: transaction.reason,
        date: transaction.transactionDate,
      })),
    };
  }

  async reopenCashRegister(id: string) {
    const cashRegister = await this.prisma.cashRegister.findUnique({
      where: { id },
    });
    if (!cashRegister) {
      throw new NotFoundException('Caixa nao encontrado.');
    }
    await this.prisma.cashRegister.update({
      where: { id },
      data: {
        status: 'OPEN',
      },
    });

    //TODO: calcular o q quer q seja calculado quando um caixa for reaberto.
  }
}
