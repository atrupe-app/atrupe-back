import { calendarDayWhere } from '../../core/financial/utils/calendar-day';
import { commissionPercentOf, ReportService } from './report.service';

/**
 * Os totais dos relatórios conferidos com dados de exemplo (revisão de
 * 31/12/2026, por reclamação de cliente: os números não batiam). O banco é
 * uma lista em memória que aplica o filtro de cada consulta, para o teste
 * pegar o que o filtro deixa passar, e não só o que a consulta pede.
 */

const OPERATORS = [
  'not',
  'in',
  'notIn',
  'gte',
  'lte',
  'gt',
  'lt',
  'equals',
  'mode',
];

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
      if (key === 'notIn') return !expected.includes(value);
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
    if (key === 'NOT') return !matches(row, condition);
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

/**
 * A ordem que o banco devolve: pelas colunas pedidas, com o vazio valendo
 * mais que qualquer valor. No empate as linhas ficam como estiverem
 * guardadas, e essa ordem o banco não garante.
 */
function databaseOrder(orderBy: any) {
  const keys = [orderBy ?? []].flat().map((entry) => {
    const path: string[] = [];
    let value: any = entry;
    while (value && typeof value === 'object') {
      const [key, next] = Object.entries(value)[0];
      path.push(key);
      value = next;
    }
    return { path, sign: value === 'desc' ? -1 : 1 };
  });
  const read = (row: any, path: string[]) => {
    const value = path.reduce((current, key) => current?.[key], row) ?? null;
    return value instanceof Date ? value.getTime() : value;
  };
  return (a: any, b: any) => {
    for (const { path, sign } of keys) {
      const left = read(a, path);
      const right = read(b, path);
      if (left === right) continue;
      if (left === null || right === null) return left === null ? sign : -sign;
      return left < right ? -sign : sign;
    }
    return 0;
  };
}

/** Como `table`, e ainda ordena e corta a página como o banco. */
const orderedTable = (rows: any[]) => ({
  findMany: jest.fn((args: any = {}) => {
    const found = rows
      .filter((row) => matches(row, args.where))
      .sort(databaseOrder(args.orderBy));
    const start = args.skip ?? 0;
    return Promise.resolve(
      found.slice(
        start,
        args.take === undefined ? undefined : start + args.take,
      ),
    );
  }),
  count: jest.fn((args: any = {}) =>
    Promise.resolve(rows.filter((row) => matches(row, args.where)).length),
  ),
});

