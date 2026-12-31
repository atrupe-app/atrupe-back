import { commissionPercentOf, ReportService } from './report.service';

/**
 * Os totais dos relatórios conferidos com dados de exemplo (revisão de
 * 31/12/2026, por reclamação de cliente: os números não batiam). O banco é
 * uma lista em memória que aplica o filtro de cada consulta, para o teste
 * pegar o que o filtro deixa passar, e não só o que a consulta pede.
 */

const OPERATORS = ['not', 'in', 'gte', 'lte', 'gt', 'lt', 'equals', 'mode'];

function passes(value: any, condition: any): boolean {
  if (condition instanceof Date) {
    return value instanceof Date && value.getTime() === condition.getTime();
  }
  if (condition === null || typeof condition !== 'object') {
    return value === condition;
  }
  const keys = Object.keys(condition);
  if (keys.length && keys.every((key) => OPERATORS.includes(key))) {
    return keys.every((key) => {
      const expected = condition[key];
      if (key === 'mode') return true;
      if (key === 'not') return !passes(value, expected);
      if (key === 'in') return expected.includes(value);
      if (key === 'equals') return value === expected;
      if (value === null || value === undefined) return false;
      if (key === 'gte') return value >= expected;
      if (key === 'lte') return value <= expected;
      if (key === 'gt') return value > expected;
      return value < expected;
    });
  }
  // Filtro de relação: o registro ligado precisa passar
  if (value === null || value === undefined) return false;
  return matches(value, condition);
}

function matches(row: any, where: any): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, condition]) => {
    if (condition === undefined) return true;
    if (key === 'OR') return (condition as any[]).some((c) => matches(row, c));
    if (key === 'AND') {
      return (condition as any[]).every((c) => matches(row, c));
    }
    return passes(row?.[key], condition);
  });
}

const table = (rows: any[]) => ({
  findMany: jest.fn((args: any = {}) =>
    Promise.resolve(rows.filter((row) => matches(row, args.where))),
  ),
  count: jest.fn((args: any = {}) =>
    Promise.resolve(rows.filter((row) => matches(row, args.where)).length),
  ),
});

const at = (value: string) => new Date(value);

