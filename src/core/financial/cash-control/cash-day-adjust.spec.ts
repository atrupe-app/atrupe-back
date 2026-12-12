import { CashDayService } from './cash-day.service';

describe('CashDayService.adjust (o ajuste com plano de contas vira conta paga, 11/12/2026)', () => {
  const build = () => {
    const opening = new Date('2026-12-10T15:00:00Z');
    const prisma: any = {
      cashRegister: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'd1',
          status: 'OPEN',
          bankAccountId: 'acc-a',
          openingDate: opening,
          bankAccount: { id: 'acc-a', kind: 'CASH' },
        }),
        update: jest.fn(),
      },
      subCategory: {
        findFirst: jest.fn().mockResolvedValue({ id: 's1' }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      paymentCondition: { findMany: jest.fn().mockResolvedValue([]) },
      transaction: {
        create: jest.fn().mockResolvedValue({
          id: 'tx-1',
          type: 'OUTCOME',
          kind: 'ADJUSTMENT',
          amount: 300,
          receivableInstallment: [],
          payableInstallment: [],
        }),
      },
      payable: {
        create: jest
          .fn()
          .mockResolvedValue({ id: 'p1', installments: [{ id: 'pi1' }] }),
      },
      payableHistory: { create: jest.fn() },
      receivable: {
        create: jest
          .fn()
          .mockResolvedValue({ id: 'r1', installments: [{ id: 'ri1' }] }),
      },
      receivableHistory: { create: jest.fn() },
    };
    prisma.$transaction = jest.fn((fn: any) => fn(prisma));
    return { service: new CashDayService(prisma), prisma, opening };
  };

  it('ajuste de saída: conta a pagar paga no dia do caixa', async () => {
    const { service, prisma, opening } = build();
    await service.adjust(
      'c1',
      'd1',
      { amount: -300, reason: 'troco', natureId: 'n1', categoryId: 's1' },
      { id: 'u1', name: 'Ana' },
    );
    const data = prisma.payable.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      status: 'PAID',
      description: 'Ajuste de saída · troco',
      natureId: 'n1',
      subCategoryId: 's1',
      totalAmount: 300,
    });
    expect(data.installments.create).toMatchObject({
      transactionId: 'tx-1',
      bankAccountId: 'acc-a',
      paidDate: opening,
    });
    expect(prisma.receivable.create).not.toHaveBeenCalled();
  });

  it('ajuste de entrada: conta a receber recebida', async () => {
    const { service, prisma } = build();
    await service.adjust(
      'c1',
      'd1',
      { amount: 500, reason: 'sobra', natureId: 'n1', categoryId: 's1' },
      { id: 'u1', name: 'Ana' },
    );
    expect(prisma.receivable.create.mock.calls[0][0].data).toMatchObject({
      description: 'Ajuste de entrada · sobra',
      totalAmount: 500,
    });
  });
});
