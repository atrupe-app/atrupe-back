import {
  minimumCharge,
  priceMultiRowItem,
  priceSimpleItem,
} from './item-price';

describe('priceSimpleItem: a conta do formulário do item no servidor', () => {
  // R$ 100,00 o m² = 10.000 centavos por 1.000.000 mm²
  const perMm2 = 10_000 / 1_000_000;

  it('item em m²: preço do m² × a área × a quantidade', () => {
    const price = priceSimpleItem({
      unitKind: 'AREA',
      catalogUnitCost: perMm2,
      measure: { width: 300, height: 400 },
      quantity: 200,
    });

    // 0,12 m² × 200 = 24 m² × R$ 100 = R$ 2.400,00
    expect(price).toEqual(
      expect.objectContaining({
        unitPrice: 10_000,
        soldQuantity: 24,
        chargedQuantity: 24,
        total: 240_000,
        rules: [],
      }),
    );
  });

  it('abaixo da quantidade mínima (0,5 m²): cobra o mínimo, igual à tela', () => {
    const price = priceSimpleItem({
      unitKind: 'AREA',
      catalogUnitCost: perMm2,
      measure: { width: 300, height: 300 },
      quantity: 1,
      minQuantity: 0.5,
    });

    expect(price.soldQuantity).toBeCloseTo(0.09);
    expect(price.chargedQuantity).toBe(0.5);
    expect(price.total).toBe(5_000);
    expect(price.rules).toEqual(['quantidade mínima de 0,5 m²']);
  });

  it('preço com fração de centavo: o total do pedido é que se arredonda', () => {
    // 1.000 cartões a R$ 0,105 (10,5 centavos): R$ 105,00, e não R$ 100 nem R$ 110
    const tiered = priceSimpleItem({
      unitKind: 'UNITY',
      catalogUnitCost: 20,
      measure: {},
      quantity: 1000,
      tiers: [
        { from: 100, unitPrice: 12.3 },
        { from: 1000, unitPrice: 10.5 },
      ],
    });
    expect(tiered.total).toBe(10_500);
    // Na tela o unitário aparece com duas casas
    expect(tiered.unitPrice).toBe(11);

    // 333 unidades a R$ 0,0644: R$ 21,4452 vira R$ 21,45
    const variation = priceSimpleItem({
      unitKind: 'UNITY',
      catalogUnitCost: 20,
      measure: {},
      quantity: 333,
      variation: { name: 'Couché 300 g · 4x4', unitPrice: 6.44 },
    });
    expect(variation.total).toBe(2_145);
  });

  it('abaixo da tiragem mínima, vale o preço da faixa do mínimo', () => {
    // Pediu 200 com tiragem mínima de 500: paga os 500 da faixa de 500
    const price = priceSimpleItem({
      unitKind: 'UNITY',
      catalogUnitCost: 100,
      measure: {},
      quantity: 200,
      minQuantity: 500,
      tiers: [
        { from: 500, unitPrice: 80 },
        { from: 1000, unitPrice: 70 },
      ],
    });

    expect(price.unitPrice).toBe(80);
    expect(price.chargedQuantity).toBe(500);
    expect(price.total).toBe(40_000);
    expect(price.rules).toEqual(['faixa 500+', 'quantidade mínima de 500 un']);
  });

  it('faixa de quantidade: o preço da maior faixa alcançada', () => {
    const price = priceSimpleItem({
      unitKind: 'UNITY',
      catalogUnitCost: 120,
      measure: {},
      quantity: 150,
      tiers: [
        { from: 1, unitPrice: 120 },
        { from: 100, unitPrice: 90 },
        { from: 500, unitPrice: 70 },
      ],
    });

    expect(price.unitPrice).toBe(90);
    expect(price.total).toBe(13_500);
    expect(price.rules).toEqual(['faixa 100+']);
  });

  it('variação com preço vale no lugar do produto e as faixas não se aplicam', () => {
    const price = priceSimpleItem({
      unitKind: 'UNITY',
      catalogUnitCost: 2_000,
      measure: {},
      quantity: 10,
      variation: { name: 'G', unitPrice: 2_500 },
      tiers: [{ from: 1, unitPrice: 1_000 }],
    });

    expect(price.total).toBe(25_000);
    expect(price.rules).toEqual(['variação G']);
  });

  it('variação sem preço usa o preço do produto', () => {
    const price = priceSimpleItem({
      unitKind: 'UNITY',
      catalogUnitCost: 2_000,
      measure: {},
      quantity: 2,
      variation: { name: 'Azul', unitPrice: null },
    });

    expect(price.total).toBe(4_000);
  });

  it('sem preço no cadastro: nulo', () => {
    expect(
      priceSimpleItem({
        unitKind: 'UNITY',
        catalogUnitCost: null,
        measure: {},
        quantity: 1,
      }),
    ).toBeNull();
  });
});

describe('priceMultiRowItem', () => {
  it('cada linha na medida do cadastro × a quantidade do item', () => {
    expect(
      priceMultiRowItem(
        [
          { unitKind: 'UNITY', unitCost: 1_000, quantity: 1 },
          {
            unitKind: 'AREA',
            unitCost: 0.01,
            width: 1000,
            height: 500,
            quantity: 1,
          },
        ],
        3,
      ),
    ).toBe(3_000 + 15_000);
  });
});

describe('minimumCharge: o item que chegou sem a quantidade mínima', () => {
  // R$ 100,00 o m², mínimo de 0,5 m²
  const base = {
    unitKind: 'AREA',
    unitCost: 10_000 / 1_000_000,
    measure: { width: 200, height: 300 },
    quantity: 1,
    minQuantity: 0.5,
  };

  it('0,2 × 0,3 m valendo preço × medida (R$ 6,00): cobra o mínimo (R$ 50,00)', () => {
    expect(minimumCharge({ ...base, total: 600 })).toBe(5_000);
  });

  it('o valor que já veio com o mínimo fica', () => {
    expect(minimumCharge({ ...base, total: 5_000 })).toBeNull();
  });

  it('o valor digitado pelo vendedor não é preço × medida e fica', () => {
    expect(minimumCharge({ ...base, total: 3_000 })).toBeNull();
  });

  it('a medida no mínimo ou acima dele não muda', () => {
    expect(
      minimumCharge({
        ...base,
        measure: { width: 1000, height: 500 },
        total: 5_000,
      }),
    ).toBeNull();
    expect(
      minimumCharge({
        ...base,
        measure: { width: 1000, height: 1000 },
        total: 10_000,
      }),
    ).toBeNull();
  });

  it('produto sem mínimo, item sem preço ou sem valor: nada a corrigir', () => {
    expect(
      minimumCharge({ ...base, minQuantity: null, total: 600 }),
    ).toBeNull();
    expect(minimumCharge({ ...base, unitCost: 0, total: 0 })).toBeNull();
    expect(minimumCharge({ ...base, total: undefined })).toBeNull();
  });

  it('por unidade: 3 unidades com mínimo de 5 valem as 5', () => {
    expect(
      minimumCharge({
        unitKind: 'UNITY',
        unitCost: 200,
        measure: {},
        quantity: 3,
        minQuantity: 5,
        total: 600,
      }),
    ).toBe(1_000);
  });
});
