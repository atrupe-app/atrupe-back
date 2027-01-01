import { NotFoundException } from '@nestjs/common';
import {
  QuotationResultService,
  billingCostOf,
} from './quotation-result.service';

/**
 * O resultado previsto (ORC-8): o custo sai do retrato gravado (ORC-10) e das
 * linhas, sem refazer a conta; comissão pelo perfil do vendedor e tributos
 * pela Precificação.
 */
describe('QuotationResultService', () => {
  const computedAt = new Date('2026-10-12T12:00:00Z');
  let prisma: any;
  let pricing: { chargesOf: jest.Mock };
  let service: QuotationResultService;

  beforeEach(() => {
    prisma = {
      // As paradas dos veículos (o km no resultado): nenhuma
      productionTripStop: { findMany: jest.fn().mockResolvedValue([]) },
      quotation: {
        findUnique: jest.fn().mockResolvedValue({
          companyId: 'c-1',
          totalValue: 100000,
          status: 'APPROVED',
          createdAt: computedAt,
          approvedAt: null,
          seller: { name: 'Natihely', sellerProfile: { commission: 5 } },
          quotationPayment: { finalValue: 100000 },
          quotationProduct: [
            {
              id: 'item-1',
              description: 'Lona com ilhós',
              finalValue: 80000,
              product: { name: 'Lona' },
              snapshot: {
                computedAt,
                data: {
                  cost: 30000,
                  stages: [
                    {
                      blockId: 'b-1',
                      name: 'Impressão',
                      sector: 'Impressão',
                      cost: 30000,
                      lines: [
                        {
                          kind: 'MATERIAL',
                          resource: 'Lona 440',
                          unit: 'm²',
                          quantity: 3,
                          unitCost: 1250,
                          cost: 3750,
                          sale: 7500,
                        },
                        {
                          kind: 'MATERIAL',
                          name: 'Fixação',
                          entries: [
                            {
                              name: 'Ilhós',
                              unit: 'un',
                              quantity: 16,
                              unitCost: 10,
                              cost: 160,
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              },
              lines: [
                {
                  id: 'ln-1',
                  kind: 'LOOSE',
                  name: 'Letra caixa',
                  sector: 'Terceirizado',
                  price: 20000,
                  cost: 12000,
                  resolved: null,
                  resolvedAt: computedAt,
                },
              ],
            },
            {
              id: 'item-2',
              description: 'Cartão',
              finalValue: 20000,
              product: { name: 'Cartão' },
              snapshot: null,
              lines: [],
            },
          ],
        }),
      },
    };
    // Tributação em décimos de ponto: 100 = 10 %
    pricing = {
      chargesOf: jest
        .fn()
        .mockResolvedValue({ taxation: 100, financialCost: 0, commission: 0 }),
    };
    service = new QuotationResultService(prisma, pricing as any);
  });

  it('custo pelo retrato e pelas linhas, comissão e tributos', async () => {
    const res = await service.result('q-1');

    expect(res).toMatchObject({
      revenue: 100000,
      productionCost: 42000,
      commission: { percent: 5, value: 5000 },
      taxes: { percent: 10, value: 10000 },
      result: 43000,
      margin: 43,
    });
    const [lona, cartao] = res.items;
    expect(lona).toMatchObject({ total: 80000, cost: 42000, margin: 47.5 });
    expect(lona.lines.map((line) => line.kind)).toEqual(['STAGE', 'LOOSE']);
    expect(lona.lines[0].resolved.map((r) => [r.name, r.cost])).toEqual([
      ['Lona 440', 3750],
      ['Ilhós', 160],
    ]);
    expect(lona.lines[1].resolved).toEqual([
      expect.objectContaining({
        kind: 'OUTSOURCED',
        cost: 12000,
        sale: 20000,
      }),
    ]);
    // A venda de cada recurso, para repartir o preço do item (20/11/2026);
    // a lista informada não guarda venda
    expect(lona.lines[0].resolved.map((r) => r.sale)).toEqual([7500, null]);
    expect(res).toMatchObject({
      seller: 'Natihely',
      status: 'APPROVED',
      createdAt: computedAt.toISOString(),
      approvedAt: null,
    });
    // Sem retrato nem linha, o custo do item não é conhecido
    expect(cartao).toMatchObject({ cost: 0, costKnown: false });
  });

  describe('item sem composição com custo no cadastro (01/01/2027)', () => {
    const sale = (status: string, approvedAt: Date | null, ownCost = {}) => ({
      companyId: 'c-1',
      totalValue: 20000,
      status,
      createdAt: computedAt,
      approvedAt,
      seller: null,
      quotationPayment: { finalValue: 20000 },
      quotationProduct: [
        {
          id: 'item-t',
          description: 'Letreiro de terceiro',
          finalValue: 16000,
          linesTotal: 0,
          quantity: 1,
          ownCost: null,
          supplier: { name: 'Fornecedor A' },
          product: {
            name: 'Letreiro',
            isOutsourced: true,
            outsourcedCost: 5000,
            sector: { name: 'Serralheria' },
            suppliers: [{ name: 'Fornecedor B' }],
          },
          items: [{ unitKind: 'UNITY', quantity: 2 }],
          snapshot: null,
          lines: [],
          ...ownCost,
        },
        {
          id: 'item-m',
          description: 'ACM 3 mm · Branco',
          finalValue: 4000,
          linesTotal: 0,
          quantity: 2,
          ownCost: null,
          materialId: 'm-1',
          material: {
            name: 'ACM 3 mm',
            cost: 1000,
            unit: 'M2',
            sector: { name: 'Almoxarifado' },
          },
          materialVariation: { cost: 1200 },
          items: [],
          snapshot: null,
          lines: [],
        },
      ],
    });

    it('em digitação: o terceirizado e o material entram com o custo de hoje', async () => {
      prisma.quotation.findUnique.mockResolvedValue(sale('OPEN', null));
      const res = await service.result('q-1');

      const [third, material] = res.items;
      expect(third).toMatchObject({
        total: 16000,
        cost: 10000,
        margin: 37.5,
        costKnown: true,
      });
      expect(third.lines).toEqual([
        expect.objectContaining({
          kind: 'STAGE',
          name: 'Serralheria',
          cost: 10000,
          resolved: [
            expect.objectContaining({
              kind: 'OUTSOURCED',
              // O fornecedor escolhido no item vale antes do primeiro do produto
              name: 'Fornecedor A',
              quantity: 2,
              unit: 'un',
              unitCost: 5000,
              cost: 10000,
              sale: 16000,
            }),
          ],
        }),
      ]);
      // A variação vendida tem custo próprio: 2 × R$ 12,00
      expect(material).toMatchObject({
        total: 4000,
        cost: 2400,
        margin: 40,
        costKnown: true,
      });
      expect(material.lines[0]).toMatchObject({
        name: 'Almoxarifado',
        resolved: [
          expect.objectContaining({
            kind: 'MATERIAL',
            name: 'ACM 3 mm',
            quantity: 2,
            unit: 'm²',
            cost: 2400,
          }),
        ],
      });
      expect(res.productionCost).toBe(12400);
    });

    it('aprovada: vale o custo gravado na aprovação, não o de hoje', async () => {
      prisma.quotation.findUnique.mockResolvedValue(
        sale('APPROVED', computedAt, { ownCost: 7000 }),
      );
      const res = await service.result('q-1');

      // O cadastro hoje daria 10000; a venda foi aprovada com 7000
      expect(res.items[0]).toMatchObject({ cost: 7000, costKnown: true });
      expect(res.items[0].lines[0].resolved[0]).toMatchObject({
        cost: 7000,
        unitCost: 3500,
      });
    });

    it('aprovada antes de existir o custo gravado: continua sem custo', async () => {
      prisma.quotation.findUnique.mockResolvedValue(
        sale('APPROVED', computedAt),
      );
      const res = await service.result('q-1');

      expect(res.items.map((item) => [item.cost, item.costKnown])).toEqual([
        [0, false],
        [0, false],
      ]);
    });
  });

  it('entrega, comissão do orçamento e cobrança saem do resultado (20/11/2026)', async () => {
    const quotation = await prisma.quotation.findUnique();
    prisma.quotation.findUnique.mockResolvedValue({
      ...quotation,
      deliveryInfo: { cost: 3000 },
      quotationPayment: {
        finalValue: 100000,
        commission: { totalCommission: 2000 },
        // Cartão em 2x a 4 %: 4 % sobre 100000
        quotationInstallment: [1, 2].map(() => ({
          value: 50000,
          paymentConditionId: 'card',
          paymentCondition: {
            costType: 'PERCENT',
            installments: [
              { installment: 1, operatorFeeRate: 3 },
              { installment: 2, operatorFeeRate: 4 },
            ],
          },
        })),
      },
    });

    const res = await service.result('q-1');
    expect(res).toMatchObject({
      delivery: 3000,
      agencyCommission: 2000,
      billing: 4000,
      // 43000 de antes, menos entrega, comissão do orçamento e cobrança
      result: 34000,
    });
  });

  it('a cobrança segue a regra do repasse: % pela quantidade de parcelas, R$ por parcela', () => {
    const boleto = (value: number) => ({
      value,
      paymentConditionId: 'boleto',
      paymentCondition: {
        costType: 'VALUE' as const,
        installments: [{ installment: 1, operatorFeeRate: 350 }],
      },
    });
    const card = (value: number) => ({
      value,
      paymentConditionId: 'card',
      paymentCondition: {
        costType: 'PERCENT' as const,
        installments: [
          { installment: 1, operatorFeeRate: 2 },
          { installment: 2, operatorFeeRate: 3 },
        ],
      },
    });
    // Boleto: 3 parcelas de R$ 3,50
    expect(billingCostOf([boleto(100), boleto(100), boleto(100)])).toBe(1050);
    // Cartão em 3x sem a linha 3: vale a última (3 %)
    expect(billingCostOf([card(1000), card(1000), card(1000)])).toBe(90);
    // Entrada no boleto e o resto no cartão em 1x
    expect(billingCostOf([boleto(500), card(10000)])).toBe(550);
    expect(billingCostOf([])).toBe(0);
  });

  it('o km previsto conta cada tarefa uma vez; o rodado, cada saída fechada', async () => {
    const stop = (
      taskId: string,
      trip: number,
      status: string,
      plannedKm: number,
      km: number | null,
    ) => ({
      taskId,
      plannedKm,
      km,
      description: taskId,
      trip: { number: trip, status },
    });
    prisma.productionTripStop.findMany.mockResolvedValue([
      // A instalação não feita na saída 1 e reagendada na saída 2
      stop('instalar', 1, 'DONE', 10.1, 10.1),
      stop('instalar', 2, 'DONE', 10.1, 9.9),
      stop('entregar', 2, 'DONE', 10.1, 10.1),
      stop('medir', 3, 'SCHEDULED', 9.8, null),
    ]);
    const res = await service.result('q-1');
    // Antes: 40,1 (a instalação duas vezes) e 30.000000000000004
    expect(res.vehicleKm).toMatchObject({ planned: 30, driven: 30.1 });
    expect(res.vehicleKm!.stops.map((row) => row.driven)).toEqual([
      10.1,
      9.9,
      10.1,
      null,
    ]);
  });

  it('orçamento inexistente: 404', async () => {
    prisma.quotation.findUnique.mockResolvedValue(null);
    await expect(service.result('q-9')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
