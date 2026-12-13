import { ConciliationService } from './conciliation.service';

describe('ConciliationService.create ("Lançar no sistema" vira conta paga, 11/12/2026)', () => {
  const actor = { id: 'u1', name: 'Ana' } as any;
  const build = (amount: number) => {
    const statement = {
      id: 'l1',
      companyId: 'c1',
      bankAccountId: 'acc-a',
      date: new Date('2026-12-10T00:00:00Z'),
      amount,
      memo: 'TARIFA MENSAL',
      status: 'UNMATCHED',
    };
    const prisma: any = {
      // O extrato do banco não tem fatura de cartão (CX-7.7)
      creditCardInvoice: { findFirst: jest.fn().mockResolvedValue(null) },
      bankStatementLine: {
        findFirst: jest.fn().mockResolvedValue(statement),
        update: jest.fn().mockResolvedValue({}),
        findUniqueOrThrow: jest.fn().mockResolvedValue(statement),
      },
      subCategory: {
        findFirst: jest.fn().mockResolvedValue({ id: 's1', natureId: 'n1' }),
      },
      bankAccount: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ cashControl: false, kind: 'BANK' }),
      },
      bankAccountCashControl: {
        findMany: jest.fn().mockResolvedValue([
          {
            paymentConditionId: 'pc-debito',
            isDefault: true,
            acceptPayments: true,
            paymentType: 'PAYSOFF',
            acceptIncomes: true,
            incomeType: 'PAYSOFF',
          },
        ]),
      },
      transaction: { create: jest.fn().mockResolvedValue({ id: 'tx-1' }) },
      cashRegister: { update: jest.fn() },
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
      conciliationMemory: { upsert: jest.fn() },
    };
    prisma.$transaction = jest.fn((fn: any) => fn(prisma));
    const service = new ConciliationService(prisma, {} as any, {} as any);
    return { service, prisma };
  };

  it('saída: cria a conta a pagar paga, dona do lançamento', async () => {
    const { service, prisma } = build(-700);
    await service.create(
      'c1',
      'l1',
      { natureId: 'n1', categoryId: 's1' } as any,
      actor,
    );
    expect(prisma.transaction.create).toHaveBeenCalledTimes(1);
    const data = prisma.payable.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      companyId: 'c1',
      status: 'PAID',
      description: 'TARIFA MENSAL',
      natureId: 'n1',
      subCategoryId: 's1',
      totalAmount: 700,
    });
    expect(data.installments.create).toMatchObject({
      status: 'PAID',
      amount: 700,
      paidAmount: 700,
      bankAccountId: 'acc-a',
      transactionId: 'tx-1',
      paymentConditionId: 'pc-debito',
    });
    expect(prisma.receivable.create).not.toHaveBeenCalled();
    expect(prisma.bankStatementLine.update.mock.calls[0][0].data).toMatchObject(
      { status: 'CREATED', transactionId: 'tx-1', payableInstallmentId: 'pi1' },
    );
    expect(prisma.payableHistory.create).toHaveBeenCalled();
    // A categoria fica lembrada para o mesmo texto (CX-7)
    expect(prisma.conciliationMemory.upsert.mock.calls[0][0]).toMatchObject({
      create: { companyId: 'c1', natureId: 'n1', subCategoryId: 's1' },
      update: { natureId: 'n1', subCategoryId: 's1' },
    });
  });

  it('entrada: cria a conta a receber recebida', async () => {
    const { service, prisma } = build(1500);
    await service.create(
      'c1',
      'l1',
      { natureId: 'n1', categoryId: 's1', description: 'PIX do sócio' } as any,
      actor,
    );
    const data = prisma.receivable.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      status: 'PAID',
      description: 'PIX do sócio',
      totalAmount: 1500,
    });
    expect(prisma.payable.create).not.toHaveBeenCalled();
    expect(prisma.bankStatementLine.update.mock.calls[0][0].data).toMatchObject(
      { receivableInstallmentId: 'ri1' },
    );
  });
});
