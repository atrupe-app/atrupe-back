import { compositionPriceOf, priceChanged } from './composition-price';

/** O preço que acompanha a composição (DC-14; Maicol, 29/12/2026). */
describe('compositionPriceOf', () => {
  const product = (extra: Record<string, unknown> = {}) =>
    ({
      priceFromComposition: true,
      structure: 'STANDARD',
      minQuantity: null,
      // R$ 45,00 o m² no cadastro
      items: [{ id: 'i-1', unitKind: 'AREA', unitCost: 0.0045 }],
      priceTiers: [],
      variations: [],
      ...extra,
    }) as any;
  const computed = (extra: Record<string, unknown> = {}) =>
    ({
      suggestedPrice: 12000,
      cost: 7000,
      saleAmount: 2,
      measure: { quantity: 1, width: 2000, height: 1000 },
      ...extra,
    }) as any;

  it('o item vale o que a composição calcula na medida dele', () => {
    const price = compositionPriceOf(product(), computed())!;
    expect(price.total).toBe(12000);
    // R$ 60,00 o m², por mm²
    expect(price.unitCost).toBeCloseTo(0.006, 10);
  });

  it('o preço tabelado fica: sem usar o sugerido, com variação ou mais de uma cobrança', () => {
    const line = { id: 'i-2', unitKind: 'DURATION', unitCost: 1 };
    for (const extra of [
      { priceFromComposition: false },
      { variations: [{ id: 'v-1' }] },
      { items: [product().items[0], line] },
      { structure: 'SHEET' },
    ]) {
      expect(compositionPriceOf(product(extra), computed())).toBeNull();
    }
  });

  it('a faixa de quantidade vale no lugar da composição', () => {
    const tiered = product({ priceTiers: [{ from: 10, unitPrice: 4000 }] });
    expect(compositionPriceOf(tiered, computed())).not.toBeNull();
    expect(
      compositionPriceOf(
        tiered,
        computed({ measure: { quantity: 10, width: 1, height: 1 } }),
      ),
    ).toBeNull();
  });

  it('o sugerido que não passa do custo não é preço', () => {
    expect(
      compositionPriceOf(product(), computed({ suggestedPrice: 7000 })),
    ).toBeNull();
  });

  it('o que foi escolhido na lista entra no preço', () => {
    expect(
      compositionPriceOf(product(), computed(), { cost: 500, sale: 1000 })!
        .total,
    ).toBe(13000);
  });

  it('abaixo do mínimo, não sai por menos que o mínimo do cadastro', () => {
    const small = computed({
      suggestedPrice: 1000,
      cost: 500,
      saleAmount: 0.2,
    });
    const price = compositionPriceOf(product({ minQuantity: 0.5 }), small)!;
    // 0,5 m² a R$ 45,00
    expect(price.total).toBe(2250);
    // A tela multiplica o unitário pela quantidade mínima
    expect(price.unitCost * 500_000).toBeCloseTo(2250, 6);
    // O preparo já deixou o item acima do mínimo: vale a composição
    expect(
      compositionPriceOf(product({ minQuantity: 0.5 }), {
        ...small,
        suggestedPrice: 5000,
      })!.total,
    ).toBe(5000);
  });

  it('por metro, o valor por unidade vezes o vendido', () => {
    const byMeter = product({
      items: [{ id: 'i-1', unitKind: 'LENGTH', unitCost: 1, length: 1000 }],
    });
    const at = computed({ suggestedPrice: 3000, cost: 1000, saleAmount: 1 });
    expect(compositionPriceOf(byMeter, at, undefined, 4)!.total).toBe(12000);
  });
});

describe('priceChanged', () => {
  it('o arredondamento da conta não é preço novo', () => {
    expect(priceChanged(0.0045, 4500 / 1_000_000)).toBe(false);
    expect(priceChanged(0.0045, 0.0046)).toBe(true);
    expect(priceChanged(null, 10)).toBe(true);
  });
});
