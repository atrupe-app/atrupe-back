import { SalaryExpenseService } from './salary-expense.service';

/**
 * O vale (adiantamento) com data de pagamento (15/12/2026): a despesa dele
 * no financeiro vence na data informada, e a edição muda a data só enquanto
 * o vale não foi pago.
 */
describe('Vale da folha: data de pagamento', () => {
  const prisma = {
    bankAccount: { findFirst: jest.fn().mockResolvedValue({ id: 'conta-1' }) },
    payable: {
      create: jest.fn().mockResolvedValue({ id: 'despesa-1' }),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    payableInstallment: { create: jest.fn(), update: jest.fn() },
    payroll: { findUnique: jest.fn() },
    $transaction: jest.fn(async (run) => run(prisma)),
  };
  const service = new SalaryExpenseService(prisma as any);
  const payroll = {
    id: 'folha-1',
    companyId: 'empresa-a',
    employeeId: 'colab-1',
    month: 11,
    year: 2026,
  };
  const item = {
    id: 'item-1',
    payrollId: 'folha-1',
    type: 'ADVANCE',
    amount: 30000,
    description: 'Vale',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest
      .spyOn(service, 'findSalaryCategories')
      .mockResolvedValue({ natureId: 'n', subCategoryId: 's' } as any);
    prisma.payroll.findUnique.mockResolvedValue(payroll);
  });

  it('o vale novo vence na data de pagamento informada', async () => {
    await service.createAdvanceExpense(
      payroll,
      30000,
      'Vale',
      '2026-12-20T03:00:00.000Z',
    );
    expect(prisma.payableInstallment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        dueDate: new Date('2026-12-20T03:00:00.000Z'),
        amount: 30000,
        status: 'PENDING',
      }),
    });
  });

  it('sem a data, o vale novo vence no dia do lançamento', async () => {
    const before = Date.now();
    await service.createAdvanceExpense(payroll, 30000, 'Vale');
    const { dueDate } = prisma.payableInstallment.create.mock.calls[0][0].data;
    expect(dueDate.getTime()).toBeGreaterThanOrEqual(before);
  });

  it('a edição muda o valor e a data do vale ainda não pago', async () => {
    prisma.payable.findFirst.mockResolvedValue({
      id: 'despesa-1',
      installments: [{ id: 'parcela-1', status: 'PENDING' }],
    });
    await service.updateAdvanceExpense(
      { ...item, amount: 25000 },
      30000,
      '2026-12-22T03:00:00.000Z',
    );
    expect(prisma.payableInstallment.update).toHaveBeenCalledWith({
      where: { id: 'parcela-1' },
      data: { amount: 25000, dueDate: new Date('2026-12-22T03:00:00.000Z') },
    });
  });

  it('a edição sem data mantém a data que o vale tinha', async () => {
    prisma.payable.findFirst.mockResolvedValue({
      id: 'despesa-1',
      installments: [{ id: 'parcela-1', status: 'PENDING' }],
    });
    await service.updateAdvanceExpense({ ...item, amount: 25000 }, 30000);
    expect(prisma.payableInstallment.update).toHaveBeenCalledWith({
      where: { id: 'parcela-1' },
      data: { amount: 25000 },
    });
  });

  it('o vale já pago não tem a data alterada', async () => {
    prisma.payable.findFirst.mockResolvedValue({
      id: 'despesa-1',
      installments: [{ id: 'parcela-1', status: 'PAID' }],
    });
    await service.updateAdvanceExpense(item, 30000, '2026-12-22T03:00:00.000Z');
    expect(prisma.payableInstallment.update).toHaveBeenCalledWith({
      where: { id: 'parcela-1' },
      data: { amount: 30000 },
    });
  });
});
