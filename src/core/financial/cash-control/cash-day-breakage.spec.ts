import { CashDayService } from './cash-day.service';

/**
 * O valor do fechamento da frente de caixa a aprovar traz a quebra ligada
 * (pacote de 27/10/2026, 4.1.3): um pedido só, com a quebra como detalhe.
 */
describe('CashDayService.detail — quebra ligada ao fechamento', () => {
  const movement = (overrides: Record<string, unknown>) => ({
    id: 'm',
    type: 'INCOME',
    kind: null,
    amount: 0,
    description: '',
    transactionDate: new Date('2026-10-27T15:00:00Z'),
    operationDate: new Date('2026-10-27T15:00:00Z'),
    retroactive: false,
    awaitingApproval: false,
    approvedByName: null,
    responsibleName: 'Caixa',
    reason: null,
    natureId: null,
    subCategoryId: null,
    linkedId: null,
    paymentConditionId: null,
    receivableInstallment: [],
    payableInstallment: [],
    ...overrides,
  });

  it('o dinheiro a aprovar mostra a quebra no nome do operador', async () => {
    const day = {
      id: 'dia-1',
      number: 3,
      bankAccountId: 'gaveta',
      openingDate: new Date('2026-10-27T15:00:00Z'),
      openingBalance: 0,
      status: 'OPEN',
      openedByName: 'Sistema',
      createdAt: new Date('2026-10-27T12:00:00Z'),
      closedByName: null,
      closingDate: null,
      closedBySystem: false,
      informed: null,
      notes: null,
      reopenings: [],
      transactions: [
        movement({
          id: 'transfer',
          type: 'TRANSFER_INCOME',
          amount: 84500,
          description: 'Fechamento FC nº 7 · Dinheiro',
          awaitingApproval: true,
          linkedId: 'fechamento-7',
        }),
        movement({
          id: 'quebra',
          type: 'OUTCOME',
          kind: 'SHORTAGE',
          amount: 500,
          description: 'Diferença da contagem · FC nº 7',
          responsibleName: 'Paulo',
          linkedId: 'fechamento-7',
        }),
        movement({ id: 'outro', amount: 1000, awaitingApproval: true }),
      ],
    };
    const prisma = {
      cashRegister: { findFirst: jest.fn().mockResolvedValue(day) },
      receivableInstallment: { findMany: jest.fn().mockResolvedValue([]) },
      payableInstallment: { findMany: jest.fn().mockResolvedValue([]) },
      // Os estornos das transferências do dia (30/12/2026): nenhum aqui
      transaction: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new CashDayService(prisma as any);

    const view = await service.detail('empresa-a', 'dia-1');
    const byId = new Map(view.movements.map((m: any) => [m.id, m]));

    expect(byId.get('transfer')).toEqual(
      expect.objectContaining({
        amount: 84500,
        awaitingApproval: true,
        breakage: { amount: 500, direction: 'SHORTAGE', responsible: 'Paulo' },
      }),
    );
    expect(byId.get('outro')).not.toHaveProperty('breakage');
    expect(byId.get('quebra')).not.toHaveProperty('breakage');
    expect(byId.get('transfer')).not.toHaveProperty('reversed');
    // O dinheiro que veio da frente de caixa não oferece o estorno
    expect(byId.get('transfer')).not.toHaveProperty('reversible');
  });

  it('a transferência que já foi estornada sai marcada (30/12/2026)', async () => {
    const day = {
      id: 'dia-1',
      number: 1,
      bankAccountId: 'conta-1',
      status: 'OPEN',
      openingDate: new Date('2026-10-27T03:00:00Z'),
      closingDate: null,
      openingBalance: 0,
      createdAt: new Date('2026-10-27T11:00:00Z'),
      openedByName: 'Ana',
      closedByName: null,
      closedBySystem: false,
      informed: null,
      notes: null,
      reopenings: [],
      transactions: [
        movement({
          id: 'estornada',
          type: 'TRANSFER_OUTCOME',
          amount: 100,
          linkedId: 'par-1',
        }),
        movement({
          id: 'de-pe',
          type: 'TRANSFER_OUTCOME',
          amount: 200,
          linkedId: 'par-2',
        }),
      ],
      bankAccount: {
        id: 'conta-1',
        name: 'Banco',
        kind: 'BANK',
        cashControl: true,
        shortageTolerance: 0,
      },
    };
    const prisma = {
      cashRegister: { findFirst: jest.fn().mockResolvedValue(day) },
      receivableInstallment: { findMany: jest.fn().mockResolvedValue([]) },
      payableInstallment: { findMany: jest.fn().mockResolvedValue([]) },
      transaction: {
        // Duas consultas: os estornos das transferências do dia e as pontas
        // de cada ligação
        findMany: jest.fn(({ where }) =>
          Promise.resolve(
            where.kind === 'REVERSAL'
              ? [{ linkedId: 'estornada' }]
              : [
                  {
                    linkedId: 'par-1',
                    type: 'TRANSFER_OUTCOME',
                    kind: null,
                    bankAccountId: 'conta-1',
                  },
                  {
                    linkedId: 'par-1',
                    type: 'TRANSFER_INCOME',
                    kind: null,
                    bankAccountId: 'conta-2',
                  },
                  {
                    linkedId: 'par-2',
                    type: 'TRANSFER_OUTCOME',
                    kind: null,
                    bankAccountId: 'conta-1',
                  },
                  {
                    linkedId: 'par-2',
                    type: 'TRANSFER_INCOME',
                    kind: null,
                    bankAccountId: 'conta-2',
                  },
                ],
          ),
        ),
      },
    };
    const service = new CashDayService(prisma as any);

    const view = await service.detail('empresa-a', 'dia-1');
    const byId = new Map(view.movements.map((m: any) => [m.id, m]));

    expect(prisma.transaction.findMany).toHaveBeenCalledWith({
      where: { kind: 'REVERSAL', linkedId: { in: ['estornada', 'de-pe'] } },
      select: { linkedId: true },
    });
    expect(byId.get('estornada')).toHaveProperty('reversed', true);
    expect(byId.get('de-pe')).not.toHaveProperty('reversed');
    // Só o par que ainda não foi estornado oferece o estorno
    expect(byId.get('estornada')).not.toHaveProperty('reversible');
    expect(byId.get('de-pe')).toHaveProperty('reversible', true);
  });
});
