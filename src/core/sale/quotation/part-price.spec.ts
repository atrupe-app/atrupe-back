import {
  PART_VARIATION_NOT_FOUND,
  PART_WITHOUT_PRICE,
  PartProduct,
  partAmount,
  partMeasureOf,
  partVariationRequired,
  pricePart,
} from './part-price';

/**
 * O acabamento do LITE é um produto acrescentado dentro do item (Maicol,
 * 15/12/2026): o preço dele sai da tabela completa do cadastro.
 */
describe('pricePart', () => {
  const product = (over: Partial<PartProduct> = {}): PartProduct => ({
    name: 'Laminação',
    unitKind: 'UNITY',
    rawUnitCost: 50,
    single: true,
    minQuantity: null,
    variations: [],
    tiers: [],
    ...over,
  });
  const units = (quantity: number) => ({ quantity, width: 0, height: 0 });

  it('sem tabela, cobra o preço do cadastro pela quantidade', () => {
    expect(pricePart(product(), null, units(200))).toEqual({
      name: 'Laminação',
      variationId: null,
      unitPrice: 50,
      price: 10000,
      tierFrom: null,
      minimum: null,
      format: null,
    });
  });

  it('a faixa de quantidade do produto vale no lugar do preço do cadastro', () => {
    const tiers = [
      { from: 100, unitPrice: 40 },
      { from: 500, unitPrice: 25 },
    ];
    expect(pricePart(product({ tiers }), null, units(50)).price).toBe(2500);
    const middle = pricePart(product({ tiers }), null, units(100));
    expect(middle).toMatchObject({ unitPrice: 40, price: 4000, tierFrom: 100 });
    const top = pricePart(product({ tiers }), null, units(700));
    expect(top).toMatchObject({ unitPrice: 25, price: 17500, tierFrom: 500 });
  });

  it('a variação cobra o preço dela e leva o nome', () => {
    const variations = [
      { id: 'v-1', name: 'Fosca', unitPrice: 80, tiers: [] },
      { id: 'v-2', name: 'Brilho', unitPrice: null, tiers: [] },
    ];
    expect(pricePart(product({ variations }), 'v-1', units(10))).toMatchObject({
      name: 'Laminação · Fosca',
      variationId: 'v-1',
      price: 800,
    });
    // Sem preço próprio, vale o do produto
    expect(pricePart(product({ variations }), 'v-2', units(10)).price).toBe(
      500,
    );
  });

  it('a variação usa as faixas dela, e não as do produto', () => {
    const variations = [
      {
        id: 'v-1',
        name: 'Fosca',
        unitPrice: 80,
        tiers: [{ from: 100, unitPrice: 60 }],
      },
      { id: 'v-2', name: 'Brilho', unitPrice: 70, tiers: [] },
    ];
    const tiers = [{ from: 100, unitPrice: 10 }];
    const own = pricePart(product({ variations, tiers }), 'v-1', units(100));
    expect(own).toMatchObject({ unitPrice: 60, tierFrom: 100 });
    const none = pricePart(product({ variations, tiers }), 'v-2', units(100));
    expect(none).toMatchObject({ unitPrice: 70, tierFrom: null });
  });

  it('o produto com variações pede a escolha', () => {
    const variations = [{ id: 'v-1', name: 'Fosca', unitPrice: 80, tiers: [] }];
    expect(() => pricePart(product({ variations }), null, units(1))).toThrow(
      partVariationRequired('Laminação'),
    );
    expect(() => pricePart(product({ variations }), 'v-9', units(1))).toThrow(
      PART_VARIATION_NOT_FOUND,
    );
  });

  it('abaixo da quantidade mínima, cobra o mínimo', () => {
    const below = pricePart(product({ minQuantity: 100 }), null, units(30));
    expect(below).toMatchObject({ price: 5000, minimum: 100 });
    const above = pricePart(product({ minQuantity: 100 }), null, units(130));
    expect(above).toMatchObject({ price: 6500, minimum: null });
  });

  it('abaixo do mínimo, vale o preço da faixa do mínimo', () => {
    const tiers = [
      { from: 500, unitPrice: 40 },
      { from: 1000, unitPrice: 30 },
    ];
    const priced = pricePart(
      product({ minQuantity: 500, tiers }),
      null,
      units(200),
    );
    // Pediu 200 com tiragem mínima de 500: paga os 500 da faixa de 500
    expect(priced).toMatchObject({
      unitPrice: 40,
      price: 20000,
      tierFrom: 500,
      minimum: 500,
      format: null,
    });
  });

  it('por m², o preço e o mínimo valem na área', () => {
    const area = product({
      name: 'Plastificação',
      unitKind: 'AREA',
      rawUnitCost: 0.003, // R$ 30,00 o m²
      minQuantity: 1,
    });
    const big = pricePart(area, null, {
      quantity: 2,
      width: 2000,
      height: 1000,
    });
    expect(big).toMatchObject({ unitPrice: 3000, price: 12000, minimum: null });
    const small = pricePart(area, null, {
      quantity: 1,
      width: 500,
      height: 500,
    });
    expect(small).toMatchObject({ price: 3000, minimum: 1 });
  });

  it('preço zero vale: o acabamento incluso entra sem somar', () => {
    const free = pricePart(product({ rawUnitCost: 0 }), null, units(500));
    expect(free).toMatchObject({ unitPrice: 0, price: 0 });
  });

  it('sem preço informado, recusa', () => {
    expect(() =>
      pricePart(product({ rawUnitCost: null }), null, units(1)),
    ).toThrow(PART_WITHOUT_PRICE);
  });

  it('no produto de várias linhas, variação, faixa e mínimo não valem', () => {
    const multi = product({
      single: false,
      minQuantity: 100,
      tiers: [{ from: 1, unitPrice: 1 }],
      variations: [{ id: 'v-1', name: 'Fosca', unitPrice: 80, tiers: [] }],
    });
    expect(pricePart(multi, null, units(10))).toMatchObject({
      price: 500,
      tierFrom: null,
      minimum: null,
      format: null,
    });
  });
  // Preço do complemento por tamanho da folha (Maicol, 23/12/2026)
  describe('por tamanho da folha', () => {
    const plastificacao = product({
      name: 'Plastificação fina',
      rawUnitCost: 1200,
      formatPrices: [
        { format: 'A4', unitPrice: 1000 },
        { format: 'A3', unitPrice: 1500 },
      ],
    });

    it('5 folhas A4 a R$ 10,00 dão R$ 50,00', () => {
      const priced = pricePart(plastificacao, null, units(5), 'A4');
      expect(priced.price).toBe(5000);
      expect(priced.format).toBe('A4');
    });

    it('5 folhas A3 a R$ 15,00 dão R$ 75,00', () => {
      expect(pricePart(plastificacao, null, units(5), 'A3').price).toBe(7500);
    });

    it('tamanho sem preço na tabela usa o preço do cadastro', () => {
      const priced = pricePart(plastificacao, null, units(5), '330x480');
      expect(priced.price).toBe(6000);
      expect(priced.format).toBeNull();
    });

    it('item sem papel usa o preço do cadastro', () => {
      expect(pricePart(plastificacao, null, units(5), null).price).toBe(6000);
      expect(pricePart(plastificacao, null, units(5)).price).toBe(6000);
    });

    it('com preço do tamanho, a faixa de quantidade não entra', () => {
      const both = product({
        formatPrices: [{ format: 'A4', unitPrice: 1000 }],
        tiers: [{ from: 1, unitPrice: 10 }],
      });
      const sized = pricePart(both, null, units(5), 'A4');
      expect(sized.price).toBe(5000);
      expect(sized.tierFrom).toBeNull();
      expect(pricePart(both, null, units(5), 'A3').price).toBe(50);
    });
  });
});

