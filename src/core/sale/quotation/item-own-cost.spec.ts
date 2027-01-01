import { ownCostOf } from './item-own-cost';

/**
 * O custo do item sem composição (01/01/2027): o do fornecedor no produto
 * terceirizado e o do cadastro no material de venda direta.
 */
describe('ownCostOf', () => {
  it('terceirizado por unidade: custo do fornecedor × a quantidade vendida', () => {
    expect(
      ownCostOf({
        quantity: 1,
        product: { isOutsourced: true, outsourcedCost: 5000 },
        items: [{ unitKind: 'UNITY', quantity: 2 }],
      }),
    ).toEqual({ kind: 'OUTSOURCED', cost: 10000, quantity: 2, unit: 'un' });
  });

  it('terceirizado por m²: o custo por unidade bruta × a medida vendida', () => {
    // R$ 50,00 por m² = 0,005 centavo por mm²; 3 peças de 1 × 2 m = 6 m²
    expect(
      ownCostOf({
        quantity: 1,
        product: { isOutsourced: true, outsourcedCost: 0.005 },
        items: [{ unitKind: 'AREA', quantity: 3, width: 1000, height: 2000 }],
      }),
    ).toEqual({ kind: 'OUTSOURCED', cost: 30000, quantity: 6, unit: 'm²' });
  });

  it('terceirizado sem linha de cobrança: a quantidade do item', () => {
    expect(
      ownCostOf({
        quantity: 4,
        product: { isOutsourced: true, outsourcedCost: 250 },
        items: [],
      }),
    ).toEqual({ kind: 'OUTSOURCED', cost: 1000, quantity: 4, unit: 'un' });
  });

  it('material de venda direta: o custo da variação vale antes do custo do material', () => {
    const material = { cost: 1000, unit: 'M2' };
    expect(ownCostOf({ quantity: 2, materialId: 'm-1', material })).toEqual({
      kind: 'MATERIAL',
      cost: 2000,
      quantity: 2,
      unit: 'm²',
    });
    expect(
      ownCostOf({
        quantity: 2,
        materialId: 'm-1',
        material,
        materialVariation: { cost: 1250.5 },
      }),
    ).toEqual({ kind: 'MATERIAL', cost: 2501, quantity: 2, unit: 'm²' });
  });

  it('custo que a empresa não informou não é inventado', () => {
    expect(
      ownCostOf({
        quantity: 1,
        product: { isOutsourced: true, outsourcedCost: null },
        items: [{ unitKind: 'UNITY', quantity: 2 }],
      }),
    ).toBeNull();
    expect(
      ownCostOf({ quantity: 3, materialId: 'm-1', material: { cost: null } }),
    ).toBeNull();
  });

  it('produto comum, com ou sem composição, não tem custo próprio', () => {
    expect(
      ownCostOf({
        quantity: 1,
        product: { isOutsourced: false, outsourcedCost: null },
        items: [{ unitKind: 'UNITY', quantity: 2 }],
      }),
    ).toBeNull();
  });
});