/** A mesma tabela guardada pelo banco em três ordens diferentes. */
const storedInThreeOrders = <T>(rows: T[]): T[][] => [
  rows,
  [...rows].reverse(),
  [rows[2], rows[0], rows[4], rows[1], rows[3]],
];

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

  const build = (orders: any[] = [], rows: any[] = receivables) => {
    const prisma: any = {
      receivableInstallment: table(rows),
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
      ...calendarDayWhere('referenceDate', {
        start: '2026-12-01',
        end: '2026-12-31',
      }),
    });
    const rows = await call.results[0].value;
    expect(rows.map((row: any) => row.id)).not.toContain('de-outra-empresa');
    expect(rows.map((row: any) => row.id)).not.toContain('cancelada-dia-12');
    expect(rows).toHaveLength(5);
  });

  /**
   * O dia vira à meia-noite de Brasília, e não às 21h (item 7 da revisão):
   * a baixa feita à noite é gravada com a hora, e no relógio do servidor já
   * é o dia seguinte. O vencimento é gravado sem hora (meia-noite UTC).
   */
  describe('o dia vira à meia-noite de Brasília', () => {
    const pure = (day: string) => at(`${day}T00:00:00.000Z`);
    const night = [
      // Baixa às 21h30 do dia 31/12: é de dezembro
      installment('paga-21h30-dia-31', 40, '2026-12-31', {
        dueDate: pure('2026-12-31'),
        status: 'PAID',
        paidAmount: 40,
        paidDate: at('2027-01-01T00:30:00.000Z'),
      }),
      // Baixa às 21h30 do dia 30/11: é de novembro
      installment('paga-21h30-dia-30-nov', 70, '2026-11-30', {
        dueDate: pure('2026-11-30'),
        status: 'PAID',
        paidAmount: 70,
        paidDate: at('2026-12-01T00:30:00.000Z'),
      }),
      // Vencimentos sem hora nas duas pontas do mês
      installment('vence-dia-1', 25, '2026-12-01', {
        dueDate: pure('2026-12-01'),
      }),
      installment('vence-dia-1-de-janeiro', 500, '2027-01-01', {
        dueDate: pure('2027-01-01'),
      }),
    ];

    it('relatório financeiro: a baixa das 21h30 conta no dia em que foi feita', async () => {
      const { service } = build([], night);
      const summary = await service.getFinancialSummary('c1', december as any);
      expect(summary).toMatchObject({
        received: 40,
        receivedCount: 1,
        overdue: 25,
        toReceive: 0,
      });

      const november = await service.getFinancialSummary('c1', {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      } as any);
      expect(november).toMatchObject({ received: 70, receivedCount: 1 });
    });

    it('relatório financeiro: o gráfico põe a baixa das 21h30 no dia 31', async () => {
      const { service } = build([], night);
      const chart = await service.getFinancialChart('c1', december as any);
      expect(chart.map((point) => point.date)).toEqual([
        '2026-12-01',
        '2026-12-31',
      ]);
      expect(chart[1]).toMatchObject({ label: '31/dez', received: 40 });
    });

    it('relatório financeiro: a lista escreve a data do dia da baixa', async () => {
      const { service } = build([], night);
      const data: any = await service.getFinancialPdfData('c1', {
        ...december,
        groupBy: 'none',
      } as any);
      const records = data.groups.flatMap((group: any) => group.records);
      const paid = records.find(
        (record: any) => record.id === 'paga-21h30-dia-31',
      );
      expect(paid).toMatchObject({
        dueDate: '31/12/2026',
        receivedDate: '31/12/2026',
      });
      expect(records.map((record: any) => record.id)).not.toContain(
        'paga-21h30-dia-30-nov',
      );
    });

    it('a conta que vence hoje não fica vencida às 21h', async () => {
      // 21h30 do dia 15 em Brasília: no relógio do servidor já é dia 16
      jest.setSystemTime(at('2026-12-16T00:30:00.000Z'));
      try {
        const { service } = build(
          [],
          [
            installment('vence-hoje', 60, '2026-12-15', {
              dueDate: pure('2026-12-15'),
            }),
            installment('venceu-ontem', 15, '2026-12-14', {
              dueDate: pure('2026-12-14'),
            }),
          ],
        );
        const summary = await service.getFinancialSummary(
          'c1',
          december as any,
        );
        expect(summary).toMatchObject({ toReceive: 60, overdue: 15 });
      } finally {
        jest.setSystemTime(at('2026-12-15T15:00:00Z'));
      }
    });

    it('projeção de caixa: o vencimento sem hora fica no próprio dia, nas duas pontas', async () => {
      const { service } = build([], night);
      const summary = await service.getCashFlowSummary('c1', december as any);
      // 40 (dia 31) + 25 (dia 1º); sem o dia 30/11 e sem o 1º de janeiro
      expect(summary.expectedRevenue).toBe(65);

      const chart = await service.getCashFlowChart('c1', december as any);
      expect(chart.map((point) => point.date)).toEqual([
        '2026-12-01',
        '2026-12-31',
      ]);
      expect(chart[1].label).toBe('31 dez 26');
    });

    it('DFC realizado: a baixa das 21h30 entra no mês em que foi feita', async () => {
      const { service } = build([], night);
      const filters = { ...december, regime: 'realizado' } as any;
      const summary = await service.getDfcSummary('c1', filters);
      expect(summary.totalRevenue).toBe(40);

      const chart = await service.getDfcCashFlowChart('c1', filters);
      expect(chart).toEqual([
        { month: '2026-12', label: 'Dez 26', positive: 40, negative: 0 },
      ]);
    });
  });

  /**
   * O acréscimo da forma de pagamento faz parte do valor da parcela (item 4
   * da revisão, Maicol em 31/12/2026): a venda de 1.050 vale 1.050 nos
   * relatórios, como já valia nos totais do Fluxo e na conciliação.
   */
  describe('o acréscimo faz parte do valor da parcela', () => {
    // Venda de 1.050: duas parcelas de 500 com 25 de acréscimo cada
    const withFee = [
      installment('paga-dia-10', 500, '2026-12-10', {
        additionalFee: 25,
        status: 'PAID',
        paidAmount: 525,
        paidDate: at('2026-12-10T15:00:00Z'),
      }),
      installment('aberta-dia-20', 500, '2026-12-20', { additionalFee: 25 }),
    ];

    it('relatório financeiro: a receber e recebido com o acréscimo', async () => {
      const { service } = build([], withFee);
      const summary = await service.getFinancialSummary('c1', december as any);
      expect(summary).toMatchObject({ received: 525, toReceive: 525 });

      const table: any = await service.getFinancialPdfData('c1', {
        ...december,
        groupBy: 'none',
      } as any);
      const records = table.groups.flatMap((group: any) => group.records);
      expect(
        records.find((record: any) => record.id === 'aberta-dia-20').value,
      ).toBe(525);
    });

    it('projeção de caixa e DFC: a venda de 1.050 soma 1.050', async () => {
      const { service } = build([], withFee);
      const cash = await service.getCashFlowSummary('c1', december as any);
      expect(cash.expectedRevenue).toBe(1050);

      const accrual = await service.getDfcSummary('c1', {
        ...december,
        regime: 'competencia',
      } as any);
      expect(accrual.totalRevenue).toBe(1050);
    });
  });

  /**
   * O vencido do relatório é o do período; o do painel é tudo o que está
   * vencido (item 10 da revisão, Maicol em 31/12/2026). O relatório passa a
   * dizer quanto há de vencido fora do período, para as duas contas
   * fecharem.
   */
  describe('o vencido fora do período', () => {
    const pure = (day: string) => at(`${day}T00:00:00.000Z`);
    // Hoje é 15/12. O cliente deve 300 de outubro e 200 de dezembro
    const overdue = [
      installment('venceu-em-outubro', 300, '2026-10-10', {
        dueDate: pure('2026-10-10'),
      }),
      installment('venceu-dia-5', 200, '2026-12-05', {
        dueDate: pure('2026-12-05'),
      }),
      // Não contam como vencido de fora: paga, provisionada, cancelada, a
      // vencer e a de outra empresa
      installment('paga-de-outubro', 80, '2026-10-12', {
        dueDate: pure('2026-10-12'),
        status: 'PAID',
        paidAmount: 80,
        paidDate: at('2026-10-12T15:00:00Z'),
      }),
      installment('provisionada-de-outubro', 70, '2026-10-15', {
        dueDate: pure('2026-10-15'),
        status: 'PROVISIONED',
        paidAmount: 70,
        provisionDate: at('2026-10-15T15:00:00Z'),
      }),
      installment('cancelada-de-outubro', 60, '2026-10-18', {
        dueDate: pure('2026-10-18'),
        status: 'CANCELED',
      }),
      installment('vence-em-janeiro', 400, '2027-01-10', {
        dueDate: pure('2027-01-10'),
      }),
      installment('de-outra-empresa', 999, '2026-10-20', {
        dueDate: pure('2026-10-20'),
        receivable: title({ companyId: 'c2' }),
      }),
    ];

    it('dezembro: 200 vencidos no período e mais 300 de fora', async () => {
      const { service } = build([], overdue);
      const summary = await service.getFinancialSummary('c1', december as any);
      expect(summary).toMatchObject({
        overdue: 200,
        overdueCount: 1,
        overdueOutside: 300,
        overdueOutsideCount: 1,
      });
    });

    it('outubro: o que venceu depois do período também é de fora', async () => {
      const { service } = build([], overdue);
      const summary = await service.getFinancialSummary('c1', {
        startDate: '2026-10-01',
        endDate: '2026-10-31',
      } as any);
      expect(summary).toMatchObject({
        overdue: 300,
        overdueOutside: 200,
        overdueOutsideCount: 1,
      });
    });

    it('a conta que vence hoje não é vencida de fora', async () => {
      const { service } = build(
        [],
        [
          installment('vence-hoje', 50, '2026-12-15', {
            dueDate: pure('2026-12-15'),
          }),
        ],
      );
      const summary = await service.getFinancialSummary('c1', {
        startDate: '2026-11-01',
        endDate: '2026-11-30',
      } as any);
      expect(summary).toMatchObject({ overdueOutside: 0 });
    });
  });

  /**
   * As tabelas do relatório financeiro e do fluxo de caixa ordenavam só pela
   * coluna escolhida (vencimento, valor, data do pagamento). Essas colunas
   * se repetem, e a parcela em aberto nem tem data de pagamento: o banco
   * devolvia os empates em qualquer ordem, e ao trocar de página uma linha
   * repetia e outra faltava. Achado de 01/01/2027, com até 141 linhas
   * repetidas em 963.
   */
  describe('as tabelas com páginas trazem cada linha uma vez só', () => {
    const numbers = [31, 7, 112, 18, 4];
    // Cinco parcelas a receber iguais, cada uma de um cliente
    const toReceive = numbers.map((number) =>
      installment(`receber-${number}`, 100, '2026-12-20', {
        receivable: title({
          clientId: `cli-${number}`,
          client: { id: `cli-${number}`, name: 'Cliente' },
        }),
      }),
    );
    // E cinco a pagar iguais, cada uma de um fornecedor
    const toPay = numbers.map((number) => ({
      id: `pagar-${number}`,
      amount: 100,
      additionalFee: 0,
      paidAmount: null,
      status: 'PENDING',
      dueDate: at('2026-12-20T03:00:00Z'),
      paidDate: null,
      provisionDate: null,
      installmentNumber: 1,
      payable: {
        companyId: 'c1',
        status: 'PENDING',
        description: 'Compra',
        supplierId: `forn-${number}`,
        supplier: { id: `forn-${number}`, name: 'Fornecedor' },
        clientId: null,
        client: null,
      },
    }));
    const once = (values: string[]) => [...values].sort();
    const idsOf = (rows: { id: string }[]) => once(rows.map((row) => row.id));
    const keysOf = (result: any) =>
      result.grouped
        ? result.groups.map((group: any) => group.clientId)
        : result.records.map((record: any) => record.id);
    // As três páginas, cada uma pedida com o banco guardando em outra ordem
    const pagesOf = (
      ask: (service: ReportService, page: number) => Promise<any>,
    ) => {
      const receivableOrders = storedInThreeOrders(toReceive);
      const payableOrders = storedInThreeOrders(toPay);
      return Promise.all(
        receivableOrders.map(async (rows, index) => {
          const { service, prisma } = build();
          prisma.receivableInstallment = orderedTable(rows);
          prisma.payableInstallment = orderedTable(payableOrders[index]);
          return keysOf(await ask(service, index + 1));
        }),
      );
    };
    const financial =
      (limit: number, filters: Record<string, unknown>) =>
      (service: ReportService, page: number) =>
        service.getFinancialTable('c1', {
          ...december,
          ...filters,
          page,
          limit,
        } as any);
    const cashFlow =
      (limit: number, filters: Record<string, unknown>) =>
      (service: ReportService, page: number) =>
        service.getCashFlowTable('c1', {
          ...december,
          ...filters,
          page,
          limit,
        } as any);
    const orders = [
      'dueDate',
      'saleDate',
      'receivedDate',
      'valueDesc',
      'valueAsc',
    ];

    it.each(orders)(
      'relatório financeiro, receitas, ordenado por %s',
      async (orderBy) => {
        const pages = await pagesOf(
          financial(2, { tab: 'receitas', groupBy: 'none', orderBy }),
        );
        expect(once(pages.flat())).toEqual(idsOf(toReceive));
      },
    );

    it.each(orders)(
      'relatório financeiro, despesas, ordenado por %s',
      async (orderBy) => {
        const pages = await pagesOf(
          financial(2, { tab: 'despesas', groupBy: 'none', orderBy }),
        );
        expect(once(pages.flat())).toEqual(idsOf(toPay));
      },
    );

    it('relatório financeiro agrupado: cada cliente e cada fornecedor numa página só', async () => {
      const clients = await pagesOf(
        financial(2, { tab: 'receitas', groupBy: 'client' }),
      );
      expect(once(clients.flat())).toEqual(
        once(numbers.map((number) => `cli-${number}`)),
      );
      const suppliers = await pagesOf(
        financial(2, { tab: 'despesas', groupBy: 'client' }),
      );
      expect(once(suppliers.flat())).toEqual(
        once(numbers.map((number) => `forn-${number}`)),
      );
    });

    it.each(['dueDate', 'valueDesc', 'valueAsc', 'clientName'])(
      'fluxo de caixa, ordenado por %s',
      async (orderBy) => {
        // Dez linhas (cinco a receber e cinco a pagar) em páginas de quatro
        const pages = await pagesOf(cashFlow(4, { groupBy: 'none', orderBy }));
        expect(once(pages.flat())).toEqual(
          once([...toReceive, ...toPay].map((row) => row.id)),
        );
      },
    );

    it('fluxo de caixa agrupado por cliente: cada um numa página só', async () => {
      const pages = await pagesOf(cashFlow(4, { groupBy: 'client' }));
      expect(once(pages.flat())).toEqual(
        once(numbers.flatMap((number) => [`cli-${number}`, `forn-${number}`])),
      );
    });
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

    it('comissões ordenadas pela data da venda seguem o calendário: 20/11 vem antes de 02/12', async () => {
      // A data da linha é um texto dd/MM/aaaa: ordenando o texto, 02/12 e
      // 05/12 vinham antes de 20/11 (achado de 01/01/2027)
      const { service } = build([
        order('dia-05-dez', '2026-12-05T13:00:00Z'),
        order('dia-20-nov', '2026-11-20T13:00:00Z'),
        order('dia-02-dez', '2026-12-02T13:00:00Z'),
      ]);
      const tableData: any = await service.getCommissionTable('c1', {
        startDate: '2026-11-01',
        endDate: '2026-12-31',
        commissionType: 'sold_value',
        groupBy: 'none',
        orderBy: 'saleDate',
      } as any);
      expect(tableData.records.map((record: any) => record.saleDate)).toEqual([
        '20/11/2026',
        '02/12/2026',
        '05/12/2026',
      ]);
    });

    /**
     * O banco não garante a ordem em que devolve as vendas, e a tabela só
     * ordenava pela coluna escolhida: as vendas do mesmo dia (ou do mesmo
     * valor) podiam vir em outra ordem na página seguinte, e uma venda
     * repetia enquanto outra faltava (achado de 01/01/2027).
     */
    describe('a ordem da tabela de comissões é sempre a mesma', () => {
      // Cinco vendas no mesmo dia e do mesmo valor
      const sales = [31, 7, 112, 18, 4].map((number) =>
        order(
          `venda-${number}`,
          '2026-12-10T13:00:00Z',
          {},
          { quotationNumber: number },
        ),
      );
      const idsOf = async (rows: any[], filters: Record<string, unknown>) => {
        const { service } = build(rows);
        const tableData: any = await service.getCommissionTable('c1', {
          ...december,
          commissionType: 'sold_value',
          ...filters,
        } as any);
        return (
          tableData.grouped ? tableData.groups[0].records : tableData.records
        ).map((record: any) => record.id);
      };
      // O desempate é o número da venda: 4, 7, 18, 31 e 112
      const inOrder = [
        'q-venda-4',
        'q-venda-7',
        'q-venda-18',
        'q-venda-31',
        'q-venda-112',
      ];
      // O mesmo pedido, com o banco devolvendo em outra ordem a cada vez
      const shuffles = [
        sales,
        [...sales].reverse(),
        [sales[2], sales[0], sales[4], sales[1], sales[3]],
      ];

      it.each(['saleDate', 'receivedDate', 'valueDesc', 'valueAsc'])(
        'ordenada por %s: as três páginas trazem cada venda uma vez só',
        async (orderBy) => {
          const pages = await Promise.all(
            shuffles.map((rows, index) =>
              idsOf(rows, {
                groupBy: 'none',
                orderBy,
                page: index + 1,
                limit: 2,
              }),
            ),
          );
          expect(pages.flat()).toEqual(inOrder);
        },
      );

      it('sem ordem pedida (o PDF), vale a da tela: pela data da venda', async () => {
        const rows = [
          order('dia-12', '2026-12-12T13:00:00Z', {}, { quotationNumber: 1 }),
          ...sales,
          order('dia-03', '2026-12-03T13:00:00Z', {}, { quotationNumber: 99 }),
        ];
        const expected = ['q-dia-03', ...inOrder, 'q-dia-12'];
        expect(await idsOf(rows, { groupBy: 'vendedor', limit: 9999 })).toEqual(
          expected,
        );
        expect(
          await idsOf([...rows].reverse(), {
            groupBy: 'vendedor',
            limit: 9999,
          }),
        ).toEqual(expected);
      });
    });

    /**
     * A tabela de vendas tinha o mesmo defeito: ordenava só pela data de
     * aprovação (ou pelo valor), e as vendas aprovadas no mesmo instante
     * repetiam e faltavam entre as páginas. Achado de 01/01/2027, com 3
     * vendas repetidas e 3 faltando em 283 linhas.
     */
    describe('a tabela de vendas traz cada venda uma vez só', () => {
      // Cinco vendas aprovadas no mesmo instante e do mesmo valor, cada uma
      // de um cliente e de um vendedor
      const sales = [31, 7, 112, 18, 4].map((number) =>
        order(
          `venda-${number}`,
          '2026-12-10T13:00:00Z',
          {},
          {
            quotationNumber: number,
            clientId: `cli-${number}`,
            client: { id: `cli-${number}`, name: 'Cliente', address: [] },
            sellerId: `vend-${number}`,
            seller: { id: `vend-${number}`, name: 'Vendedor' },
          },
        ),
      );
      const pagesOf = (filters: Record<string, unknown>) =>
        Promise.all(
          storedInThreeOrders(sales).map(async (rows, index) => {
            const { service, prisma } = build();
            prisma.order = orderedTable(rows);
            const result: any = await service.getSalesTableData('c1', {
              ...december,
              ...filters,
              page: index + 1,
              limit: 2,
            } as any);
            return result.grouped
              ? result.groups.map(
                  (group: any) => group.clientId ?? group.sellerId,
                )
              : result.records.map((record: any) => record.id);
          }),
        );
      const once = (values: string[]) => [...values].sort();

      it.each(['approvedDate', 'deliveryDate', 'valueDesc', 'valueAsc'])(
        'sem agrupar, ordenada por %s',
        async (orderBy) => {
          const pages = await pagesOf({ groupBy: 'none', orderBy });
          expect(once(pages.flat())).toEqual(
            once(sales.map((sale) => sale.id)),
          );
        },
      );

      it('agrupada por cliente: cada cliente numa página só', async () => {
        const pages = await pagesOf({ groupBy: 'client' });
        expect(once(pages.flat())).toEqual(
          once(sales.map((sale) => sale.quotation.clientId as string)),
        );
      });

      it('agrupada por vendedor: cada vendedor numa página só', async () => {
        const pages = await pagesOf({ groupBy: 'seller' });
        expect(once(pages.flat())).toEqual(
          once(sales.map((sale) => sale.quotation.sellerId as string)),
        );
      });
    });

    /**
     * Conversão e Clientes inativos contavam a venda cancelada como venda e
     * somavam o valor dos itens, sem o desconto: os números não batiam com
     * o resumo de vendas da mesma tela (achado de 01/01/2027).
     */
    describe('a venda cancelada não é venda fechada nem compra', () => {
      const sale = (id: string, overrides: Record<string, unknown> = {}) => ({
        id,
        companyId: 'c1',
        isActive: true,
        status: 'APPROVED',
        clientId: 'cli-1',
        sellerId: 'vend-1',
        createdAt: at('2026-12-02T13:00:00Z'),
        approvedAt: at('2026-12-04T13:00:00Z'),
        totalValue: 1000,
        deliveryInfo: { value: null },
        quotationPayment: {
          discountTotal: 100,
          downPaymentAdditionalFee: 0,
          commission: null,
          quotationInstallment: [],
        },
        order: { status: 'IN_PRODUCTION' },
        contactSource: { id: 'origem-1', name: 'Indicação' },
        seller: { id: 'vend-1', name: 'Vendedor' },
        description: 'Fachada',
        quotationNumber: 7,
        series: { code: 'VD' },
        ...overrides,
      });

      it('conversão: só a venda de pé conta como aprovada, pelo valor com o desconto', async () => {
        const { service, prisma } = build();
        prisma.quotation = table([
          sale('fechada'),
          sale('cancelada', { order: { status: 'CANCELED' } }),
          sale('em-aberto', {
            status: 'PENDING',
            approvedAt: null,
            order: null,
          }),
        ]);
        const result = await service.getConversion('c1', december as any);
        for (const row of [result.byOrigin[0], result.bySeller[0]]) {
          expect(row).toMatchObject({
            quotations: 3,
            approved: 1,
            // 1.000 de itens − 100 de desconto, uma vez só
            value: 900,
            rate: 33.3,
            averageDays: 2,
          });
        }
      });

      it('clientes inativos: a cancelada não conta como compra nem como última compra, e o total leva o desconto', async () => {
        const { service, prisma } = build();
        const sales = [
          sale('de-junho', { approvedAt: at('2026-06-10T13:00:00Z') }),
          sale('de-maio', { approvedAt: at('2026-05-10T13:00:00Z') }),
          // Seria a última compra, mas foi cancelada
          sale('cancelada-de-julho', {
            approvedAt: at('2026-07-20T13:00:00Z'),
            order: { status: 'CANCELED' },
          }),
          // Quem só teve venda cancelada nunca comprou: não entra
          sale('unica-e-cancelada', {
            clientId: 'cli-2',
            approvedAt: at('2026-06-01T13:00:00Z'),
            order: { status: 'CANCELED' },
          }),
        ];
        prisma.quotation = {
          ...table(sales),
          groupBy: jest.fn((args: any) => {
            const rows = sales.filter((row) => matches(row, args.where));
            const clients = [...new Set(rows.map((row) => row.clientId))];
            return Promise.resolve(
              clients.map((clientId) => {
                const own = rows.filter((row) => row.clientId === clientId);
                return {
                  clientId,
                  _max: {
                    approvedAt: new Date(
                      Math.max(...own.map((row) => row.approvedAt.getTime())),
                    ),
                  },
                  _count: { _all: own.length },
                };
              }),
            );
          }),
        };
        prisma.client = table([
          { id: 'cli-1', name: 'Cliente', mobile: null, phone: null },
          { id: 'cli-2', name: 'Outro', mobile: null, phone: null },
        ]);

        const result = await service.getInactiveClients('c1', 90);

        expect(result.clients).toHaveLength(1);
        expect(result.clients[0]).toMatchObject({
          id: 'cli-1',
          purchases: 2,
          // Duas compras de 900 (1.000 − 100 de desconto)
          total: 1800,
          lastPurchaseAt: '2026-06-10T13:00:00.000Z',
          lastQuotation: { id: 'de-junho', value: 900 },
        });
      });

      it('clientes inativos: o vendedor que só vê as próprias vendas recebe o total e a última venda só das dele', async () => {
        const { service, prisma } = build();
        // Na ordem em que o banco devolve: a mais recente primeiro
        const sales = [
          // Do mesmo cliente, com outro vendedor: maior e mais recente
          sale('do-colega-de-junho', {
            sellerId: 'vend-2',
            approvedAt: at('2026-06-20T13:00:00Z'),
            totalValue: 40000,
            description: 'Frota inteira',
          }),
          sale('minha-de-maio', { approvedAt: at('2026-05-10T13:00:00Z') }),
        ];
        prisma.quotation = {
          ...table(sales),
          groupBy: jest.fn((args: any) => {
            const rows = sales.filter((row) => matches(row, args.where));
            const clients = [...new Set(rows.map((row) => row.clientId))];
            return Promise.resolve(
              clients.map((clientId) => {
                const own = rows.filter((row) => row.clientId === clientId);
                return {
                  clientId,
                  _max: {
                    approvedAt: new Date(
                      Math.max(...own.map((row) => row.approvedAt.getTime())),
                    ),
                  },
                  _count: { _all: own.length },
                };
              }),
            );
          }),
        };
        prisma.client = table([
          { id: 'cli-1', name: 'Cliente', mobile: null, phone: null },
        ]);

        const mine = await service.getInactiveClients('c1', 90, 'vend-1');

        expect(mine.clients).toHaveLength(1);
        expect(mine.clients[0]).toMatchObject({
          purchases: 1,
          // Só a venda dele: 1.000 − 100 de desconto
          total: 900,
          lastPurchaseAt: '2026-05-10T13:00:00.000Z',
          lastQuotation: { id: 'minha-de-maio', value: 900 },
        });

        // Quem vê as vendas de todos continua com o cliente inteiro
        const all = await service.getInactiveClients('c1', 90);
        expect(all.clients[0]).toMatchObject({
          purchases: 2,
          total: 40800,
          lastQuotation: { id: 'do-colega-de-junho' },
        });
      });
    });

    /**
     * Os dias e os meses dos gráficos de vendas são os de Brasília, os
     * mesmos do filtro (achado 22): pelo relógio do servidor, o gráfico por
     * mês ganhava um mês a mais no fim e a venda aprovada depois das 21h
     * caía no dia seguinte.
     */
    describe('evolução das vendas no dia de Brasília', () => {
      it('por mês: só os meses do período, e a venda das 22h fica no mês em que foi feita', async () => {
        const { service } = build([
          order('de-janeiro', '2026-01-15T13:00:00Z'),
          // 30/06 às 22h de Brasília: é de junho
          order('de-junho-22h', '2026-07-01T01:00:00Z'),
          order('de-julho', '2026-07-10T13:00:00Z'),
        ]);
        const result = await service.getSalesEvolution('c1', {
          startDate: '2026-01-01',
          endDate: '2026-06-30',
        } as any);
        expect(result.mode).toBe('monthly');
        expect(result.data.map((point) => point.day)).toEqual([
          'jan/26',
          'fev/26',
          'mar/26',
          'abr/26',
          'mai/26',
          'jun/26',
        ]);
        expect(result.data[0]).toMatchObject({ approved: 900, count: 1 });
        expect(result.data[5]).toMatchObject({ approved: 900, count: 1 });
      });

      it('por mês: o período pela metade mostra os meses inteiros', async () => {
        const { service } = build([
          order('dia-2-de-novembro', '2026-11-02T13:00:00Z'),
          order('dia-28-de-janeiro', '2027-01-28T13:00:00Z'),
          // 31/01 às 22h de Brasília: ainda é janeiro
          order('dia-31-de-janeiro-22h', '2027-02-01T01:00:00Z'),
          order('de-fevereiro', '2027-02-01T13:00:00Z'),
        ]);
        const result = await service.getSalesEvolution('c1', {
          startDate: '2026-11-15',
          endDate: '2027-01-15',
        } as any);
        expect(result.mode).toBe('monthly');
        expect(result.data).toEqual([
          { day: 'nov/26', approved: 900, count: 1 },
          { day: 'dez/26', approved: 0, count: 0 },
          { day: 'jan/27', approved: 1800, count: 2 },
        ]);
      });

      it('por dia: um mês inteiro sai por dia, e a venda das 22h fica no dia em que foi feita', async () => {
        const { service } = build([
          ...orders,
          // 30/12 às 22h de Brasília
          order('dia-30-22h', '2026-12-31T01:00:00Z'),
        ]);
        const result = await service.getSalesEvolution('c1', december as any);
        expect(result.mode).toBe('daily');
        expect(result.data).toEqual([
          { day: '30/dez', approved: 900, count: 1 },
          { day: '31/dez', approved: 900, count: 1 },
        ]);
      });

      it('por ano: a venda das 22h do dia 31/12 fica em dezembro', async () => {
        const { service } = build([
          order('dia-31-22h', '2027-01-01T01:00:00Z'),
          order('de-2027', '2027-01-05T13:00:00Z'),
        ]);
        const result = await service.getSalesEvolution('c1', {
          startDate: '2025-01-01',
          endDate: '2026-12-31',
        } as any);
        expect(result.mode).toBe('yearly');
        expect(result.yearlyData.map((year) => year.year)).toEqual([
          2025, 2026,
        ]);
        expect(result.yearlyData[1].data).toHaveLength(12);
        expect(result.yearlyData[1].data[11]).toEqual({
          month: 'Dez',
          approved: 900,
          count: 1,
        });
      });

      it('tabela de vendas: a data da venda das 22h é a do dia em que foi feita', async () => {
        const { service } = build([
          order('de-junho-22h', '2026-07-01T01:00:00Z'),
        ]);
        const result: any = await service.getSalesTableData('c1', {
          startDate: '2026-06-01',
          endDate: '2026-06-30',
          groupBy: 'none',
        } as any);
        expect(result.records[0].approvedDate).toBe('30/06/2026');
      });
    });

    it('resultado por setor: com a trava, o custo e o que sobra de cada setor (01/01/2027)', async () => {
      const { service, prisma } = build(orders);
      const sector = (id: string, name: string, isActive = true) => ({
        id,
        name,
        icon: null,
        color: null,
        isActive,
      });
      prisma.companySector.findMany.mockResolvedValue([
        sector('serr', 'Serralheria'),
        sector('cnc', 'CNC'),
        sector('inat', 'Inativo', false),
      ]);
      prisma.quotationProduct.findMany.mockResolvedValue([
        // Vendido pela Serralheria, com uma etapa da CNC
        {
          finalValue: 100000,
          items: [{ totalValue: 100000, productItem: { sectorId: 'serr' } }],
          product: { sectorId: 'serr' },
          snapshot: {
            data: {
              stages: [
                {
                  sectorId: 'serr',
                  sale: 60000,
                  cost: 30000,
                  // Metade da venda da etapa é chapa de ACM
                  lines: [
                    { kind: 'LABOR', sale: 30000, cost: 10000 },
                    { kind: 'MATERIAL', sale: 30000, cost: 20000 },
                  ],
                },
                { sectorId: 'cnc', sale: 40000, cost: 15000 },
              ],
            },
          },
          lines: [],
        },
        // Terceirizado avulso sem setor: entra no total, em nenhum setor
        {
          finalValue: 15000,
          items: [],
          lines: [{ kind: 'LOOSE', price: 15000, cost: 10000 }],
        },
      ]);

      const withCost = await service.getSectorResults('c1', december as any, {
        withCost: true,
      });
      expect(
        withCost.sectors.map((s) => [s.name, s.value, s.cost, s.result]),
      ).toEqual([
        ['Serralheria', 60000, 30000, 30000],
        ['CNC', 40000, 15000, 25000],
      ]);
      expect(withCost).toMatchObject({
        generalTotal: 115000,
        generalCost: 55000,
        generalResult: 60000,
        // O material e o terceirizado de todas as vendas, com ou sem setor
        generalWork: { value: 70000, cost: 25000 },
        generalMaterial: { value: 30000, cost: 20000 },
        generalOutsourced: { value: 15000, cost: 10000 },
      });
      // Como no legado: o material à parte do trabalho do setor
      expect(withCost.sectors[0]).toMatchObject({
        name: 'Serralheria',
        work: { value: 30000, cost: 10000 },
        material: { value: 30000, cost: 20000 },
        outsourced: { value: 0, cost: 0 },
      });
      expect(withCost.sectors[1]).toMatchObject({
        name: 'CNC',
        work: { value: 40000, cost: 15000 },
        material: { value: 0, cost: 0 },
      });

      // Sem a trava, o relatório de sempre: só o valor vendido
      const plain = await service.getSectorResults('c1', december as any);
      expect(plain.sectors[0]).toEqual({
        id: 'serr',
        name: 'Serralheria',
        icon: '',
        value: 60000,
        isActive: true,
      });
      expect(plain).not.toHaveProperty('generalCost');
    });

    it('resultado por setor: a venda sem custo conhecido sai à parte, por setor e no geral (02/01/2027)', async () => {
      const { service, prisma } = build(orders);
      const sector = (id: string, name: string) => ({
        id,
        name,
        icon: null,
        color: null,
        isActive: true,
      });
      prisma.companySector.findMany.mockResolvedValue([
        sector('imp', 'Impressão'),
        sector('acab', 'Acabamento'),
      ]);
      prisma.quotationProduct.findMany.mockResolvedValue([
        // Com composição: custo conhecido
        {
          finalValue: 50000,
          items: [{ totalValue: 50000, productItem: { sectorId: 'imp' } }],
          product: { sectorId: 'imp' },
          snapshot: {
            data: { stages: [{ sectorId: 'imp', sale: 50000, cost: 20000 }] },
          },
          lines: [],
        },
        // Sem composição e sem custo no cadastro: o custo não é conhecido
        {
          finalValue: 30000,
          items: [{ totalValue: 30000, productItem: { sectorId: 'acab' } }],
          product: { sectorId: 'acab' },
          snapshot: null,
          lines: [],
        },
        // Terceirizado com o custo gravado na aprovação
        {
          finalValue: 16000,
          ownCost: 10000,
          items: [],
          product: { sectorId: 'imp', isOutsourced: true },
          snapshot: null,
          lines: [],
        },
        // Sem setor e sem custo: entra só no geral
        { finalValue: 4000, items: [], snapshot: null, lines: [] },
      ]);

      const result = await service.getSectorResults('c1', december as any, {
        withCost: true,
      });
      expect(
        result.sectors.map((s) => [
          s.name,
          s.value,
          s.cost,
          s.unknownCostValue,
        ]),
      ).toEqual([
        ['Impressão', 66000, 30000, 0],
        ['Acabamento', 30000, 0, 30000],
      ]);
      expect(result).toMatchObject({
        generalTotal: 100000,
        generalCost: 30000,
        generalUnknownCostValue: 34000,
      });

      // Sem a trava, o relatório de sempre
      const plain = await service.getSectorResults('c1', december as any);
      expect(plain.sectors[0]).not.toHaveProperty('unknownCostValue');
      expect(plain).not.toHaveProperty('generalUnknownCostValue');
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