/**
 * O processo vendido por metro linear pode contar o contorno da peça
 * (30/12/2026): um banner de 0,60 × 0,90 m tem 0,60 m de largura e 3 m de
 * perímetro.
 */
describe('o metro linear pelo perímetro do item', () => {
  const banner = { quantity: 2, width: 600, height: 900 };

  it('pela largura, a medida da linha é a do item', () => {
    expect(partMeasureOf('LENGTH', banner)).toEqual(banner);
    expect(partMeasureOf('LENGTH', banner, 'WIDTH')).toEqual(banner);
    expect(partAmount('LENGTH', partMeasureOf('LENGTH', banner))).toBe(0.6);
  });

  it('pelo perímetro, o comprimento da linha é o contorno: os quatro lados', () => {
    const measure = partMeasureOf('LENGTH', banner, 'PERIMETER');
    expect(measure).toEqual({ quantity: 2, width: 3000, height: 0 });
    expect(partAmount('LENGTH', measure)).toBe(3);
  });

  it('só vale no metro linear: por área e por unidade nada muda', () => {
    expect(partMeasureOf('AREA', banner, 'PERIMETER')).toEqual(banner);
    expect(partMeasureOf('UNITY', banner, 'PERIMETER')).toEqual({
      quantity: 2,
      width: 0,
      height: 0,
    });
  });

  it('o preço é o do metro vezes o contorno e a quantidade, com o mínimo do cadastro', () => {
    const product: PartProduct = {
      name: 'Bainha',
      unitKind: 'LENGTH',
      // R$ 5,00 por metro: centavos por mm
      rawUnitCost: 0.5,
      single: true,
      minQuantity: null,
      variations: [],
      tiers: [],
    };
    const measure = partMeasureOf('LENGTH', banner, 'PERIMETER');
    // 3 m × 2 peças × R$ 5,00
    expect(pricePart(product, null, measure).price).toBe(3000);
    // Mínimo de 10 m: cobra os 10 m
    expect(
      pricePart({ ...product, minQuantity: 10 }, null, measure),
    ).toMatchObject({ price: 5000, minimum: 10 });
  });
});
