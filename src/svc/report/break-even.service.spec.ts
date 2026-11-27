import { BreakEvenService } from './break-even.service';

describe('BreakEvenService', () => {
  const costs = {
    administrativeCost: 1_000_000,
    distributedCost: 0,
    isDistributing: false,
    sectors: [
      {
        id: 's1',
        name: 'Impressão',
        nature: 'PRODUCTIVE',
        ownCost: 3_000_000,
        other: null,
        labor: 3_000_000,
        assets: null,
        depreciation: null,
      },
    ],
  };
  const make = () => {
    const reports = {
      getSalesReportSummary: jest
        .fn()
        .mockResolvedValue({ approvedTotal: 2_500_000 }),
    };
    const snapshots = {
      load: jest.fn().mockResolvedValue({ referenceMonth: '2026-11', costs }),
    };
    const pricing = {
      chargesOf: jest.fn().mockResolvedValue({
        taxation: 100,
        commission: 50,
        financialCost: 30,
      }),
    };
    const service = new BreakEvenService(
      reports as any,
      snapshots as any,
      pricing as any,
    );
    return { service, reports };
  };

  it('custo do mês da Base de custos, encargos da Precificação e vendas da empresa inteira', async () => {
    const { service, reports } = make();
    const result = await service.ofCompany('c1', {
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      sellerId: 'v1',
      clientId: 'k1',
    });
    // O vendido é da empresa: o filtro de vendedor e cliente não vai junto
    expect(reports.getSalesReportSummary).toHaveBeenCalledWith('c1', {
      startDate: '2026-11-01',
      endDate: '2026-11-30',
    });
    expect(result).toMatchObject({
      status: 'OK',
      referenceMonth: '2026-11',
      fixedCost: 4_000_000,
      chargesPercent: 18,
      monthlyRequired: 4_878_049,
      periodRequired: 4_878_049,
      sold: 2_500_000,
      missing: 2_378_049,
      months: 1,
    });
  });

  it('sem período, vale o mês corrente', async () => {
    const { service, reports } = make();
    const result = await service.ofCompany('c1', {});
    const args = reports.getSalesReportSummary.mock.calls[0][1];
    expect(args.startDate).toMatch(/^\d{4}-\d{2}-01$/);
    expect(result.months).toBe(1);
  });
});
