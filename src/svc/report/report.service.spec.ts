import { Test, TestingModule } from '@nestjs/testing';
import { chargeShares, ReportService, sectorSharesOf } from './report.service';
import {
  DayRange,
  inCalendarDays,
} from '../../core/financial/utils/calendar-day';
import { PrismaService } from 'nestjs-prisma';
import { QuotationService } from '../../core/sale/quotation/quotation.service';
import { OrderService } from '../../core/sale/order/order.service';
import { PayableService } from '../../core/financial/payable/payable.service';
import { ReceivableService } from '../../core/financial/receivable/receivable.service';

describe('ReportService', () => {
  let service: ReportService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReportService,
        {
          provide: PrismaService,
          useValue: {
            order: { findMany: jest.fn(), count: jest.fn() },
            quotation: { findMany: jest.fn(), groupBy: jest.fn() },
            quotationProduct: { findMany: jest.fn() },
            contactSource: { findMany: jest.fn() },
          },
        },
        {
          provide: QuotationService,
          useValue: { count: jest.fn().mockResolvedValue(0) },
        },
        {
          provide: OrderService,
          useValue: { count: jest.fn().mockResolvedValue(0) },
        },
        {
          provide: PayableService,
          useValue: { count: jest.fn().mockResolvedValue(0) },
        },
        {
          provide: ReceivableService,
          useValue: { count: jest.fn().mockResolvedValue(0) },
        },
      ],
    }).compile();

    service = module.get<ReportService>(ReportService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('menu', () => {
    it('should return menu counts for a company', async () => {
      const result = await service.menu('company-123');

      expect(result).toEqual({
        sales: { quotations: 0, orders: 0 },
        financial: { receivable: 0, payable: 0 },
        production: { followUp: 0, production: 0 },
      });
    });
  });

  describe('limites do período', () => {
    const getDateRange = (filters: { startDate?: string; endDate?: string }) =>
      (
        service as unknown as {
          getDateRange: (f: unknown) => { startDate: Date; endDate: Date };
        }
      ).getDateRange(filters);

    const getFinancialDateRange = (filters: {
      startDate?: string;
      endDate?: string;
    }) =>
      (
        service as unknown as {
          getFinancialDateRange: (f: unknown) => DayRange;
        }
      ).getFinancialDateRange(filters);

    it('cobre o dia inteiro nas pontas, no fuso da operação', () => {
      const { startDate, endDate } = getDateRange({
        startDate: '2026-08-01',
        endDate: '2026-08-31',
      });

      expect(startDate.toISOString()).toBe('2026-08-01T03:00:00.000Z');
      expect(endDate.toISOString()).toBe('2026-09-01T02:59:59.999Z');
    });

    it('inclui venda aprovada no último dia do período', () => {
      const { startDate, endDate } = getDateRange({
        startDate: '2026-08-01',
        endDate: '2026-08-31',
      });
      const aprovadaEm31 = new Date('2026-08-31T12:00:00.000Z');

      expect(aprovadaEm31 >= startDate && aprovadaEm31 <= endDate).toBe(true);
    });

    // O relatório financeiro filtra `dueDate`/`paidDate` por dia de
    // calendário (calendar-day.ts): a data sem hora vale pelo próprio dia, e
    // a data com hora vale pelo dia de Brasília.
    it('o período do relatório financeiro é guardado em dias', () => {
      expect(
        getFinancialDateRange({
          startDate: '2026-08-01',
          endDate: '2026-08-31',
        }),
      ).toEqual({ start: '2026-08-01', end: '2026-08-31' });
    });

    it('inclui a parcela do dia 1º e deixa de fora a do mês seguinte', () => {
      const days = getFinancialDateRange({
        startDate: '2026-08-01',
        endDate: '2026-08-31',
      });

      expect(inCalendarDays(new Date('2026-08-01T00:00:00.000Z'), days)).toBe(
        true,
      );
      expect(inCalendarDays(new Date('2026-09-01T00:00:00.000Z'), days)).toBe(
        false,
      );
    });

    it('a baixa das 21h30 fica no dia em que foi feita', () => {
      const days = getFinancialDateRange({
        startDate: '2026-08-01',
        endDate: '2026-08-31',
      });

      // 21h30 do dia 31/08 em Brasília
      expect(inCalendarDays(new Date('2026-09-01T00:30:00.000Z'), days)).toBe(
        true,
      );
      // 21h30 do dia 31/07 em Brasília
      expect(inCalendarDays(new Date('2026-08-01T00:30:00.000Z'), days)).toBe(
        false,
      );
    });

    it('normaliza para o dia quando vem data com hora', () => {
      expect(
        getFinancialDateRange({
          startDate: '2026-08-01T03:00:00.000Z',
          endDate: '2026-08-31T03:00:00.000Z',
        }),
      ).toEqual({ start: '2026-08-01', end: '2026-08-31' });
    });

    it('sem período, o relatório financeiro usa o mês corrente de Brasília', () => {
      // 21h30 do dia 31/08 em Brasília: no relógio do servidor já é setembro
      jest.useFakeTimers().setSystemTime(new Date('2026-09-01T00:30:00.000Z'));
      try {
        expect(getFinancialDateRange({})).toEqual({
          start: '2026-08-01',
          end: '2026-08-31',
        });
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('tabela de vendas: data de entrega, cidade e Nº da O.S.', () => {
    const getPrisma = () =>
      (
        service as unknown as {
          prisma: { order: { findMany: jest.Mock; count: jest.Mock } };
        }
      ).prisma;

    const buildOrder = (
      id: string,
      opts: {
        scheduledDate?: string;
        estimatedDate?: string;
        clientCity?: string;
        deliveryCity?: string;
        totalValue?: number;
        deliveryValue?: number;
        discountTotal?: number;
      },
    ) => ({
      id,
      status: 'IN_PRODUCTION',
      deliverySchedule: opts.scheduledDate
        ? { scheduledDate: new Date(opts.scheduledDate) }
        : null,
      quotation: {
        clientId: 'client-1',
        sellerId: 'seller-1',
        quotationNumber: 123,
        description: 'Máquina',
        approvedAt: new Date('2026-08-10T15:00:00.000Z'),
        dueDate: null,
        totalValue: opts.totalValue ?? 1000,
        quotationPayment: {
          discountTotal: opts.discountTotal ?? 0,
          downPaymentAdditionalFee: 0,
          commission: null,
          quotationInstallment: [],
        },
        client: {
          id: 'client-1',
          name: 'Cliente A',
          address: opts.clientCity
            ? [
                { city: 'Outra', type: 'Cobrança' },
                { city: opts.clientCity, type: 'Principal' },
              ]
            : [],
        },
        seller: { id: 'seller-1', name: 'Vendedor' },
        series: { code: 'VD' },
        deliveryInfo: {
          estimatedDate: opts.estimatedDate
            ? new Date(opts.estimatedDate)
            : null,
          value: opts.deliveryValue ?? null,
          clientAddress: opts.deliveryCity ? { city: opts.deliveryCity } : null,
        },
      },
    });

    it('mantém a data de aprovação como padrão do período', async () => {
      const prisma = getPrisma();
      prisma.order.count.mockResolvedValue(0);
      prisma.order.findMany.mockResolvedValue([]);

      await service.getSalesTableData('company-1', {
        startDate: '2026-09-01',
        endDate: '2026-09-30',
        groupBy: 'none',
      });

      const { where } = prisma.order.findMany.mock.calls[0][0];
      expect(where).toEqual({
        quotation: {
          companyId: 'company-1',
          approvedAt: {
            gte: new Date('2026-09-01T03:00:00.000Z'),
            lte: new Date('2026-10-01T02:59:59.999Z'),
          },
        },
      });
    });

    it('filtra pela entrega: agenda quando há agendamento, senão a previsão', async () => {
      const prisma = getPrisma();
      prisma.order.count.mockResolvedValue(0);
      prisma.order.findMany.mockResolvedValue([]);

      await service.getSalesTableData('company-1', {
        startDate: '2026-09-01',
        endDate: '2026-09-30',
        groupBy: 'none',
        periodBy: 'deliveryDate',
      });

      const range = {
        gte: new Date('2026-09-01T03:00:00.000Z'),
        lte: new Date('2026-10-01T02:59:59.999Z'),
      };
      const { where } = prisma.order.findMany.mock.calls[0][0];
      expect(where).toEqual({
        quotation: { companyId: 'company-1' },
        OR: [
          { deliverySchedule: { is: { scheduledDate: range } } },
          {
            deliverySchedule: { is: null },
            quotation: { deliveryInfo: { is: { estimatedDate: range } } },
          },
        ],
      });
    });

    it('ordena pela entrega, com a agenda valendo sobre a previsão', async () => {
      const prisma = getPrisma();
      prisma.order.count.mockResolvedValue(3);
      prisma.order.findMany.mockResolvedValue([
        // Reagendada: a previsão era 05/09, a agenda passou para 19/09 às 22h
        // (01h UTC do dia 20)
        buildOrder('reagendada', {
          scheduledDate: '2026-09-20T01:00:00.000Z',
          estimatedDate: '2026-09-05T15:00:00.000Z',
          clientCity: 'Chapecó',
        }),
        buildOrder('sem-data', {}),
        buildOrder('sem-agenda', {
          estimatedDate: '2026-09-10T15:00:00.000Z',
          deliveryCity: 'Xanxerê',
        }),
      ]);

      const result = await service.getSalesTableData('company-1', {
        groupBy: 'none',
        orderBy: 'deliveryDate',
        limit: 10,
      });

      const query = prisma.order.findMany.mock.calls[0][0];
      expect(query.take).toBeUndefined();
      expect(query.skip).toBeUndefined();

      if (!('records' in result)) {
        throw new Error('esperava tabela sem agrupamento');
      }
      expect(
        result.records.map((r) => [
          r.id,
          r.osNumber,
          r.clientCity,
          r.deliveryDate,
        ]),
      ).toEqual([
        ['sem-agenda', '123-VD', 'Xanxerê', '10/09/2026'],
        ['reagendada', '123-VD', 'Chapecó', '19/09/2026'],
        ['sem-data', '123-VD', null, null],
      ]);
    });

    it('tira o desconto do valor da linha e soma o total do período', async () => {
      const prisma = getPrisma();
      prisma.order.count.mockResolvedValue(2);
      prisma.order.findMany.mockResolvedValue([
        buildOrder('com-desconto', { totalValue: 2500, discountTotal: 270 }),
        buildOrder('com-frete', { totalValue: 1000, deliveryValue: 150 }),
      ]);

      const result = await service.getSalesTableData('company-1', {
        groupBy: 'none',
        orderBy: 'valueDesc',
        limit: 10,
      });

      if (!('records' in result)) {
        throw new Error('esperava tabela sem agrupamento');
      }
      expect(result.records.map((r) => [r.id, r.value])).toEqual([
        ['com-desconto', 2230],
        ['com-frete', 1150],
      ]);
      // Total do período, base da porcentagem — igual à do PDF
      expect(result.totalValue).toBe(3380);
    });

    it('pagina em memória quando ordena pela entrega', async () => {
      const prisma = getPrisma();
      prisma.order.count.mockResolvedValue(2);
      prisma.order.findMany.mockResolvedValue([
        buildOrder('depois', { estimatedDate: '2026-09-20T15:00:00.000Z' }),
        buildOrder('antes', { estimatedDate: '2026-09-10T15:00:00.000Z' }),
      ]);

      const result = await service.getSalesTableData('company-1', {
        groupBy: 'none',
        orderBy: 'deliveryDate',
        page: 2,
        limit: 1,
      });

      if (!('records' in result)) {
        throw new Error('esperava tabela sem agrupamento');
      }
      expect(result.records.map((r) => r.id)).toEqual(['depois']);
      expect(result.pagination.totalPages).toBe(2);
    });
  });

  describe('relatório de produtos vendidos', () => {
    const getPrisma = () =>
      (
        service as unknown as {
          prisma: { quotationProduct: { findMany: jest.Mock } };
        }
      ).prisma;

    // 1m x 1m por peça, salvo em milímetros
    const areaItem = (overrides: Record<string, unknown> = {}) => ({
      quantity: 1,
      originalQuantity: 1,
      unitKind: 'AREA',
      width: 1000,
      height: 1000,
      length: null,
      volume: null,
      weight: null,
      distance: null,
      duration: null,
      ...overrides,
    });

    const buildProduct = (
      overrides: Record<string, unknown> = {},
      items: unknown[] = [areaItem()],
    ) => ({
      productId: 'p1',
      quantity: 1,
      finalValue: 100,
      totalValue: 100,
      product: {
        id: 'p1',
        name: 'Adesivo impresso',
        fiscalData: { commercialUnit: 'M2' },
      },
      items,
      ...overrides,
    });

    it('com a trava do resultado, traz o custo gravado e o que sobra (01/01/2027)', async () => {
      getPrisma().quotationProduct.findMany.mockResolvedValue([
        // Com composição: as etapas do retrato mais a linha acrescentada
        buildProduct({
          finalValue: 50000,
          snapshot: { data: { stages: [{ cost: 20000 }, { cost: 5000 }] } },
          lines: [{ cost: 3000 }],
        }),
        // Sem composição e sem custo gravado: entra com custo zero
        buildProduct({ finalValue: 10000, snapshot: null, lines: [] }),
        // Terceirizado: o custo gravado na aprovação
        buildProduct({
          productId: 'p2',
          finalValue: 16000,
          ownCost: 10000,
          snapshot: null,
          lines: [],
          product: { id: 'p2', name: 'Letreiro', fiscalData: null },
        }),
      ]);

      const result = await service.getProductsSold(
        'company-1',
        {},
        { withCost: true },
      );

      expect(
        result.products.map((p) => [p.name, p.value, p.cost, p.result]),
      ).toEqual([
        ['Adesivo impresso', 60000, 28000, 32000],
        ['Letreiro', 16000, 10000, 6000],
      ]);
      expect(result).toMatchObject({
        totalValue: 76000,
        totalCost: 38000,
        totalResult: 38000,
      });
      // O retrato e as linhas só são lidos quando o custo vai aparecer
      const [{ include }] = getPrisma().quotationProduct.findMany.mock.calls[0];
      expect(include).toHaveProperty('snapshot');
      expect(include).toHaveProperty('lines');
    });

    it('com a trava, diz quanto da venda de cada produto está sem custo conhecido (02/01/2027)', async () => {
      getPrisma().quotationProduct.findMany.mockResolvedValue([
        // Com composição: custo conhecido
        buildProduct({
          finalValue: 50000,
          snapshot: { data: { stages: [{ cost: 20000 }] } },
          lines: [],
        }),
        // Sem composição e sem custo gravado: a venda inteira sem custo
        buildProduct({ finalValue: 10000, snapshot: null, lines: [] }),
        // Sem custo gravado, com uma linha acrescentada: a linha tem o
        // custo dela; só a parte do próprio item fica sem custo
        buildProduct({
          productId: 'p2',
          finalValue: 13000,
          snapshot: null,
          lines: [{ cost: 1000, price: 3000 }],
          product: { id: 'p2', name: 'Letreiro', fiscalData: null },
        }),
        // Terceirizado com o custo gravado na aprovação
        buildProduct({
          productId: 'p3',
          finalValue: 16000,
          ownCost: 10000,
          snapshot: null,
          lines: [],
          product: { id: 'p3', name: 'Totem', fiscalData: null },
        }),
      ]);

      const result = await service.getProductsSold(
        'company-1',
        {},
        { withCost: true },
      );

      expect(
        result.products.map((p) => [
          p.name,
          p.value,
          p.cost,
          p.unknownCostValue,
        ]),
      ).toEqual([
        ['Adesivo impresso', 60000, 20000, 10000],
        ['Totem', 16000, 10000, 0],
        ['Letreiro', 13000, 1000, 10000],
      ]);
      expect(result.totalUnknownCostValue).toBe(20000);
      // O preço da linha é lido para separar a parte do próprio item
      const [{ include }] = getPrisma().quotationProduct.findMany.mock.calls[0];
      expect(include.lines).toEqual({ select: { cost: true, price: true } });

      // Sem a trava, nada disso sai
      const plain = await service.getProductsSold('company-1', {});
      expect(plain.products[0]).not.toHaveProperty('unknownCostValue');
      expect(plain).not.toHaveProperty('totalUnknownCostValue');
    });

    it('sem a trava, o relatório sai como sempre: sem custo e sem ler o retrato', async () => {
      getPrisma().quotationProduct.findMany.mockResolvedValue([
        buildProduct({ finalValue: 500, ownCost: 300 }),
      ]);

      const result = await service.getProductsSold('company-1', {});

      expect(result.products[0]).not.toHaveProperty('cost');
      expect(result).not.toHaveProperty('totalCost');
      const [{ include }] = getPrisma().quotationProduct.findMany.mock.calls[0];
      expect(include).not.toHaveProperty('snapshot');
    });

    it('soma quantidade e valor por produto, com a unidade comercial', async () => {
      getPrisma().quotationProduct.findMany.mockResolvedValue([
        buildProduct({ quantity: 2, finalValue: 500 }, [
          areaItem({ width: 2000 }),
        ]),
        buildProduct({ quantity: 1, finalValue: 250 }),
      ]);

      const result = await service.getProductsSold('company-1', {});

      // 2 peças de 2m² + 1 peça de 1m²
      expect(result.products).toEqual([
        {
          productId: 'p1',
          type: 'Produto',
          name: 'Adesivo impresso',
          unit: 'M2',
          quantity: 5,
          value: 750,
        },
      ]);
      expect(result.totalValue).toBe(750);
    });

    it('o material de venda direta sai como ele mesmo, na unidade dele, e o item montado pelo nome (Fase 4.4 e 4.5)', async () => {
      const material = (overrides: Record<string, unknown> = {}) => ({
        productId: null,
        product: null,
        materialId: 'm1',
        materialVariationId: 'v1',
        material: { name: 'Lona 440', unit: 'M2' },
        materialVariation: { brand: 'Marca X', color: 'Branca' },
        description: 'Lona 440 · Marca X Branca',
        quantity: 4,
        finalValue: 400,
        totalValue: 400,
        items: [],
        ...overrides,
      });
      getPrisma().quotationProduct.findMany.mockResolvedValue([
        material(),
        material({ quantity: 6, finalValue: 600 }),
        {
          productId: null,
          product: null,
          materialId: null,
          description: 'Placa montada',
          quantity: 1,
          finalValue: 900,
          items: [],
        },
      ]);

      const result = await service.getProductsSold('company-1', {});

      expect(result.products).toEqual([
        {
          productId: null,
          type: 'Material',
          name: 'Lona 440 · Marca X Branca',
          unit: 'M2',
          quantity: 10,
          value: 1000,
        },
        {
          productId: null,
          type: 'Item montado',
          name: 'Placa montada',
          unit: 'UN',
          quantity: 1,
          value: 900,
        },
      ]);
    });

    it('separa a linha quando o mesmo produto sai como unidade montada', async () => {
      getPrisma().quotationProduct.findMany.mockResolvedValue([
        buildProduct({ quantity: 1, finalValue: 300 }),
        // Produto composto (duas composições) é vendido como peça montada
        buildProduct({ quantity: 3, finalValue: 900 }, [
          areaItem(),
          areaItem({ unitKind: 'WEIGHT', weight: 1_000_000 }),
        ]),
      ]);

      const result = await service.getProductsSold('company-1', {});

      expect(result.products.map((p) => [p.unit, p.quantity, p.value])).toEqual(
        [
          ['UN', 3, 900],
          ['M2', 1, 300],
        ],
      );
      expect(result.totalValue).toBe(1200);
    });

    /**
     * Mesma regra da NF-e: com UN no cadastro fiscal a placa conta peças, e o
     * vendido bate com as notas emitidas.
     */
    it('conta na unidade comercial cadastrada, como a nota', async () => {
      const emUn = {
        id: 'p1',
        name: 'Adesivo impresso',
        fiscalData: { commercialUnit: 'UN' },
      };
      getPrisma().quotationProduct.findMany.mockResolvedValue([
        buildProduct({ quantity: 2, finalValue: 500, product: emUn }, [
          areaItem({ width: 2000 }),
        ]),
        buildProduct({ quantity: 1, finalValue: 250, product: emUn }),
      ]);

      const result = await service.getProductsSold('company-1', {});

      // 2 placas de 2 m² + 1 placa de 1 m², contadas como 3 peças.
      expect(result.products).toEqual([
        {
          productId: 'p1',
          type: 'Produto',
          name: 'Adesivo impresso',
          unit: 'UN',
          quantity: 3,
          value: 750,
        },
      ]);
    });

    it('usa o valor do item quando a venda antiga não gravou finalValue', async () => {
      getPrisma().quotationProduct.findMany.mockResolvedValue([
        buildProduct({ finalValue: null, totalValue: 400 }),
      ]);

      const result = await service.getProductsSold('company-1', {});

      expect(result.products[0].value).toBe(400);
    });
  });

  describe('vendas por vendedor', () => {
    const getPrisma = () =>
      (
        service as unknown as {
          prisma: { order: { findMany: jest.Mock } };
        }
      ).prisma;

    const sale = (sellerId: string, name: string, totalValue: number) => ({
      quotation: {
        sellerId,
        seller: { name },
        totalValue,
        deliveryInfo: null,
        quotationPayment: null,
      },
    });

    it('sem filtro de vendedor, não compara sellerId com null (campo obrigatório: o Prisma recusa)', async () => {
      getPrisma().order.findMany.mockResolvedValue([]);

      await service.getSalesBySeller('company-1', {});

      const { where } = getPrisma().order.findMany.mock.calls[0][0];
      expect(where.quotation).not.toHaveProperty('NOT');
      expect(JSON.stringify(where)).not.toContain('null');
      expect(where.quotation.companyId).toBe('company-1');
    });

    it('com filtro de vendedor, filtra por ele', async () => {
      getPrisma().order.findMany.mockResolvedValue([]);

      await service.getSalesBySeller('company-1', { sellerId: 'seller-1' });

      const { where } = getPrisma().order.findMany.mock.calls[0][0];
      expect(where.quotation.sellerId).toBe('seller-1');
    });

    it('soma por vendedor e ordena pelo valor', async () => {
      getPrisma().order.findMany.mockResolvedValue([
        sale('seller-1', 'Ana', 100),
        sale('seller-2', 'Bruno', 500),
        sale('seller-1', 'Ana', 300),
      ]);

      const result = await service.getSalesBySeller('company-1', {});

      expect(result).toEqual([
        { name: 'Bruno', value: 500, count: 1 },
        { name: 'Ana', value: 400, count: 2 },
      ]);
    });
  });
});

describe('chargeShares: a receita por linha de cobrança (27/11/2026)', () => {
  const line = (totalValue: number | null, sectorId: string | null) => ({
    totalValue,
    productItem: { sectorId },
  });

  it('cada linha vai para o setor dela, na proporção, com o desconto junto', () => {
    // Carro adesivado: R$ 800 de impressão e R$ 200 de instalação, com 10%
    // de desconto no item (R$ 900)
    expect(
      chargeShares(90000, [line(80000, 'imp'), line(20000, 'inst')], 'imp'),
    ).toEqual([
      { sectorId: 'imp', value: 72000 },
      { sectorId: 'inst', value: 18000 },
    ]);
  });

  it('a linha sem setor vai para o setor do produto', () => {
    expect(
      chargeShares(10000, [line(6000, 'inst'), line(4000, null)], 'imp'),
    ).toEqual([
      { sectorId: 'inst', value: 6000 },
      { sectorId: 'imp', value: 4000 },
    ]);
  });

  it('sem linhas ou com tudo zerado, o item fica no setor do produto', () => {
    expect(chargeShares(5000, [], 'imp')).toEqual([
      { sectorId: 'imp', value: 5000 },
    ]);
    expect(
      chargeShares(5000, [line(0, 'inst'), line(null, 'x')], 'imp'),
    ).toEqual([{ sectorId: 'imp', value: 5000 }]);
    expect(chargeShares(5000, [], null)).toEqual([]);
  });

  it('o setor que não cobra não recebe nada', () => {
    const shares = chargeShares(10000, [line(10000, 'imp')], 'imp');
    expect(shares.map((share) => share.sectorId)).toEqual(['imp']);
  });
});

describe('sectorSharesOf: a venda e o custo vão para o setor de cada etapa (01/01/2027)', () => {
  const stage = (sectorId: string | null, sale: number, cost = 0) => ({
    sectorId,
    sale,
    cost,
  });
  const charge = (totalValue: number, sectorId: string | null) => ({
    totalValue,
    productItem: { sectorId },
  });
  // Setor, venda e custo de cada parte; o material e o terceirizado têm os
  // casos deles mais abaixo
  // Só os setores: o que não tem setor (`''`) entra nos totais gerais
  const plain = (shares: { sectorId: string; value: number; cost: number }[]) =>
    shares
      .filter((share) => share.sectorId)
      .map(({ sectorId, value, cost }) => ({ sectorId, value, cost }));
  const sorted = (
    shares: { sectorId: string; value: number; cost: number }[],
  ) => plain(shares).sort((a, b) => a.sectorId.localeCompare(b.sectorId));

  it('produto com composição: reparte pelas etapas, a venda no peso dela e o custo de cada uma', () => {
    // Placa de ACM vendida pela Serralheria por R$ 1.000, com etapas da
    // Serralheria (venda 600, custo 300), da CNC (300, 120) e da Produção
    // (100, 50)
    expect(
      sorted(
        sectorSharesOf({
          finalValue: 100000,
          items: [charge(100000, 'serr')],
          product: { sectorId: 'serr' },
          snapshot: {
            data: {
              stages: [
                stage('serr', 60000, 30000),
                stage('cnc', 30000, 12000),
                stage('prod', 10000, 5000),
              ],
            },
          },
        }),
      ),
    ).toEqual([
      { sectorId: 'cnc', value: 30000, cost: 12000 },
      { sectorId: 'prod', value: 10000, cost: 5000 },
      { sectorId: 'serr', value: 60000, cost: 30000 },
    ]);
  });

  it('o preço fixo diferente da soma das etapas é repartido na mesma proporção', () => {
    // As etapas somam R$ 2.000 de venda; o produto foi vendido por R$ 1.000
    expect(
      sorted(
        sectorSharesOf({
          finalValue: 100000,
          items: [charge(100000, 'serr')],
          product: { sectorId: 'serr' },
          snapshot: {
            data: { stages: [stage('serr', 150000), stage('cnc', 50000)] },
          },
        }),
      ),
    ).toEqual([
      { sectorId: 'cnc', value: 25000, cost: 0 },
      { sectorId: 'serr', value: 75000, cost: 0 },
    ]);
  });

  it('a etapa que trabalha sem cobrar leva o custo dela, sem venda', () => {
    expect(
      sorted(
        sectorSharesOf({
          finalValue: 10000,
          items: [charge(10000, 'imp')],
          product: { sectorId: 'imp' },
          snapshot: {
            data: { stages: [stage('imp', 8000, 3000), stage('acab', 0, 700)] },
          },
        }),
      ),
    ).toEqual([
      { sectorId: 'acab', value: 0, cost: 700 },
      { sectorId: 'imp', value: 10000, cost: 3000 },
    ]);
  });

  it('a linha acrescentada vai para o setor dela; o resto, pelas etapas', () => {
    // Item de R$ 1.300: R$ 1.000 do produto, R$ 200 de um processo da
    // Instalação e R$ 100 de um item pronto sem composição, do Acabamento
    expect(
      sorted(
        sectorSharesOf({
          finalValue: 130000,
          items: [charge(100000, 'imp')],
          product: { sectorId: 'imp' },
          snapshot: { data: { stages: [stage('imp', 80000, 40000)] } },
          lines: [
            {
              kind: 'PROCESS',
              price: 20000,
              cost: 9000,
              process: { sectorId: 'inst' },
            },
            {
              kind: 'PART',
              price: 10000,
              cost: 0,
              resolved: null,
              product: { sectorId: 'acab' },
            },
          ],
        }),
      ),
    ).toEqual([
      { sectorId: 'acab', value: 10000, cost: 0 },
      { sectorId: 'imp', value: 100000, cost: 40000 },
      { sectorId: 'inst', value: 20000, cost: 9000 },
    ]);
  });

  it('o item pronto com composição vai para os setores das etapas dele', () => {
    expect(
      sorted(
        sectorSharesOf({
          finalValue: 50000,
          items: [charge(30000, 'imp')],
          product: { sectorId: 'imp' },
          lines: [
            {
              kind: 'PART',
              price: 20000,
              cost: 5000,
              resolved: [stage('cnc', 6000, 3000), stage('serr', 2000, 2000)],
              product: { sectorId: 'serr' },
            },
          ],
        }),
      ),
    ).toEqual([
      { sectorId: 'cnc', value: 15000, cost: 3000 },
      { sectorId: 'imp', value: 30000, cost: 0 },
      { sectorId: 'serr', value: 5000, cost: 2000 },
    ]);
  });

  it('terceirizado avulso: com setor escolhido vai para ele; sem setor, fica com o resto do item', () => {
    // O avulso lançado como item: o valor e o custo ficam na linha
    expect(
      plain(
        sectorSharesOf({
          finalValue: 15000,
          items: [],
          lines: [
            { kind: 'LOOSE', price: 15000, cost: 10000, sectorId: 'inst' },
          ],
        }),
      ),
    ).toEqual([{ sectorId: 'inst', value: 15000, cost: 10000 }]);
    // Sem setor (lançado antes de 01/01/2027): não entra em setor nenhum
    expect(
      plain(
        sectorSharesOf({
          finalValue: 15000,
          items: [],
          lines: [{ kind: 'LOOSE', price: 15000, cost: 10000 }],
        }),
      ),
    ).toEqual([]);
    // Dentro de um item de produto, sem setor próprio: com o setor do item
    expect(
      plain(
        sectorSharesOf({
          finalValue: 50000,
          items: [charge(30000, 'imp')],
          product: { sectorId: 'imp' },
          lines: [{ kind: 'LOOSE', price: 20000, cost: 12000 }],
        }),
      ),
    ).toEqual([{ sectorId: 'imp', value: 50000, cost: 12000 }]);
  });

  it('terceirizado e material de venda direta: o custo gravado fica no setor do cadastro', () => {
    expect(
      plain(
        sectorSharesOf({
          finalValue: 16000,
          ownCost: 10000,
          items: [charge(16000, null)],
          product: { sectorId: 'serr' },
          snapshot: null,
        }),
      ),
    ).toEqual([{ sectorId: 'serr', value: 16000, cost: 10000 }]);
    expect(
      plain(
        sectorSharesOf({
          finalValue: 4000,
          ownCost: 2000,
          items: [],
          material: { sectorId: 'almox' },
        }),
      ),
    ).toEqual([{ sectorId: 'almox', value: 4000, cost: 2000 }]);
  });

  it('sem composição e várias cobranças: a venda segue a regra das linhas de cobrança', () => {
    // Produto sem retrato: o setor do produto, sem custo
    expect(
      plain(
        sectorSharesOf({
          finalValue: 5000,
          items: [charge(5000, null)],
          product: { sectorId: 'imp' },
          snapshot: null,
        }),
      ),
    ).toEqual([{ sectorId: 'imp', value: 5000, cost: 0 }]);
    // Várias cobranças: a empresa já repartiu a venda por setor; o custo
    // continua sendo o de cada etapa
    expect(
      sorted(
        sectorSharesOf({
          finalValue: 90000,
          items: [charge(80000, 'imp'), charge(20000, 'inst')],
          product: { sectorId: 'imp' },
          snapshot: { data: { stages: [stage('cnc', 50000, 20000)] } },
        }),
      ),
    ).toEqual([
      { sectorId: 'cnc', value: 0, cost: 20000 },
      { sectorId: 'imp', value: 72000, cost: 0 },
      { sectorId: 'inst', value: 18000, cost: 0 },
    ]);
  });

  it('item montado na hora: pelas etapas; a etapa sem setor não recebe venda', () => {
    expect(
      plain(
        sectorSharesOf({
          finalValue: 10000,
          items: [],
          snapshot: {
            data: { stages: [stage('imp', 500, 200), stage(null, 500, 100)] },
          },
        }),
      ),
    ).toEqual([{ sectorId: 'imp', value: 10000, cost: 200 }]);
    expect(
      plain(
        sectorSharesOf({
          finalValue: 10000,
          items: [],
          snapshot: { data: { stages: [stage('imp', 0)] } },
        }),
      ),
    ).toEqual([]);
  });

  // Como no legado (Maicol, 01/01/2027): o material é custo variável e tem
  // Maicol, 02/01/2027: o relatório mostra um traço e avisa quanto das
  // vendas está sem custo, em vez de contar custo zero
  describe('a venda sem custo conhecido', () => {
    const marked = (shares: ReturnType<typeof sectorSharesOf>) =>
      shares.map(({ sectorId, value, cost, unknown }) => ({
        sectorId,
        value,
        cost,
        unknown,
      }));

    it('o produto sem composição e sem custo gravado marca a venda dele, no setor de cada cobrança', () => {
      expect(
        marked(
          sectorSharesOf({
            finalValue: 10000,
            items: [charge(6000, 'imp'), charge(4000, 'acab')],
            product: { sectorId: 'imp' },
          }),
        ),
      ).toEqual([
        { sectorId: 'imp', value: 6000, cost: 0, unknown: 6000 },
        { sectorId: 'acab', value: 4000, cost: 0, unknown: 4000 },
      ]);
    });

    it('a linha acrescentada tem o custo dela: só a parte do próprio item fica sem custo', () => {
      // R$ 100 do produto sem custo e R$ 30 de um processo da Instalação
      expect(
        marked(
          sectorSharesOf({
            finalValue: 13000,
            items: [charge(10000, 'imp')],
            product: { sectorId: 'imp' },
            lines: [
              {
                kind: 'PROCESS',
                price: 3000,
                cost: 1000,
                process: { sectorId: 'inst' },
              },
            ],
          }),
        ),
      ).toEqual([
        { sectorId: 'inst', value: 3000, cost: 1000, unknown: undefined },
        { sectorId: 'imp', value: 10000, cost: 0, unknown: 10000 },
      ]);
      // O processo sem setor fica com o item: a venda dele não entra na
      // parte sem custo
      expect(
        marked(
          sectorSharesOf({
            finalValue: 13000,
            items: [charge(10000, 'imp')],
            product: { sectorId: 'imp' },
            lines: [
              {
                kind: 'PROCESS',
                price: 3000,
                cost: 1000,
                process: { sectorId: null },
              },
            ],
          }),
        ),
      ).toEqual([
        { sectorId: 'imp', value: 13000, cost: 1000, unknown: 10000 },
      ]);
    });

    it('com retrato ou com custo gravado, nada fica sem custo', () => {
      const [staged] = sectorSharesOf({
        finalValue: 10000,
        items: [charge(10000, 'imp')],
        product: { sectorId: 'imp' },
        snapshot: { data: { stages: [stage('imp', 10000, 0)] } },
      });
      expect(staged.unknown).toBeUndefined();
      const [outsourced] = sectorSharesOf({
        finalValue: 16000,
        ownCost: 10000,
        items: [],
        product: { sectorId: 'imp', isOutsourced: true },
      });
      expect(outsourced.unknown).toBeUndefined();
    });

    it('sem setor nenhum, a venda sem custo fica fora dos setores', () => {
      expect(marked(sectorSharesOf({ finalValue: 4000, items: [] }))).toEqual([
        { sectorId: '', value: 4000, cost: 0, unknown: 4000 },
      ]);
    });
  });

  // margem; o que paga o equipamento e o custo do setor é o que foi cobrado
  // pelo trabalho dele. Por isso cada setor sai com as partes separadas
  describe('material e terceirizado à parte do trabalho do setor', () => {
    const line = (kind: string, sale: number | null, cost: number) => ({
      kind,
      sale,
      cost,
    });
    const find = (shares: ReturnType<typeof sectorSharesOf>, id: string) =>
      shares.find((share) => share.sectorId === id);

    it('a etapa reparte a venda e o custo pelo tipo de cada recurso', () => {
      // Impressão: R$ 600 de máquina e R$ 400 de lona; vendido pela soma
      const [impressao] = sectorSharesOf({
        finalValue: 100000,
        items: [charge(100000, 'imp')],
        product: { sectorId: 'imp' },
        snapshot: {
          data: {
            stages: [
              {
                sectorId: 'imp',
                sale: 100000,
                cost: 45000,
                lines: [
                  line('MACHINE', 60000, 20000),
                  line('MATERIAL', 40000, 25000),
                ],
              },
            ],
          },
        },
      });
      expect(impressao).toEqual({
        sectorId: 'imp',
        value: 100000,
        cost: 45000,
        // O que foi cobrado só pela impressão é o que sobra: R$ 600
        material: { value: 40000, cost: 25000 },
        outsourced: { value: 0, cost: 0 },
      });
    });

    it('com preço fixo, o material leva a mesma proporção da venda', () => {
      // As linhas somam R$ 1.000 (40% de material); o item saiu por R$ 500
      const [impressao] = sectorSharesOf({
        finalValue: 50000,
        items: [charge(50000, 'imp')],
        product: { sectorId: 'imp' },
        snapshot: {
          data: {
            stages: [
              {
                sectorId: 'imp',
                sale: 100000,
                cost: 45000,
                lines: [
                  line('LABOR', 60000, 20000),
                  line('MATERIAL', 40000, 25000),
                ],
              },
            ],
          },
        },
      });
      expect(impressao).toMatchObject({
        value: 50000,
        material: { value: 20000, cost: 25000 },
      });
    });

    it('material de venda direta é todo material; produto terceirizado, todo terceirizado', () => {
      expect(
        sectorSharesOf({
          finalValue: 4000,
          ownCost: 2000,
          materialId: 'm-1',
          items: [],
          material: { sectorId: 'almox' },
        }),
      ).toEqual([
        {
          sectorId: 'almox',
          value: 4000,
          cost: 2000,
          material: { value: 4000, cost: 2000 },
          outsourced: { value: 0, cost: 0 },
        },
      ]);
      expect(
        sectorSharesOf({
          finalValue: 16000,
          ownCost: 10000,
          items: [charge(16000, null)],
          product: { sectorId: 'serr', isOutsourced: true },
        }),
      ).toEqual([
        {
          sectorId: 'serr',
          value: 16000,
          cost: 10000,
          material: { value: 0, cost: 0 },
          outsourced: { value: 16000, cost: 10000 },
        },
      ]);
    });

    it('produto sem composição conta como trabalho do setor', () => {
      expect(
        sectorSharesOf({
          finalValue: 5000,
          items: [charge(5000, null)],
          product: { sectorId: 'imp' },
        }),
      ).toEqual([
        {
          sectorId: 'imp',
          value: 5000,
          cost: 0,
          material: { value: 0, cost: 0 },
          outsourced: { value: 0, cost: 0 },
          // Sem custo gravado: a venda vai marcada como sem custo conhecido
          // (02/01/2027)
          unknown: 5000,
        },
      ]);
    });

    it('o processo de preço tabelado reparte pelo custo dos recursos dele', () => {
      // Plastificação de R$ 100 feita na Produção: R$ 30 de máquina e R$ 10
      // de material no custo, sem venda por recurso
      const shares = sectorSharesOf({
        finalValue: 60000,
        items: [charge(50000, 'imp')],
        product: { sectorId: 'imp' },
        lines: [
          {
            kind: 'PROCESS',
            price: 10000,
            cost: 4000,
            process: { sectorId: 'prod' },
            resolved: [
              line('MACHINE', null, 3000),
              line('MATERIAL', null, 1000),
            ],
          },
        ],
      });
      expect(find(shares, 'prod')).toEqual({
        sectorId: 'prod',
        value: 10000,
        cost: 4000,
        material: { value: 2500, cost: 1000 },
        outsourced: { value: 0, cost: 0 },
      });
      expect(find(shares, 'imp')).toMatchObject({ value: 50000, cost: 0 });
    });

    it('terceirizado avulso é terceirizado no setor dele; sem setor, fica fora dos setores', () => {
      expect(
        sectorSharesOf({
          finalValue: 15000,
          items: [],
          lines: [
            { kind: 'LOOSE', price: 15000, cost: 10000, sectorId: 'inst' },
          ],
        }),
      ).toEqual([
        {
          sectorId: 'inst',
          value: 15000,
          cost: 10000,
          material: { value: 0, cost: 0 },
          outsourced: { value: 15000, cost: 10000 },
        },
      ]);
      // Sem setor: entra só nos totais gerais, como terceirizado
      expect(
        sectorSharesOf({
          finalValue: 15000,
          items: [],
          lines: [{ kind: 'LOOSE', price: 15000, cost: 10000 }],
        }),
      ).toEqual([
        {
          sectorId: '',
          value: 15000,
          cost: 10000,
          material: { value: 0, cost: 0 },
          outsourced: { value: 15000, cost: 10000 },
        },
      ]);
    });
  });
});
