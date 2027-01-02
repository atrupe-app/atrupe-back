import {
  itemProductName,
  itemValuesOf,
  kindTotalsOf,
  materialItemName,
  snapshotStages,
  soldItemCost,
  soldItemOf,
  soldItemUnknownCostValue,
  splitByKind,
} from './item-origin';

describe('item sem produto (Fase 4.4 e 4.5)', () => {
  it('o produto soma as linhas de composição, como antes', () => {
    expect(
      itemValuesOf({
        productId: 'p-1',
        quantity: 2,
        totalValue: 999,
        items: [
          { unitCost: 100, totalValue: 400, productItem: { salePrice: 200 } },
          { unitCost: 50, totalValue: 100, salePrice: 50 },
        ],
      }),
    ).toEqual({ unitValue: 150, totalValue: 500, originalValue: 250 });
  });

  it('o material tem o valor no item e o preço por unidade da venda', () => {
    expect(
      itemValuesOf({
        productId: null,
        quantity: 4,
        totalValue: 1000,
        unitPrice: 250,
        items: [],
      }),
    ).toEqual({ unitValue: 250, totalValue: 1000, originalValue: 250 });
  });

  it('o item montado, sem preço por unidade, divide o valor pela quantidade', () => {
    expect(
      itemValuesOf({
        productId: null,
        quantity: 3,
        totalValue: 900,
        items: [],
      }),
    ).toEqual({ unitValue: 300, totalValue: 900, originalValue: 300 });
  });

  it('nome do material com a variação; sem produto, o nome vem do material ou da descrição', () => {
    expect(
      materialItemName({ name: 'Lona 440' }, { brand: 'Marca X', color: '' }),
    ).toBe('Lona 440 · Marca X');
    expect(materialItemName({ name: 'Lona 440' }, null)).toBe('Lona 440');
    expect(
      itemProductName({
        product: null,
        material: { name: 'Lona 440' },
        materialVariation: { brand: 'X', color: 'Azul' },
      }),
    ).toBe('Lona 440 · X Azul');
    expect(itemProductName({ product: null, description: 'Placa' })).toBe(
      'Placa',
    );
    expect(
      itemProductName({ product: { name: 'Banner' }, description: 'Outro' }),
    ).toBe('Banner');
  });

  it('nos relatórios, cada tipo tem a própria chave', () => {
    expect(
      soldItemOf({ productId: 'p-1', product: { name: 'Banner' } }),
    ).toEqual({ key: 'p:p-1', name: 'Banner', type: 'Produto' });
    expect(
      soldItemOf({
        productId: null,
        materialId: 'm-1',
        materialVariationId: null,
        material: { name: 'Lona' },
      }),
    ).toEqual({ key: 'm:m-1:', name: 'Lona', type: 'Material' });
    expect(soldItemOf({ productId: null, description: ' Placa ' })).toEqual({
      key: 'c:placa',
      name: 'Placa',
      type: 'Item montado',
    });
  });
});

