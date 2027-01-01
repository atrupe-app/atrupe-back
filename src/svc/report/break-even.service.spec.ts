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

  // O modelo do relatório de custos do legado no Resultado por setor (Maicol,
  // 01/01/2027): o custo de cada setor, o administrativo recebido e o ponto
  // de equilíbrio pelas vendas do setor
  describe('bySector', () => {
    const sectorCosts = {
      administrativeCost: 1_000_000,
      distributedCost: 800_000,
      isDistributing: true,
      sectors: [
        {
          id: 'adm',
          name: 'Administração',
          nature: 'ADMINISTRATIVE',
          labor: 600_000,
          assets: null,
          depreciation: null,
          other: 400_000,
          ownCost: 1_000_000,
          percentage: 0,
          receivedCost: null,
          totalCost: 1_000_000,
        },
        {
          id: 'imp',
          name: 'Impressão',
          nature: 'PRODUCTIVE',
          labor: 700_000,
          assets: 20_000,
          depreciation: 10_000,
          other: null,
          ownCost: 730_000,
          percentage: 80,
          receivedCost: 800_000,
          totalCost: 1_530_000,
        },
        // Sem custo e sem venda: não entra
        {
          id: 'vazio',
          name: 'Serigrafia',
          nature: 'PRODUCTIVE',
          labor: null,
          assets: null,
          depreciation: null,
          other: null,
          ownCost: null,
          percentage: 0,
          receivedCost: null,
          totalCost: null,
        },
        // Vendeu sem ter custo lançado: entra, sem ponto para calcular
        {
          id: 'cri',
          name: 'Criação',
          nature: 'PRODUCTIVE',
          labor: null,
          assets: null,
          depreciation: null,
          other: null,
          ownCost: null,
          percentage: 0,
          receivedCost: null,
          totalCost: null,
        },
      ],
    };
    const makeSectors = () => {
      const reports = {
        getSectorResults: jest.fn().mockResolvedValue({
          sectors: [
            // R$ 14.000 vendidos: R$ 10.000 pelo trabalho do setor, R$ 3.500
            // de material e R$ 500 de terceirizado
            {
              id: 'imp',
              value: 1_400_000,
              work: { value: 1_000_000, cost: 400_000 },
              material: { value: 350_000, cost: 200_000 },
              outsourced: { value: 50_000, cost: 30_000 },
            },
            {
              id: 'cri',
              value: 50_000,
              work: { value: 50_000, cost: 0 },
              material: { value: 0, cost: 0 },
              outsourced: { value: 0, cost: 0 },
            },
          ],
          // Com uma venda de R$ 100 sem setor, que não está nas linhas
          generalTotal: 1_460_000,
          generalMaterial: { value: 350_000, cost: 200_000 },
          generalOutsourced: { value: 50_000, cost: 30_000 },
        }),
      };
      const service = new BreakEvenService(
        reports as any,
        {
          load: jest.fn().mockResolvedValue({
            referenceMonth: '2026-11',
            costs: sectorCosts,
          }),
        } as any,
        {
          chargesOf: jest.fn().mockResolvedValue({
            taxation: 100,
            commission: 0,
            financialCost: 0,
          }),
        } as any,
      );
      return { service, reports };
    };

    it('custo de cada setor, rateio recebido e quanto precisa vender', async () => {
      const { service, reports } = makeSectors();
      const result = await service.bySector('c1', {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        sellerId: 'v1',
      });

      // As vendas do setor são da empresa inteira, só com o período
      expect(reports.getSectorResults).toHaveBeenCalledWith(
        'c1',
        { startDate: '2026-11-01', endDate: '2026-11-30' },
        { withCost: true },
      );
      expect(result).toMatchObject({
        referenceMonth: '2026-11',
        months: 1,
        chargesPercent: 10,
        isDistributing: true,
      });
      expect(result.sectors.map((sector) => sector.name)).toEqual([
        'Administração',
        'Impressão',
        'Criação',
      ]);

      // Como no legado: custo total ÷ 0,90 com 10% de encargos
      const impressao = result.sectors[1];
      expect(impressao).toMatchObject({
        labor: 700_000,
        assets: 20_000,
        depreciation: 10_000,
        other: null,
        ownCost: 730_000,
        percentage: 80,
        receivedCost: 800_000,
        totalCost: 1_530_000,
        // O ponto compara com o que o setor cobrou pelo próprio trabalho: o
        // material e o terceirizado ficam à parte
        sold: 1_000_000,
        soldTotal: 1_400_000,
        work: { value: 1_000_000, cost: 400_000 },
        material: { value: 350_000, cost: 200_000 },
        outsourced: { value: 50_000, cost: 30_000 },
      });
      expect(impressao.breakEven).toMatchObject({
        status: 'OK',
        periodRequired: 1_700_000,
        missing: 700_000,
      });
    });

    it('a empresa inteira: custo do mês, o vendido e o custo do material e do terceirizado', async () => {
      const { service } = makeSectors();
      const result = await service.bySector('c1', {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      });

      expect(result.company).toEqual({
        // O produtivo (R$ 7.300) mais o administrativo (R$ 10.000): o mesmo
        // custo do ponto de equilíbrio da empresa
        fixedCost: 1_730_000,
        // Tudo o que foi vendido, com a venda sem setor
        sold: 1_460_000,
        materialCost: 200_000,
        outsourcedCost: 30_000,
      });
    });

    it('o setor administrativo não tem ponto; o sem custo diz que falta o custo', async () => {
      const { service } = makeSectors();
      const result = await service.bySector('c1', {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      });

      expect(result.sectors[0]).toMatchObject({
        nature: 'ADMINISTRATIVE',
        sold: 0,
        breakEven: null,
      });
      expect(result.sectors[2]).toMatchObject({
        name: 'Criação',
        sold: 50_000,
        breakEven: { status: 'NO_COSTS', periodRequired: null },
      });
    });
  });
});
