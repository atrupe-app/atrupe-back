import { BadRequestException } from '@nestjs/common';
import { SalaryExpenseService } from './salary-expense.service';

/**
 * O vale pago por um valor diferente do lançado (15/12/2026): o valor pago
 * passa a ser o valor do vale na folha, sem passar do que o colaborador tem a
 * receber nela.
 */
describe('Vale da folha: pago por outro valor', () => {
  const prisma: any = {
    payroll: { findFirst: jest.fn() },
    payrollItem: { findMany: jest.fn(), update: jest.fn((args) => args) },
    payable: { update: jest.fn((args) => args) },
    payableInstallment: { update: jest.fn((args) => args) },
    $transaction: jest.fn(async (ops) => ops),
  };
  const service = new SalaryExpenseService(prisma);
  const payable = {
    companyId: 'empresa-a',
    employeeId: 'colab-1',
    description: 'Folha 12/2026 - Vale',
  };
  const payroll = { id: 'folha-1', status: 'OPEN', month: 11, year: 2026 };
  // Salário de R$ 2.000,00, um desconto de R$ 200,00 e o vale de R$ 100,00
  const items = [
    { id: 'salario', type: 'INCREASE', amount: 200000, description: 'Salário' },
    { id: 'desconto', type: 'DISCOUNT', amount: 20000, description: 'Falta' },
    { id: 'vale', type: 'ADVANCE', amount: 10000, description: 'Vale' },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.payroll.findFirst.mockResolvedValue(payroll);
    prisma.payrollItem.findMany.mockResolvedValue(items);
    jest.spyOn(service, 'updateSalaryExpense').mockResolvedValue(undefined);
  });

  it('acha a folha do vale pelo mês da descrição e o colaborador', async () => {
    const resize = await service.checkAdvanceResize(payable, 10000, 20000);
    expect(prisma.payroll.findFirst).toHaveBeenCalledWith({
      where: {
        companyId: 'empresa-a',
        employeeId: 'colab-1',
        month: 11,
        year: 2026,
      },
    });
    expect(resize.item.id).toBe('vale');
  });

  it('aceita até o que o colaborador tem a receber (R$ 1.800,00)', async () => {
    await expect(
      service.checkAdvanceResize(payable, 10000, 180000),
    ).resolves.toBeDefined();
  });

  it('recusa acima do que há a receber, e diz o limite e o que fazer', async () => {
    const error = await service
      .checkAdvanceResize(payable, 10000, 180001)
      .catch((e) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toContain('R$ 1.800,00');
    expect(error.message).toContain('próximas folhas');
  });

  it('outro vale da mesma folha conta no limite', async () => {
    prisma.payrollItem.findMany.mockResolvedValue([
      ...items,
      { id: 'vale-2', type: 'ADVANCE', amount: 50000, description: 'Vale 2' },
    ]);
    await expect(
      service.checkAdvanceResize(payable, 10000, 130001),
    ).rejects.toThrow('R$ 1.300,00');
  });

  it('folha fechada: o valor do vale não muda', async () => {
    prisma.payroll.findFirst.mockResolvedValue({
      ...payroll,
      status: 'CLOSED',
    });
    await expect(
      service.checkAdvanceResize(payable, 10000, 20000),
    ).rejects.toThrow('Pague o valor do vale (R$ 100,00)');
  });

  it('grava o valor pago no vale, na despesa dele e refaz o salário', async () => {
    const resize = await service.checkAdvanceResize(payable, 10000, 20000);
    await service.applyAdvanceResize(resize, 'despesa-1', 'parcela-1', 20000);
    expect(prisma.payrollItem.update).toHaveBeenCalledWith({
      where: { id: 'vale' },
      data: { amount: 20000 },
    });
    expect(prisma.payable.update).toHaveBeenCalledWith({
      where: { id: 'despesa-1' },
      data: { totalAmount: 20000, totalValue: 20000 },
    });
    expect(prisma.payableInstallment.update).toHaveBeenCalledWith({
      where: { id: 'parcela-1' },
      data: { amount: 20000 },
    });
    expect(service.updateSalaryExpense).toHaveBeenCalledWith(payroll);
  });
});
