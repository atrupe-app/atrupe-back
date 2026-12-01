import { SalesGoalService } from './sales-goal.service';

// Hoje é 01/12/2026 (terça), no horário de São Paulo
const NOW = new Date('2026-12-01T15:00:00.000Z');

const build = (data: {
  sales: { sellerId: string; month: string; sold: number }[];
  sellers: { id: string; name: string }[];
  goals?: { employeeId: string; value: number }[];
}) => {
  const prisma = {
    employee: {
      findMany: jest
        .fn()
        .mockImplementation(({ where }) =>
          Promise.resolve(
            where.id?.in
              ? [{ id: 'antigo', name: 'Antigo' }].filter((row) =>
                  where.id.in.includes(row.id),
                )
              : where.id
                ? data.sellers.filter((row) => row.id === where.id)
                : data.sellers,
          ),
        ),
      count: jest.fn(),
    },
    salesGoal: {
      findMany: jest.fn().mockResolvedValue(data.goals ?? []),
      upsert: jest.fn().mockReturnValue('upsert'),
      deleteMany: jest.fn().mockReturnValue('delete'),
    },
    productionCalendar: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn().mockResolvedValue([]),
  };
  const reports = {
    getDailySales: jest.fn().mockResolvedValue(new Map([['2026-12-01', 2800]])),
    getMonthlySalesBySeller: jest
      .fn()
      .mockImplementation((_company, range) =>
        Promise.resolve(
          data.sales.filter(
            (row) => !range.sellerId || row.sellerId === range.sellerId,
          ),
        ),
      ),
  };
  return {
    prisma,
    reports,
    service: new SalesGoalService(prisma as any, reports as any),
  };
};

describe('SalesGoalService', () => {
  beforeEach(() => jest.useFakeTimers().setSystemTime(NOW));
  afterEach(() => jest.useRealTimers());

  const sellers = [
    { id: 'ana', name: 'Ana' },
    { id: 'beto', name: 'Beto' },
    { id: 'caio', name: 'Caio' },
  ];
  const sales = [
    // Ana: meta definida
    { sellerId: 'ana', month: '2026-12', sold: 2000 },
    { sellerId: 'ana', month: '2026-11', sold: 50000 },
    // Beto: sem meta, dois meses de histórico: vale o melhor
    { sellerId: 'beto', month: '2026-10', sold: 4600 },
    { sellerId: 'beto', month: '2026-11', sold: 2300 },
    { sellerId: 'beto', month: '2026-12', sold: 100 },
    // Caio: começou agora
    { sellerId: 'caio', month: '2026-12', sold: 700 },
  ];

  it('a equipe: meta definida, melhor mês e quem começou agora', async () => {
    const { service } = build({
      sales,
      sellers,
      goals: [{ employeeId: 'ana', value: 23000 }],
    });
    const result = await service.ofMonth('empresa', {});

    expect(result.month).toBe('2026-12');
    expect(result.scope).toBe('COMPANY');
    expect(result.pace[0]).toEqual({
      date: '2026-12-01',
      share: 0.0435,
      sold: 2800,
    });
    expect(result.pace[1].sold).toBeNull();
    expect(result.businessDays).toEqual({
      total: 23,
      elapsed: 1,
      remaining: 22,
    });

    const [ana, beto, caio] = result.sellers;
    expect(ana).toMatchObject({
      source: 'DEFINED',
      goal: 23000,
      dailyGoal: 1000,
      expected: 1000,
      sold: 2000,
      ahead: 1000,
    });
    expect(beto).toMatchObject({
      source: 'BEST_MONTH',
      baseMonth: '2026-10',
      goal: 4600,
      expected: 200,
      ahead: -100,
    });
    expect(caio).toMatchObject({ source: 'NONE', goal: null, sold: 700 });

    // A meta da empresa é a soma; o vendido conta todo mundo
    expect(result.company).toMatchObject({
      goal: 27600,
      sold: 2800,
      expected: 1200,
      ahead: 1600,
      sellersByResult: 1,
      sellersWithoutGoal: 1,
    });
  });

  it('o vendedor fixado recebe só a meta dele', async () => {
    const { service, reports, prisma } = build({ sales, sellers });
    const result = await service.ofMonth('empresa', { sellerId: 'beto' });

    expect(result.scope).toBe('SELLER');
    expect(result.sellers.map((row) => row.employeeId)).toEqual(['beto']);
    expect(result.company.goal).toBe(4600);
    expect(reports.getMonthlySalesBySeller.mock.calls[0][1].sellerId).toBe(
      'beto',
    );
    expect(prisma.salesGoal.findMany.mock.calls[0][0].where.employeeId).toBe(
      'beto',
    );
  });

  it('quem vendeu no mês e saiu da lista de vendedores continua contando', async () => {
    const { service } = build({
      sales: [{ sellerId: 'antigo', month: '2026-12', sold: 900 }],
      sellers: [{ id: 'ana', name: 'Ana' }],
    });
    const result = await service.ofMonth('empresa', {});
    expect(result.sellers.map((row) => row.name)).toEqual(['Ana', 'Antigo']);
    expect(result.company.sold).toBe(900);
  });

  it('grava a meta e tira com zero; recusa vendedor de outra empresa', async () => {
    const { service, prisma } = build({ sales: [], sellers });
    prisma.employee.count.mockResolvedValue(2);
    await service.update('empresa', 'usuario', {
      goals: [
        { employeeId: 'ana', value: 15000 },
        { employeeId: 'beto', value: 0 },
      ],
    });
    expect(prisma.salesGoal.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { employeeId: 'ana' },
        update: { value: 15000, updatedById: 'usuario' },
      }),
    );
    expect(prisma.salesGoal.deleteMany).toHaveBeenCalledWith({
      where: { companyId: 'empresa', employeeId: 'beto' },
    });

    prisma.employee.count.mockResolvedValue(1);
    await expect(
      service.update('empresa', 'usuario', {
        goals: [
          { employeeId: 'ana', value: 1 },
          { employeeId: 'de-outra', value: 1 },
        ],
      }),
    ).rejects.toThrow('Vendedor não encontrado na empresa');
  });
});