describe('totais dos relatórios com dados de exemplo (31/12/2026)', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(at('2026-12-15T15:00:00Z'));
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  const title = (overrides: Record<string, unknown> = {}) => ({
    companyId: 'c1',
    status: 'PENDING',
    clientId: 'cli-1',
    financialType: 'MAIN',
    referenceDate: at('2026-12-01T12:00:00Z'),
    description: 'Venda',
    client: { id: 'cli-1', name: 'Cliente' },
    ...overrides,
  });
  const installment = (
    id: string,
    amount: number,
    due: string,
    overrides: Record<string, unknown> = {},
  ) => ({
    id,
    amount,
    additionalFee: 0,
    paidAmount: null,
    status: 'PENDING',
    dueDate: at(`${due}T03:00:00Z`),
    paidDate: null,
    provisionDate: null,
    installmentNumber: 1,
    receivable: title(),
    ...overrides,
  });

  // Dezembro da empresa c1. O certo: recebido 180; a receber 190; nada
  // vencido (a parcela de 150 foi cancelada com a O.S.)
  const receivables = [
    installment('paga-dia-10', 100, '2026-12-10', {
      status: 'PAID',
      paidAmount: 100,
      paidDate: at('2026-12-10T15:00:00Z'),
    }),
    installment('aberta-dia-20', 80, '2026-12-20'),
    // A O.S. cancelada com parte recebida: o título segue ativo, a parcela
    // que faltava é cancelada
    installment('sinal-recebido', 50, '2026-12-05', {
      status: 'PAID',
      paidAmount: 50,
      paidDate: at('2026-12-05T15:00:00Z'),
      receivable: title({ status: 'PAID' }),
    }),
    installment('cancelada-dia-12', 150, '2026-12-12', {
      status: 'CANCELED',
      receivable: title({ status: 'PAID' }),
    }),
    // O último dia do período
    installment('aberta-dia-31', 110, '2026-12-31'),
    installment('paga-dia-31', 30, '2026-12-31', {
      status: 'PAID',
      paidAmount: 30,
      paidDate: at('2026-12-31T15:00:00Z'),
    }),
    // Outra empresa, com emissão no mesmo mês
    installment('de-outra-empresa', 999, '2026-12-15', {
      receivable: title({ companyId: 'c2' }),
    }),
  ];

  const build = (orders: any[] = []) => {
    const prisma: any = {
      receivableInstallment: table(receivables),
      payableInstallment: table([]),
      order: table(orders),
      quotationProduct: table([]),
      companySector: { findMany: jest.fn().mockResolvedValue([]) },
      company: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ name: 'Empresa', address: [] }),
      },
    };
    const service = new ReportService(
      prisma,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    return { service, prisma };
  };
  const december = { startDate: '2026-12-01', endDate: '2026-12-31' };

  it('relatório financeiro: a parcela cancelada de um título ativo não é vencida nem a receber', async () => {
    const { service } = build();
    const summary = await service.getFinancialSummary('c1', december as any);
    expect(summary).toMatchObject({
      received: 180,
      overdue: 0,
      toReceive: 190,
    });
  });

  it('projeção de caixa: soma o último dia do período e deixa a parcela cancelada de fora', async () => {
    const { service } = build();
    const summary = await service.getCashFlowSummary('c1', december as any);
    // 100 + 80 + 50 + 110 + 30; sem os 150 cancelados
    expect(summary.expectedRevenue).toBe(370);
  });

  it('DFC: o recebido no último dia entra no realizado, e a competência não conta a cancelada', async () => {
    const { service } = build();
    const realized = await service.getDfcSummary('c1', {
      ...december,
      regime: 'realizado',
    } as any);
    expect(realized.totalRevenue).toBe(180);
    const accrual = await service.getDfcSummary('c1', {
      ...december,
      regime: 'competencia',
    } as any);
    expect(accrual.totalRevenue).toBe(370);
  });

  it('relatório avançado por data de emissão: só os títulos da empresa', async () => {
    const { service, prisma } = build();
    await service.getAdvancedFinancialPdfData('c1', {
      ...december,
      tab: 'receitas',
      periodType: 'emission',
    } as any);
    const call = prisma.receivableInstallment.findMany.mock;
    // O filtro da data de emissão entra junto com o da empresa: antes ele
    // trocava o filtro do título inteiro e a consulta trazia todas as empresas
    expect(call.calls[0][0].where.receivable).toMatchObject({
      companyId: 'c1',
      referenceDate: expect.any(Object),
    });
    const rows = await call.results[0].value;
    expect(rows.map((row: any) => row.id)).not.toContain('de-outra-empresa');
    expect(rows.map((row: any) => row.id)).not.toContain('cancelada-dia-12');
    expect(rows).toHaveLength(5);
  });

  describe('comissões e vendas', () => {
    const order = (
      id: string,
      approvedAt: string,
      overrides: Record<string, unknown> = {},
      quotation: Record<string, unknown> = {},
    ) => ({
      id,
      status: 'IN_PRODUCTION',
      sellerCommissionPercent: null,
      deliverySchedule: null,
      quotation: {
        id: `q-${id}`,
        companyId: 'c1',
        clientId: 'cli-1',
        sellerId: 'vend-1',
        quotationNumber: 10,
        description: 'Fachada',
        approvedAt: at(approvedAt),
        dueDate: null,
        totalValue: 1000,
        deliveryInfo: { value: null, estimatedDate: null, clientAddress: null },
        quotationPayment: {
          discountTotal: 100,
          downPaymentAdditionalFee: 0,
          commission: null,
          quotationInstallment: [],
        },
        client: { id: 'cli-1', name: 'Cliente', address: [] },
        seller: {
          id: 'vend-1',
          name: 'Vendedor',
          sellerProfile: { commission: 5 },
        },
        series: { code: 'VD' },
        receivable: [],
        ...quotation,
      },
      ...overrides,
    });

    const orders = [
      // Vendida no último dia do mês, às 10h de Brasília, com 4% guardados
      order('do-dia-31', '2026-12-31T13:00:00Z', {
        sellerCommissionPercent: 4,
      }),
      order('cancelada', '2026-12-10T13:00:00Z', { status: 'CANCELED' }),
      // 30/11 às 22h de Brasília: é de novembro
      order('de-novembro', '2026-12-01T01:00:00Z'),
    ];

    it('comissões pelo vendido: o último dia entra, a cancelada e a de novembro não; a base é o valor com o desconto e o percentual é o da venda', async () => {
      const { service } = build(orders);
      const summary = await service.getCommissionSummary('c1', {
        ...december,
        commissionType: 'sold_value',
      } as any);
      expect(summary.salesCount).toBe(1);
      // 1.000 de itens − 100 de desconto
      expect(summary.salesTotal).toBe(900);
      // 4% guardados na venda, e não os 5% de hoje do perfil
      expect(summary.commissionTotal).toBeCloseTo(36);

      const tableData: any = await service.getCommissionTable('c1', {
        ...december,
        commissionType: 'sold_value',
        groupBy: 'none',
      } as any);
      expect(tableData.records).toHaveLength(1);
      expect(tableData.records[0]).toMatchObject({
        id: 'q-do-dia-31',
        saleValue: 900,
        percentage: 4,
      });
    });

    it('a venda sem percentual guardado usa o do perfil do vendedor', () => {
      expect(commissionPercentOf({ sellerCommissionPercent: null }, 5)).toBe(5);
      expect(commissionPercentOf({ sellerCommissionPercent: 0 }, 5)).toBe(0);
      expect(commissionPercentOf(null, undefined)).toBe(0);
    });

    it('relatório de vendas: a comissão do card usa o percentual guardado na venda', async () => {
      const { service, prisma } = build(orders);
      prisma.quotation = table([]);
      const summary: any = await service.getSalesReportSummary(
        'c1',
        december as any,
      );
      expect(summary.approvedTotal).toBe(900);
      expect(summary.commission).toBeCloseTo(36);
    });

    it('tabela de vendas: a cancelada aparece na lista, mas fica fora da quantidade e dos totais', async () => {
      const { service } = build(orders);
      const result: any = await service.getSalesTableData('c1', {
        ...december,
        groupBy: 'client',
      } as any);
      expect(result.totalCount).toBe(1);
      expect(result.totalValue).toBe(900);
      expect(result.groups[0]).toMatchObject({ count: 1, total: 900 });
      expect(
        result.groups[0].records.map((record: any) => record.phase),
      ).toContain('cancelada');

      const flat: any = await service.getSalesTableData('c1', {
        ...december,
        groupBy: 'none',
      } as any);
      expect(flat.totalValue).toBe(900);
      expect(flat.totalCount).toBe(1);
      // A paginação segue pelas linhas mostradas, com a cancelada
      expect(flat.pagination.totalRecords).toBe(2);
    });

    it('resultado por setor: só a venda que não foi cancelada', async () => {
      const { service, prisma } = build(orders);
      await service.getSectorResults('c1', december as any);
      expect(
        prisma.quotationProduct.findMany.mock.calls[0][0].where.quotation.order,
      ).toEqual({ status: { not: 'CANCELED' } });
    });
  });
});