describe('o custo gravado do item vendido (01/01/2027)', () => {
  const snapshot = {
    data: {
      stages: [
        { sectorId: 's-1', sale: 7000, cost: 3000 },
        { sectorId: null, sale: 0, cost: 500 },
      ],
    },
  };

  it('as etapas do retrato dizem o setor, a venda e o custo', () => {
    expect(snapshotStages(snapshot.data)).toMatchObject([
      { sectorId: 's-1', sale: 7000, cost: 3000 },
      { sectorId: null, sale: 0, cost: 500 },
    ]);
    // O retrato antigo, sem custo por etapa, não quebra a conta
    expect(snapshotStages({ stages: [{ sale: 100 }] })).toMatchObject([
      { sectorId: null, sale: 100, cost: 0 },
    ]);
  });

  // No resultado por setor, o material e o terceirizado saem separados do
  // trabalho do setor (máquina e mão de obra), como no legado
  it('cada etapa diz quanto é trabalho do setor, material e terceirizado', () => {
    const [stage] = snapshotStages({
      stages: [
        {
          sectorId: 's-1',
          sale: 10000,
          cost: 4500,
          lines: [
            { kind: 'MACHINE', sale: 4000, cost: 1000 },
            { kind: 'LABOR', sale: 2000, cost: 1000 },
            { kind: 'MATERIAL', sale: 3000, cost: 2000 },
            { kind: 'OUTSOURCED', sale: 1000, cost: 500 },
          ],
        },
      ],
    });
    expect(stage.kinds).toEqual({
      WORK: { sale: 6000, cost: 2000 },
      MATERIAL: { sale: 3000, cost: 2000 },
      OUTSOURCED: { sale: 1000, cost: 500 },
    });
    // O item foi vendido por R$ 50: a mesma proporção da venda de cada parte
    expect(splitByKind(5000, stage.kinds)).toEqual({
      WORK: 3000,
      MATERIAL: 1500,
      OUTSOURCED: 500,
    });
    // O custo, na proporção do custo de cada parte
    expect(splitByKind(4500, stage.kinds, 'cost')).toEqual({
      WORK: 2000,
      MATERIAL: 2000,
      OUTSOURCED: 500,
    });
  });

  it('sem venda nas linhas reparte pelo custo; sem nada, é trabalho do setor', () => {
    // O processo de preço tabelado: as linhas só têm custo
    const tabled = kindTotalsOf([
      { kind: 'MACHINE', cost: 300 },
      { kind: 'MATERIAL', cost: 100 },
    ]);
    expect(splitByKind(1000, tabled)).toEqual({
      WORK: 750,
      MATERIAL: 250,
      OUTSOURCED: 0,
    });
    // O que não se sabe do que é feito não vira material
    expect(splitByKind(1000, kindTotalsOf(null))).toEqual({
      WORK: 1000,
      MATERIAL: 0,
      OUTSOURCED: 0,
    });
  });

  it('soma as etapas do retrato e as linhas acrescentadas', () => {
    expect(
      soldItemCost({ snapshot, lines: [{ cost: 1200 }, { cost: null }] }),
    ).toBe(4700);
  });

  it('sem composição, vale o custo gravado do terceirizado ou do material', () => {
    expect(soldItemCost({ ownCost: 10000, lines: [] })).toBe(10000);
    expect(soldItemCost({ ownCost: 10000, lines: [{ cost: 300 }] })).toBe(
      10300,
    );
    // Com composição, o custo é o do retrato: o próprio não soma por cima
    expect(soldItemCost({ ownCost: 10000, snapshot })).toBe(3500);
  });

  it('sem retrato, sem custo próprio e sem linha: não é conhecido', () => {
    expect(soldItemCost({})).toBeNull();
    expect(
      soldItemCost({ ownCost: null, snapshot: null, lines: [] }),
    ).toBeNull();
  });

  // Maicol, 02/01/2027: o relatório mostra um traço e avisa quanto das
  // vendas está sem custo, em vez de contar custo zero
  it('sem retrato e sem custo gravado, a venda do próprio item está sem custo conhecido', () => {
    // Produto sem composição e sem custo no cadastro: a venda inteira
    expect(soldItemUnknownCostValue({ finalValue: 10000 })).toBe(10000);
    // A venda antiga, que só gravou o valor do item
    expect(
      soldItemUnknownCostValue({ finalValue: null, totalValue: 400 }),
    ).toBe(400);
    // A linha acrescentada tem o custo dela: fica fora
    expect(
      soldItemUnknownCostValue({
        finalValue: 13000,
        snapshot: null,
        lines: [{ price: 3000 }],
      }),
    ).toBe(10000);
    // Só linhas: nada do próprio item a avisar
    expect(
      soldItemUnknownCostValue({ finalValue: 3000, lines: [{ price: 3000 }] }),
    ).toBe(0);
  });

  it('com retrato ou com custo gravado, o custo é conhecido', () => {
    expect(soldItemUnknownCostValue({ finalValue: 10000, snapshot })).toBe(0);
    expect(soldItemUnknownCostValue({ finalValue: 10000, ownCost: 6000 })).toBe(
      0,
    );
    // Custo gravado zero também é custo informado
    expect(soldItemUnknownCostValue({ finalValue: 10000, ownCost: 0 })).toBe(0);
  });
});
