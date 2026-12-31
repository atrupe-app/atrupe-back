import { CashDayService } from './cash-day.service';

/**
 * O lançamento feito na conta com controle de caixa sem nenhum caixa aberto
 * (conciliação, estorno, fechamento da frente de caixa com o dia já fechado)
 * ficava sem caixa para sempre e fora do saldo (revisão de 31/12/2026).
 * Agora entra no saldo da conta na hora e, na próxima abertura, no caixa.
 */
describe('CashDayService: o lançamento sem caixa aberto', () => {
  const movement = (overrides: Record<string, unknown>) => ({
    id: 'm',
    type: 'INCOME',
    kind: null,
    amount: 0,
    description: '',
    transactionDate: new Date('2026-12-10T15:00:00Z'),
    operationDate: new Date('2026-12-10T15:00:00Z'),
    retroactive: false,
    awaitingApproval: false,
    approvedByName: null,
    responsibleName: 'Ana',
    reason: null,
    natureId: null,
    subCategoryId: null,
    linkedId: null,
    paymentConditionId: null,
    receivableInstallment: [],
    payableInstallment: [],
    ...overrides,
  });
  const account = {
    id: 'acc-a',
    name: 'Banco A',
    kind: 'BANK',
    cashControl: true,
    openingBalance: 0,
    openingDate: null,
  };
  const lastCreatedAt = new Date('2026-12-10T11:00:00Z');

  it('o saldo da conta soma o que foi lançado sem caixa depois do último caixa', async () => {
    const loose = [
      { type: 'INCOME', amount: 300 }, // a conciliação com o caixa fechado
      { type: 'OUTCOME', amount: 100 }, // o estorno com o caixa fechado
    ];
    const prisma: any = {
      cashRegister: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'day-10', createdAt: lastCreatedAt }),
        findUnique: jest.fn().mockResolvedValue({
          openingBalance: 1000,
          transactions: [movement({ id: 'recebido', amount: 500 })],
        }),
      },
      transaction: { findMany: jest.fn().mockResolvedValue(loose) },
    };
    const service = new CashDayService(prisma);
    // 1.000 da abertura + 500 do caixa + 300 − 100 sem caixa
    expect(await service.accountBalance(account)).toBe(1700);
    // Só o que ficou sem caixa depois do último caixa, e já compensado: o
    // que é mais antigo continua como estava
    expect(prisma.transaction.findMany.mock.calls[0][0].where).toEqual({
      bankAccountId: 'acc-a',
      cashRegisterId: null,
      createdAt: { gte: lastCreatedAt },
      awaitingApproval: false,
    });
  });

  it('a conta com controle e sem caixa nenhum fica com o saldo inicial', async () => {
    const prisma: any = {
      cashRegister: { findFirst: jest.fn().mockResolvedValue(null) },
      transaction: { findMany: jest.fn() },
    };
    const service = new CashDayService(prisma);
    expect(
      await service.accountBalance({ ...account, openingBalance: 250 }),
    ).toBe(250);
    expect(prisma.transaction.findMany).not.toHaveBeenCalled();
  });

  it('a abertura traz para o caixa o que ficou sem caixa: o de outro dia como retroativo', async () => {
    const loose = [
      {
        id: 'de-hoje',
        type: 'INCOME',
        amount: 300,
        transactionDate: new Date('2026-12-12T15:00:00Z'),
      },
      {
        id: 'de-ontem',
        type: 'OUTCOME',
        amount: 100,
        transactionDate: new Date('2026-12-11T15:00:00Z'),
      },
    ];
    const tx: any = {
      cashRegister: {
        update: jest.fn().mockResolvedValue({}),
        create: jest.fn().mockResolvedValue({ id: 'day-12' }),
      },
      transaction: {
        findMany: jest.fn().mockResolvedValue(loose),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const prisma: any = {
      bankAccount: { findFirst: jest.fn().mockResolvedValue(account) },
      cashRegister: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'day-10', createdAt: lastCreatedAt }),
        findUnique: jest
          .fn()
          .mockResolvedValue({ openingBalance: 1000, transactions: [] }),
        aggregate: jest.fn().mockResolvedValue({ _max: { number: 7 } }),
      },
      $transaction: jest.fn((run: any) => run(tx)),
    };
    const service = new CashDayService(prisma);
    jest.spyOn(service, 'detail').mockResolvedValue({ id: 'day-12' } as any);

    await service.open(
      'c1',
      { bankAccountId: 'acc-a', date: '2026-12-12' } as any,
      { id: 'u1', name: 'Ana' } as any,
    );

    // A abertura segue sendo o saldo do caixa anterior
    expect(tx.cashRegister.create.mock.calls[0][0].data).toMatchObject({
      openingBalance: 1000,
      number: 8,
    });
    expect(tx.transaction.findMany.mock.calls[0][0].where).toEqual({
      bankAccountId: 'acc-a',
      cashRegisterId: null,
      createdAt: { gte: lastCreatedAt },
    });
    // O do próprio dia entra como movimento do dia; o de antes, retroativo
    expect(tx.transaction.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['de-hoje'] } },
      data: { cashRegisterId: 'day-12' },
    });
    expect(tx.transaction.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['de-ontem'] } },
      data: { cashRegisterId: 'day-12', retroactive: true },
    });
    expect(tx.cashRegister.update).toHaveBeenCalledWith({
      where: { id: 'day-12' },
      data: {
        totalIncomes: { increment: 300 },
        totalOutcomes: { increment: 100 },
      },
    });
  });

  it('o primeiro caixa da conta não puxa nada: o que veio antes do controle fica como está', async () => {
    const tx: any = {
      cashRegister: {
        update: jest.fn(),
        create: jest.fn().mockResolvedValue({ id: 'day-1' }),
      },
      transaction: { findMany: jest.fn(), updateMany: jest.fn() },
    };
    const prisma: any = {
      bankAccount: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ ...account, openingBalance: 250 }),
      },
      cashRegister: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        aggregate: jest.fn().mockResolvedValue({ _max: { number: null } }),
      },
      $transaction: jest.fn((run: any) => run(tx)),
    };
    const service = new CashDayService(prisma);
    jest.spyOn(service, 'detail').mockResolvedValue({ id: 'day-1' } as any);

    await service.open(
      'c1',
      { bankAccountId: 'acc-a', date: '2026-12-12' } as any,
      { id: 'u1', name: 'Ana' } as any,
    );

    expect(tx.cashRegister.create.mock.calls[0][0].data.openingBalance).toBe(
      250,
    );
    expect(tx.transaction.findMany).not.toHaveBeenCalled();
    expect(tx.transaction.updateMany).not.toHaveBeenCalled();
  });
});
