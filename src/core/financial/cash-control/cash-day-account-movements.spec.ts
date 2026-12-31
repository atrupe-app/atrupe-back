import { NotFoundException } from '@nestjs/common';
import { CashDayService } from './cash-day.service';

describe('CashDayService.accountMovements (os lançamentos de uma conta num período, 30/12/2026)', () => {
  const row = (overrides: Record<string, unknown>) => ({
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
  const build = (
    rows: any[],
    opts: { account?: any; reversals?: any[]; legs?: any[] } = {},
  ) => {
    const account =
      opts.account === undefined
        ? {
            id: 'acc-a',
            name: 'Banco A',
            kind: 'BANK',
            cashControl: false,
            openingBalance: 1000,
            openingDate: null,
          }
        : opts.account;
    const prisma: any = {
      bankAccount: { findFirst: jest.fn().mockResolvedValue(account) },
      paymentCondition: { findMany: jest.fn().mockResolvedValue([]) },
      subCategory: { findMany: jest.fn().mockResolvedValue([]) },
      transaction: {
        // A lista do período, o compensado do período inteiro (para o que
        // entrou e o que saiu), os estornos, as pontas de cada ligação e,
        // por fim, os lançamentos do saldo da conta
        findMany: jest.fn((args: any) =>
          Promise.resolve(
            args.take
              ? rows
              : args.where.AND?.[1]?.awaitingApproval === false
                ? rows
                    .filter((item) => !item.awaitingApproval)
                    .map((item) => ({ type: item.type, amount: item.amount }))
                : args.where.kind === 'REVERSAL'
                  ? (opts.reversals ?? [])
                  : args.where.linkedId
                    ? (opts.legs ?? [])
                    : rows.map((item) => ({
                        type: item.type,
                        amount: item.amount,
                      })),
          ),
        ),
      },
    };
    return { service: new CashDayService(prisma), prisma };
  };

  it('a conta de outra empresa não é encontrada', async () => {
    const { service, prisma } = build([], { account: null });
    await expect(
      service.accountMovements('c1', 'acc-de-outra', {}),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.bankAccount.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'acc-de-outra', companyId: 'c1' },
      }),
    );
    expect(prisma.transaction.findMany).not.toHaveBeenCalled();
  });

  it('traz os lançamentos do período com o que entrou, o que saiu e o saldo da conta', async () => {
    const { service, prisma } = build([
      row({ id: 'recebido', type: 'INCOME', amount: 500 }),
      row({ id: 'pago', type: 'OUTCOME', amount: 200 }),
      row({
        id: 'a-aprovar',
        type: 'TRANSFER_INCOME',
        amount: 900,
        awaitingApproval: true,
      }),
    ]);
    const result = await service.accountMovements('c1', 'acc-a', {
      from: '2026-12-01',
      to: '2026-12-15',
    });
    const lista = prisma.transaction.findMany.mock.calls[0][0];
    expect(lista.where.OR).toEqual([
      { bankAccountId: 'acc-a' },
      { cashRegister: { bankAccountId: 'acc-a' } },
    ]);
    expect(lista.orderBy[0]).toEqual({ transactionDate: 'desc' });
    expect(result).toMatchObject({
      account: { id: 'acc-a', name: 'Banco A', cashControl: false },
      from: '2026-12-01',
      to: '2026-12-15',
      // O que aguarda aprovação não conta como entrada do período
      entries: 500,
      exits: 200,
      truncated: false,
    });
    // Saldo inicial 1000 + 500 − 200 + 900 (o saldo é o da tela de contas)
    expect(result.balance).toBe(2200);
    expect(result.movements.map((item: any) => item.id)).toEqual([
      'recebido',
      'pago',
      'a-aprovar',
    ]);
  });

  it('sem período, vai do dia 1º do mês até hoje; a data inicial depois da final é recusada', async () => {
    const { service } = build([]);
    const result = await service.accountMovements('c1', 'acc-a', {});
    expect(result.from).toMatch(/^\d{4}-\d{2}-01$/);
    expect(result.to >= result.from).toBe(true);
    await expect(
      service.accountMovements('c1', 'acc-a', {
        from: '2026-12-20',
        to: '2026-12-10',
      }),
    ).rejects.toThrow('A data inicial precisa ser anterior à final');
  });

  it('marca a transferência que pode ser estornada e a que já foi', async () => {
    const { service } = build(
      [
        row({
          id: 'de-pe',
          type: 'TRANSFER_OUTCOME',
          amount: 100,
          linkedId: 'par-1',
        }),
        row({
          id: 'estornada',
          type: 'TRANSFER_OUTCOME',
          amount: 300,
          linkedId: 'par-2',
        }),
        row({ id: 'da-frente', type: 'TRANSFER_INCOME', amount: 50 }),
      ],
      {
        reversals: [{ linkedId: 'estornada' }],
        legs: [
          {
            linkedId: 'par-1',
            type: 'TRANSFER_OUTCOME',
            kind: null,
            bankAccountId: 'acc-a',
          },
          {
            linkedId: 'par-1',
            type: 'TRANSFER_INCOME',
            kind: null,
            bankAccountId: 'acc-b',
          },
          {
            linkedId: 'par-2',
            type: 'TRANSFER_OUTCOME',
            kind: null,
            bankAccountId: 'acc-a',
          },
          {
            linkedId: 'par-2',
            type: 'TRANSFER_INCOME',
            kind: null,
            bankAccountId: 'acc-b',
          },
        ],
      },
    );
    const { movements } = await service.accountMovements('c1', 'acc-a', {});
    const byId = new Map(movements.map((item: any) => [item.id, item]));
    expect(byId.get('de-pe')).toHaveProperty('reversible', true);
    expect(byId.get('estornada')).toHaveProperty('reversed', true);
    expect(byId.get('estornada')).not.toHaveProperty('reversible');
    // A que veio da frente de caixa (uma ponta só) não oferece o estorno
    expect(byId.get('da-frente')).not.toHaveProperty('reversible');
  });

  it('a lista longa vem cortada e avisa', async () => {
    const muitos = Array.from({ length: 301 }, (_, index) =>
      row({ id: `m-${index}`, amount: 1 }),
    );
    const { service } = build(muitos);
    const result = await service.accountMovements('c1', 'acc-a', {});
    expect(result.movements).toHaveLength(300);
    expect(result.truncated).toBe(true);
    // O que entrou é do período inteiro, e não só das 300 linhas mostradas
    expect(result.entries).toBe(301);
  });
});
