import { NotFoundException } from '@nestjs/common';
import { ScheduledExpenseService } from './scheduled-expense.service';

/**
 * A forma de pagamento da despesa fixa (15/12/2026): fica no cadastro, e o
 * lançamento nasce com ela. A informada no lançamento vale no lugar.
 */
describe('Despesa fixa: forma de pagamento', () => {
  let prisma: any;
  let service: ScheduledExpenseService;
  const found = () => ({ count: jest.fn().mockResolvedValue(1) });

  beforeEach(() => {
    prisma = {
      supplier: found(),
      employee: found(),
      client: found(),
      nature: found(),
      subCategory: found(),
      bankAccount: {
        ...found(),
        findFirst: jest.fn().mockResolvedValue({ id: 'conta-1' }),
      },
      paymentCondition: found(),
      scheduledExpense: {
        create: jest.fn().mockResolvedValue({ id: 'df-1' }),
        update: jest.fn().mockResolvedValue({ id: 'df-1' }),
        findFirst: jest.fn(),
        findUnique: jest.fn(),
      },
      payable: { create: jest.fn().mockResolvedValue({ id: 'titulo-1' }) },
      payableInstallment: {
        create: jest.fn().mockResolvedValue({ id: 'parcela-1' }),
      },
    };
    service = new ScheduledExpenseService(prisma);
    jest.spyOn(service, 'findOne').mockResolvedValue({
      id: 'df-1',
      description: 'Aluguel',
      amount: 150000,
      dueDay: 10,
      supplierId: null,
      categoryId: null,
      subCategoryId: null,
      paymentConditionId: 'forma-do-cadastro',
    } as any);
  });

  const base = { amount: 150000, dueDay: 10, recurringType: 'MONTHLY' } as any;

  it('o cadastro guarda a forma de pagamento', async () => {
    await service.create({ ...base, paymentConditionId: 'forma-1' }, 'emp-a');
    expect(prisma.paymentCondition.count).toHaveBeenCalledWith({
      where: { id: { in: ['forma-1'] }, companyId: 'emp-a' },
    });
    expect(prisma.scheduledExpense.create.mock.calls[0][0].data).toMatchObject({
      paymentConditionId: 'forma-1',
    });
  });

  it('forma de pagamento de outra empresa é recusada no cadastro', async () => {
    prisma.paymentCondition.count.mockResolvedValueOnce(0);
    await expect(
      service.create({ ...base, paymentConditionId: 'de-outra' }, 'emp-a'),
    ).rejects.toThrow(NotFoundException);
    expect(prisma.scheduledExpense.create).not.toHaveBeenCalled();
  });

  it('o lançamento nasce com a forma do cadastro', async () => {
    await service.launchScheduledExpenses(
      { scheduledExpenseIds: ['df-1'] } as any,
      'emp-a',
    );
    expect(
      prisma.payableInstallment.create.mock.calls[0][0].data,
    ).toMatchObject({ paymentConditionId: 'forma-do-cadastro' });
  });

  it('a forma informada no lançamento vale no lugar da do cadastro', async () => {
    await service.launchScheduledExpenses(
      {
        scheduledExpenseIds: ['df-1'],
        paymentConditionId: 'forma-do-lancamento',
      } as any,
      'emp-a',
    );
    expect(
      prisma.payableInstallment.create.mock.calls[0][0].data,
    ).toMatchObject({ paymentConditionId: 'forma-do-lancamento' });
  });

  it('despesa fixa antiga, sem forma, lança sem forma', async () => {
    (service.findOne as jest.Mock).mockResolvedValue({
      id: 'df-1',
      amount: 1000,
      dueDay: 5,
      paymentConditionId: null,
    });
    await service.launchScheduledExpenses(
      { scheduledExpenseIds: ['df-1'] } as any,
      'emp-a',
    );
    expect(
      prisma.payableInstallment.create.mock.calls[0][0].data,
    ).toMatchObject({ paymentConditionId: null });
  });
});
