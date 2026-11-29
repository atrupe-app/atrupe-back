import { ProductRow } from './assembly-graph';
import {
  chargeBreakdown,
  followCharges,
  soldAmounts,
} from './charge-breakdown';

type Item = ProductRow['items'][number];
const item = (data: Partial<Item> & { id: string; name: string }): Item =>
  ({
    position: 0,
    unitKind: 'UNITY',
    unitCost: null,
    width: null,
    height: null,
    length: null,
    volume: null,
    weight: null,
    distance: null,
    duration: null,
    ...data,
  }) as Item;

// Carro adesivado: Adesivo por m² (R$ 90,00 o m²) e Instalação por hora
// (R$ 80,00 a hora)
const adesivo = item({
  id: 'adesivo',
  name: 'Adesivo',
  unitKind: 'AREA',
  unitCost: 9000 / 1_000_000,
  width: 1000,
  height: 1000,
});
const instalacao = item({
  id: 'instalacao',
  name: 'Instalação',
  position: 1,
  unitKind: 'DURATION',
  unitCost: 8000 / 3600,
  duration: 3600,
});

describe('custo por cobrança', () => {
  it('com uma cobrança só, todas as etapas são dela, ligadas ou não', () => {
    const result = chargeBreakdown(
      [adesivo],
      [
        { id: 'a', cost: 3000, sale: 6000, chargeItemId: null },
        { id: 'b', cost: 1000, sale: 2000, chargeItemId: 'outra' },
      ],
      { adesivo: 2 },
    );
    expect(result.charges).toEqual([
      expect.objectContaining({
        id: 'adesivo',
        stages: 2,
        cost: 4000,
        sale: 8000,
        amount: 2,
        suggestedUnitPrice: 4000,
        priceForMeasure: 18000,
      }),
    ]);
    expect(result.unassigned).toEqual({ stages: 0, cost: 0, sale: 0 });
  });

  it('com duas, cada linha recebe o custo das etapas ligadas a ela', () => {
    const result = chargeBreakdown(
      [instalacao, adesivo],
      [
        { id: 'impressao', cost: 30000, sale: 60000, chargeItemId: 'adesivo' },
        { id: 'aplicar', cost: 12000, sale: 24000, chargeItemId: 'instalacao' },
      ],
      { adesivo: 10, instalacao: 4 },
    );
    // Na ordem do cadastro
    expect(result.charges.map((charge) => charge.id)).toEqual([
      'adesivo',
      'instalacao',
    ]);
    expect(result.charges[0]).toMatchObject({
      cost: 30000,
      sale: 60000,
      suggestedUnitPrice: 6000,
      priceForMeasure: 90000,
      margin: 66.7,
    });
    expect(result.charges[1]).toMatchObject({
      cost: 12000,
      sale: 24000,
      suggestedUnitPrice: 6000,
      priceForMeasure: 32000,
      margin: 62.5,
    });
  });

  it('a etapa sem cobrança não empresta o custo a nenhuma linha (C6)', () => {
    const result = chargeBreakdown(
      [adesivo, instalacao],
      [
        { id: 'impressao', cost: 30000, sale: 60000, chargeItemId: 'adesivo' },
        { id: 'criacao', cost: 5000, sale: 9000, chargeItemId: null },
        { id: 'antiga', cost: 100, sale: 200, chargeItemId: 'apagada' },
      ],
    );
    expect(result.unassigned).toEqual({ stages: 2, cost: 5100, sale: 9200 });
    expect(result.charges[0].cost).toBe(30000);
    // Sem etapa, não há sugerido para adotar
    expect(result.charges[1]).toMatchObject({
      stages: 0,
      cost: 0,
      suggestedUnitPrice: null,
      margin: null,
    });
  });

  it('sem quantidade informada, vale a medida padrão do cadastro', () => {
    const result = chargeBreakdown(
      [adesivo, instalacao],
      [{ id: 'aplicar', cost: 6000, sale: 12000, chargeItemId: 'instalacao' }],
    );
    // 1 m² e 1 h
    expect(result.charges.map((charge) => charge.amount)).toEqual([1, 1]);
    expect(result.charges[1].suggestedUnitPrice).toBe(12000);
  });
});

describe('a etapa segue a cobrança que a paga', () => {
  const rules = {
    quantityMode: 'HIDDEN_ONE',
    followsBase: false,
    dimension: 'NONE',
    timeField: true,
    timeFieldDefault: 60,
    extraField: 'NONE',
    extraFieldName: '',
    extraFieldDefault: 0,
    descriptionEditable: false,
  };
  const ilhos = item({ id: 'ilhos', name: 'Ilhós', position: 2 });
  const engine = () =>
    ({
      blocks: [
        { id: 'impressao', originalRules: { ...rules }, localRules: null },
        { id: 'aplicar', originalRules: { ...rules }, localRules: null },
        { id: 'ilhoses', originalRules: { ...rules }, localRules: null },
      ],
    }) as never as Parameters<typeof followCharges>[0];
  const links = new Map<string, string | null>([
    ['impressao', 'adesivo'],
    ['aplicar', 'instalacao'],
    ['ilhoses', 'ilhos'],
  ]);

  it('por hora, o tempo da etapa é o vendido; por unidade, a quantidade', () => {
    const result = followCharges(
      engine(),
      [adesivo, instalacao, ilhos],
      links,
      { instalacao: 4, ilhos: 20, adesivo: 10 },
    );
    const [impressao, aplicar, ilhoses] = result.blocks;
    // A principal não muda: a medida dela já é a da composição
    expect(impressao.originalRules.timeFieldDefault).toBe(60);
    expect(impressao.chargeQuantity).toBeUndefined();
    expect(aplicar.originalRules.timeFieldDefault).toBe(240);
    expect(ilhoses.chargeQuantity).toBe(20);
  });

  it('sem quantidade vendida ou com uma cobrança só, fica o cadastro', () => {
    const none = followCharges(engine(), [adesivo, instalacao], links, {});
    expect(none.blocks[1].originalRules.timeFieldDefault).toBe(60);
    const single = followCharges(engine(), [instalacao], links, {
      instalacao: 4,
    });
    expect(single.blocks[1].originalRules.timeFieldDefault).toBe(60);
  });

  it('soma o que o item vendeu de cada cobrança, em unidade comercial', () => {
    expect(
      soldAmounts(2, [
        {
          productItemId: 'adesivo',
          unitKind: 'AREA',
          quantity: 1,
          width: 2000,
          height: 2500,
        },
        {
          productItemId: 'instalacao',
          unitKind: 'DURATION',
          quantity: 1,
          duration: 4 * 3600,
        },
        { productItemId: 'ilhos', unitKind: 'UNITY', quantity: 10 },
      ]),
      // Por unidade do produto, vezes as 2 unidades
    ).toEqual({ adesivo: 10, instalacao: 8, ilhos: 20 });
    // No item de uma linha só, a quantidade da linha já é o total
    expect(
      soldAmounts(3, [
        { productItemId: 'ilhos', unitKind: 'UNITY', quantity: 12 },
      ]),
    ).toEqual({ ilhos: 12 });
  });
});
