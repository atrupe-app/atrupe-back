import { calendarDayWhere } from '../../core/financial/utils/calendar-day';
import { DashboardService } from './dashboard.service';

/**
 * O bloco financeiro do painel conta o dia pela regra de `calendar-day.ts`
 * (31/12/2026): a baixa feita depois das 21h é gravada com a hora, e no
 * relógio do servidor já é o dia seguinte.
 */
describe('painel: o dia vira à meia-noite de Brasília', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-15T15:00:00Z'));
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  const row = (overrides: Record<string, unknown>) => ({
    dueDate: new Date('2026-12-10T00:00:00.000Z'),
    paidDate: null,
    amount: 100,
    additionalFee: 0,
    paidAmount: null,
    status: 'PENDING',
    paymentCondition: null,
    receivable: { description: 'Venda', clientId: 'cli-1', client: null },
    payable: {
      description: 'Conta',
      supplierId: 'for-1',
      employeeId: null,
      supplier: null,
      employee: null,
      nature: { description: 'Aluguel' },
    },
    ...overrides,
  });

  const build = (receivables: any[], payables: any[]) => {
    const prisma: any = {
      receivableInstallment: {
        findMany: jest.fn().mockResolvedValue(receivables),
      },
      payableInstallment: { findMany: jest.fn().mockResolvedValue(payables) },
    };
    return { service: new DashboardService(prisma), prisma };
  };
  const december = { startDate: '2026-12-01', endDate: '2026-12-31' };

  it('a consulta do pago no período usa os dias de calendário', async () => {
    const { service, prisma } = build([], []);
    await service.finance('c1', december);
    const paid = calendarDayWhere('paidDate', {
      start: '2026-12-01',
      end: '2026-12-31',
    });
    expect(
      prisma.receivableInstallment.findMany.mock.calls[0][0].where.OR,
    ).toContainEqual(paid);
    expect(
      prisma.payableInstallment.findMany.mock.calls[0][0].where.OR,
    ).toContainEqual(paid);
  });

  it('a baixa das 21h30 conta no dia em que foi feita', async () => {
    const { service } = build(
      [
        // Recebida às 21h30 do dia 31/12: é de dezembro
        row({
          status: 'PAID',
          paidAmount: 40,
          paidDate: new Date('2027-01-01T00:30:00.000Z'),
        }),
        // Recebida às 21h30 do dia 30/11: é de novembro
        row({
          status: 'PAID',
          paidAmount: 70,
          paidDate: new Date('2026-12-01T00:30:00.000Z'),
        }),
      ],
      [
        row({
          status: 'PAID',
          paidAmount: 300,
          paidDate: new Date('2027-01-01T00:30:00.000Z'),
        }),
        row({
          status: 'PAID',
          paidAmount: 900,
          paidDate: new Date('2026-12-01T00:30:00.000Z'),
        }),
      ],
    );

    const result = await service.finance('c1', december);

    expect(result.receivables.paid).toMatchObject({ amount: 40, count: 1 });
    expect(result.payables.paid).toMatchObject({ amount: 300, count: 1 });
    expect(result.expensesByNature).toEqual([{ name: 'Aluguel', amount: 300 }]);
  });
});
