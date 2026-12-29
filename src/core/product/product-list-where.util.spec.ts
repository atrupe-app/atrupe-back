import { buildProductListWhere } from './product-list-where.util';

/** O filtro da composição na lista de produtos (CP-17, IP-14). */
describe('buildProductListWhere: composição', () => {
  const composed = { variationKey: '', blocks: { some: {} } };

  it('com e sem composição olham a composição padrão com etapas', () => {
    expect(buildProductListWhere({ hasComposition: true }).AND).toEqual([
      { assemblies: { some: composed } },
    ]);
    expect(buildProductListWhere({ hasComposition: false }).AND).toEqual([
      { NOT: { assemblies: { some: composed } } },
    ]);
  });

  it('para venda: só ativos, sem a parte; em montagem vende (IP-14)', () => {
    const where = buildProductListWhere({ forSale: true, status: 'INACTIVE' });
    expect(where.isActive).toBe(true);
    expect(where.AND).toEqual([
      {
        NOT: { assemblies: { some: { ...composed, status: 'PART' } } },
      },
    ]);
  });

  it('a busca continua junto com os filtros novos', () => {
    const where = buildProductListWhere({
      search: 'banner',
      hasComposition: true,
    });
    expect(where.AND).toHaveLength(2);
  });

  it('sem os filtros novos, a lista traz os produtos e não os complementos', () => {
    expect(buildProductListWhere({ companyId: 'c-1' })).toEqual({
      companyId: 'c-1',
      isActive: true,
      isComplement: false,
    });
  });

  it('com o filtro, traz só os complementos', () => {
    expect(
      buildProductListWhere({ companyId: 'c-1', complement: true }),
    ).toMatchObject({ isComplement: true });
  });
});
