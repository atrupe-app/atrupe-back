import { CashDayService } from './cash-day.service';

/**
 * A falta ou a sobra da contagem vira conta paga em "Quebra de caixa"
 * (01/01/2027). Antes só mexia no saldo da conta: o fluxo e os relatórios
 * não a mostravam, e o total deles não batia com o saldo.
 */
describe('CashDayService: a quebra do fechamento vira conta paga', () => {
  const opening = new Date('2026-12-10T15:00:00Z');
  const actor = { id: 'u1', name: 'Ana' };

  const build = ({
    status = 'OPEN',
    tolerance = null as number | null,
    transactions = [] as Record<string, unknown>[],
  } = {}) => {
    const day = {
      id: 'd1',
      number: 4,
      status,
      bankAccountId: 'gaveta',
      openingDate: opening,
      openingBalance: 10000,
      openedByName: 'Ana',
      createdAt: opening,
      closedByName: null,
      closedBySystem: false,
      closingDate: null,
      informed: null,
      notes: null,
      reopenings: [],
      transactions,
      bankAccount: {
        id: 'gaveta',
        name: 'Caixa Empresa',
        kind: 'CASH',
        cashControl: true,
        shortageTolerance: tolerance,
      },
    };
    const prisma: any = {
      cashRegister: {
        findFirst: jest.fn().mockResolvedValue(day),
        findUnique: jest.fn().mockResolvedValue(day),
        update: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
      },
      transaction: {
        create: jest.fn().mockResolvedValue({ id: 'mov-1' }),
        update: jest.fn(),
        delete: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
      },
      subCategory: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'cat-quebra', natureId: 'nat-quebra' }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      paymentCondition: { findMany: jest.fn().mockResolvedValue([]) },
      payable: {
        create: jest
          .fn()
          .mockResolvedValue({ id: 'p1', installments: [{ id: 'pi1' }] }),
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn(),
        delete: jest.fn(),
      },
      payableHistory: { create: jest.fn(), deleteMany: jest.fn() },
      payableInstallment: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        update: jest.fn(),
        deleteMany: jest.fn(),
      },
      receivable: {
        create: jest
          .fn()
          .mockResolvedValue({ id: 'r1', installments: [{ id: 'ri1' }] }),
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn(),
        delete: jest.fn(),
      },
      receivableHistory: { create: jest.fn(), deleteMany: jest.fn() },
      receivableInstallment: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        update: jest.fn(),
        deleteMany: jest.fn(),
      },
      financialFile: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn(),
      },
    };
    prisma.$transaction = jest.fn((fn: any) => fn(prisma));
    return { service: new CashDayService(prisma), prisma };
  };

  describe('close', () => {
    it('a falta vira conta a pagar paga no dia do caixa, no nome de quem fechou', async () => {
      const { service, prisma } = build();

      const result = await service.close(
        'empresa-a',
        'd1',
        { informed: 9500, note: 'troco errado' } as any,
        actor,
      );

      expect(result).toMatchObject({
        expected: 10000,
        difference: -500,
        posted: true,
      });
      expect(prisma.transaction.create.mock.calls[0][0].data).toMatchObject({
        type: 'OUTCOME',
        kind: 'SHORTAGE',
        amount: 500,
        cashRegisterId: 'd1',
      });
      // O lançamento leva o plano de contas e passa a ter dona
      expect(prisma.transaction.update).toHaveBeenCalledWith({
        where: { id: 'mov-1' },
        data: { natureId: 'nat-quebra', subCategoryId: 'cat-quebra' },
      });
      const data = prisma.payable.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        companyId: 'empresa-a',
        status: 'PAID',
        description: 'Quebra de caixa · falta · troco errado',
        referenceDate: opening,
        natureId: 'nat-quebra',
        subCategoryId: 'cat-quebra',
        totalAmount: 500,
      });
      expect(data.installments.create).toMatchObject({
        dueDate: opening,
        paidDate: opening,
        paidAmount: 500,
        status: 'PAID',
        bankAccountId: 'gaveta',
        transactionId: 'mov-1',
      });
      expect(prisma.payableHistory.create.mock.calls[0][0].data).toMatchObject({
        createdBy: 'u1',
        createdByName: 'Ana',
        description: 'Lançada pelo fechamento do controle de caixa',
      });
      expect(prisma.receivable.create).not.toHaveBeenCalled();
    });

    it('a sobra vira conta a receber recebida', async () => {
      const { service, prisma } = build();

      await service.close(
        'empresa-a',
        'd1',
        { informed: 10300, note: 'sobrou' } as any,
        actor,
      );

      expect(prisma.transaction.create.mock.calls[0][0].data).toMatchObject({
        type: 'INCOME',
        kind: 'OVERAGE',
        amount: 300,
      });
      expect(prisma.receivable.create.mock.calls[0][0].data).toMatchObject({
        status: 'PAID',
        description: 'Quebra de caixa · sobra · sobrou',
        totalAmount: 300,
      });
      expect(prisma.payable.create).not.toHaveBeenCalled();
    });

    it('dentro da tolerância, nada é lançado: nem o movimento nem a conta', async () => {
      const { service, prisma } = build({ tolerance: 1000 });

      const result = await service.close(
        'empresa-a',
        'd1',
        { informed: 9500 } as any,
        actor,
      );

      expect(result.posted).toBe(false);
      expect(prisma.transaction.create).not.toHaveBeenCalled();
      expect(prisma.payable.create).not.toHaveBeenCalled();
      expect(prisma.receivable.create).not.toHaveBeenCalled();
    });

    it('a contagem que bate não lança nada', async () => {
      const { service, prisma } = build();

      await service.close('empresa-a', 'd1', { informed: 10000 } as any, actor);

      expect(prisma.transaction.create).not.toHaveBeenCalled();
      expect(prisma.payable.create).not.toHaveBeenCalled();
    });
  });

  describe('reopen', () => {
    const breakage = {
      id: 'mov-1',
      type: 'OUTCOME',
      kind: 'SHORTAGE',
      amount: 500,
      description: 'Diferença da contagem',
      transactionDate: opening,
      operationDate: opening,
      retroactive: false,
      awaitingApproval: false,
      approvedByName: null,
      responsibleName: 'Ana',
      reason: 'troco errado',
      natureId: 'nat-quebra',
      subCategoryId: 'cat-quebra',
      linkedId: null,
      paymentConditionId: null,
      receivableInstallment: [],
      payableInstallment: [],
    };

    it('a conta paga da quebra sai junto com ela', async () => {
      const { service, prisma } = build({
        status: 'CLOSED',
        transactions: [breakage],
      });
      prisma.payableInstallment.findMany.mockImplementation(({ where }: any) =>
        Promise.resolve(where.transactionId ? [{ payableId: 'p1' }] : []),
      );

      await service.reopen(
        'empresa-a',
        'd1',
        { reason: 'contagem refeita' } as any,
        actor,
      );

      expect(prisma.payableInstallment.deleteMany).toHaveBeenCalledWith({
        where: { payableId: 'p1' },
      });
      expect(prisma.payableHistory.deleteMany).toHaveBeenCalledWith({
        where: { payableId: 'p1' },
      });
      expect(prisma.payable.delete).toHaveBeenCalledWith({
        where: { id: 'p1' },
      });
      expect(prisma.transaction.delete).toHaveBeenCalledWith({
        where: { id: 'mov-1' },
      });
      // A conta sai antes do lançamento que ela aponta
      expect(prisma.payable.delete.mock.invocationCallOrder[0]).toBeLessThan(
        prisma.transaction.delete.mock.invocationCallOrder[0],
      );
    });

    /**
     * Como o banco responde a um filtro: o `NOT` não devolve a linha que tem
     * o campo nulo. A parcela em aberto não tem lançamento, e por isso a
     * conta parcelada parecia ter uma parcela só e era apagada inteira.
     */
    const hit = (row: any, where: any): boolean =>
      Object.entries(where ?? {}).every(([key, value]: [string, any]) => {
        if (key === 'OR') return value.some((part: any) => hit(row, part));
        if (key === 'NOT') {
          return Object.entries(value).every(
            ([field, other]) => row[field] != null && row[field] !== other,
          );
        }
        if (value && typeof value === 'object' && 'in' in value) {
          return value.in.includes(row[key]);
        }
        return row[key] === value;
      });
    const answering = (rows: any[]) => ({
      findMany: ({ where }: any) =>
        Promise.resolve(rows.filter((row) => hit(row, where))),
      count: ({ where }: any) =>
        Promise.resolve(rows.filter((row) => hit(row, where)).length),
    });

    it('a conta que o usuário parcelou depois fica, só sem a parcela da quebra', async () => {
      const { service, prisma } = build({
        status: 'CLOSED',
        transactions: [breakage],
      });
      const rows = answering([
        {
          id: 'pi1',
          payableId: 'p1',
          installmentNumber: 1,
          amount: 500,
          status: 'PAID',
          transactionId: 'mov-1',
        },
        // A parcela que o usuário acrescentou: em aberto, sem lançamento
        {
          id: 'pi2',
          payableId: 'p1',
          installmentNumber: 2,
          amount: 3000,
          status: 'PENDING',
          transactionId: null,
        },
      ]);
      prisma.payableInstallment.findMany.mockImplementation(rows.findMany);
      prisma.payableInstallment.count.mockImplementation(rows.count);
      prisma.payable.findUnique.mockResolvedValue({ totalAmount: 3500 });

      await service.reopen(
        'empresa-a',
        'd1',
        { reason: 'contagem refeita' } as any,
        actor,
      );

      expect(prisma.payable.delete).not.toHaveBeenCalled();
      expect(prisma.payableHistory.deleteMany).not.toHaveBeenCalled();
      // Só a parcela da quebra sai
      expect(prisma.payableInstallment.deleteMany).toHaveBeenCalledTimes(1);
      expect(prisma.payableInstallment.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: ['pi1'] } },
      });
      // A que ficou passa a ser a primeira, e o título acompanha
      expect(prisma.payableInstallment.update).toHaveBeenCalledWith({
        where: { id: 'pi2' },
        data: { installmentNumber: 1 },
      });
      expect(prisma.payable.update).toHaveBeenCalledWith({
        where: { id: 'p1' },
        data: {
          installmentQty: 1,
          totalAmount: 3000,
          totalValue: 3000,
          status: 'PENDING',
        },
      });
      expect(prisma.payableHistory.create.mock.calls[0][0].data).toMatchObject({
        payableId: 'p1',
        action: 'UPDATE_INSTALLMENTS',
        createdBy: 'u1',
        createdByName: 'Ana',
      });
      expect(prisma.transaction.delete).toHaveBeenCalledWith({
        where: { id: 'mov-1' },
      });
    });

    it('a outra parcela já paga por outro lançamento: o título continua pago', async () => {
      const { service, prisma } = build({
        status: 'CLOSED',
        transactions: [breakage],
      });
      const rows = answering([
        {
          id: 'pi1',
          payableId: 'p1',
          installmentNumber: 1,
          amount: 500,
          status: 'PAID',
          transactionId: 'mov-1',
        },
        {
          id: 'pi2',
          payableId: 'p1',
          installmentNumber: 2,
          amount: 3000,
          status: 'PAID',
          transactionId: 'mov-9',
        },
      ]);
      prisma.payableInstallment.findMany.mockImplementation(rows.findMany);
      prisma.payable.findUnique.mockResolvedValue({ totalAmount: 3500 });

      await service.reopen(
        'empresa-a',
        'd1',
        { reason: 'contagem refeita' } as any,
        actor,
      );

      expect(prisma.payable.delete).not.toHaveBeenCalled();
      expect(prisma.payableInstallment.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: ['pi1'] } },
      });
      expect(prisma.payable.update).toHaveBeenCalledWith({
        where: { id: 'p1' },
        data: {
          installmentQty: 1,
          totalAmount: 3000,
          totalValue: 3000,
          status: 'PAID',
        },
      });
    });

    it('a sobra parcelada depois: a conta a receber fica, só sem a parcela da quebra', async () => {
      const { service, prisma } = build({
        status: 'CLOSED',
        transactions: [
          { ...breakage, id: 'mov-2', type: 'INCOME', kind: 'OVERAGE' },
        ],
      });
      const rows = answering([
        {
          id: 'ri1',
          receivableId: 'r1',
          installmentNumber: 1,
          amount: 500,
          status: 'PAID',
          transactionId: 'mov-2',
        },
        {
          id: 'ri2',
          receivableId: 'r1',
          installmentNumber: 2,
          amount: 3000,
          status: 'PENDING',
          transactionId: null,
        },
      ]);
      prisma.receivableInstallment.findMany.mockImplementation(rows.findMany);
      prisma.receivable.findUnique.mockResolvedValue({ totalAmount: 3500 });

      await service.reopen(
        'empresa-a',
        'd1',
        { reason: 'contagem refeita' } as any,
        actor,
      );

      expect(prisma.receivable.delete).not.toHaveBeenCalled();
      expect(prisma.receivableInstallment.deleteMany).toHaveBeenCalledTimes(1);
      expect(prisma.receivableInstallment.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: ['ri1'] } },
      });
      expect(prisma.receivable.update).toHaveBeenCalledWith({
        where: { id: 'r1' },
        data: {
          installmentQty: 1,
          totalAmount: 3000,
          totalValue: 3000,
          status: 'PENDING',
        },
      });
      expect(prisma.transaction.delete).toHaveBeenCalledWith({
        where: { id: 'mov-2' },
      });
    });

    it('a quebra já estornada fica, com o estorno: o saldo não conta duas vezes', async () => {
      const { service, prisma } = build({
        status: 'CLOSED',
        transactions: [breakage],
      });
      prisma.transaction.findMany.mockImplementation(({ where }: any) =>
        Promise.resolve(
          where?.kind === 'REVERSAL' && where?.linkedId?.in?.includes('mov-1')
            ? [{ linkedId: 'mov-1' }]
            : [],
        ),
      );

      await service.reopen(
        'empresa-a',
        'd1',
        { reason: 'contagem refeita' } as any,
        actor,
      );

      expect(prisma.transaction.delete).not.toHaveBeenCalled();
      expect(prisma.payable.delete).not.toHaveBeenCalled();
      // O caixa reabre do mesmo jeito
      expect(prisma.cashRegister.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'OPEN' }),
        }),
      );
    });
  });
});
