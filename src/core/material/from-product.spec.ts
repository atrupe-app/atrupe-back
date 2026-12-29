import {
  FromProductRow,
  KnownMaterial,
  adoptionChanges,
  blockOf,
  materialFromProduct,
  materialKeyOf,
  materialPriceOf,
  materialUnitOf,
} from './from-product';

const product = (over: Record<string, unknown> = {}) =>
  ({
    id: 'p-1',
    name: 'Lona 440gr',
    code: 'LO440',
    isActive: true,
    isService: false,
    structure: 'STANDARD',
    sectorId: 's-1',
    categoryId: 'g-1',
    sector: { name: 'Almoxarifado', isActive: true },
    category: { name: 'Lonas' },
    items: [{ unitKind: 'AREA', unitCost: 2785 / 1_000_000 }],
    assemblies: [],
    partOfBlocks: [],
    variations: [],
    ...over,
  }) as FromProductRow & { fiscalData?: unknown };

const known = (over: Record<string, unknown> = {}) =>
  ({
    id: 'm-1',
    code: 'MAT-01',
    searchName: 'lona 440gr',
    unit: 'M2',
    active: true,
    directSale: false,
    priceRule: 'FIXED',
    price: 3000,
    fiscal: null,
    variations: [],
    ...over,
  }) as KnownMaterial;

describe('separar materiais: quem pode passar', () => {
  it('o produto simples passa, com ou sem unidade de venda', () => {
    expect(blockOf(product())).toBeNull();
    expect(blockOf(product({ items: [] }))).toBeNull();
  });

  it.each([
    ['SECTOR_BASE', { name: 'Produto base – Impressão' }],
    ['SERVICE', { isService: true }],
    ['OUTSOURCED', { structure: 'OUTSOURCED' }],
    ['RENTAL', { structure: 'RENTAL' }],
    ['PRINT', { structure: 'SHEET' }],
    ['PRINT', { structure: 'OFFSET' }],
    ['COMPOSITION', { assemblies: [{ id: 'a-1' }] }],
    ['PART', { partOfBlocks: [{ id: 'b-1' }] }],
    ['VARIATIONS', { variations: [{ id: 'v-1' }] }],
    ['UNITS', { items: [{ unitKind: 'AREA' }, { unitKind: 'UNITY' }] }],
  ])('%s fica em Produtos: %j', (reason, over) => {
    expect(blockOf(product(over))).toBe(reason);
  });
});

describe('separar materiais: os dados do material', () => {
  // O produto guarda a taxa por mm², mm, mg, ml, segundo e metro
  it.each([
    ['AREA', 2785 / 1_000_000, 'M2', 2785],
    ['LENGTH', 51 / 1_000, 'M', 51],
    ['WEIGHT', 1890 / 1_000_000, 'KG', 1890],
    ['CAPACITY', 4500 / 1_000, 'LT', 4500],
    ['DURATION', 9000 / 3_600, 'HR', 9000],
    ['DISTANCE', 250 / 1_000, 'KM', 250],
    ['UNITY', 5063, 'UN', 5063],
    ['SHEET', 35, 'UN', 35],
  ])('%s: a unidade e o preço dela', (unitKind, unitCost, unit, price) => {
    const item = { unitKind, unitCost } as FromProductRow['items'][number];
    expect(materialUnitOf(item)).toBe(unit);
    expect(materialPriceOf(item)).toBe(price);
  });

  it('sem unidade é por unidade; sem preço é nulo, e não zero', () => {
    expect(materialUnitOf(undefined)).toBe('UN');
    expect(materialUnitOf({ unitKind: null })).toBe('UN');
    expect(materialPriceOf(undefined)).toBeNull();
    expect(materialPriceOf({ unitKind: 'UNITY', unitCost: null })).toBeNull();
    expect(materialPriceOf({ unitKind: 'UNITY', unitCost: 0 })).toBeNull();
  });

  it('leva nome, setor, grupo, unidade, preço e fiscal, sem custo', () => {
    expect(
      materialFromProduct(
        product({
          name: ' Lona 440gr ',
          fiscalData: { ncm: '39219019', cest: null, aliquotaIss: 2 },
        }),
      ),
    ).toEqual({
      name: 'Lona 440gr',
      searchName: 'lona 440gr',
      sectorId: 's-1',
      subcategory: 'Lonas',
      unit: 'M2',
      productionMaterial: true,
      priceRule: 'FIXED',
      price: 2785,
      fiscal: { ncm: '39219019' },
    });
  });

  it('o mesmo material é o de mesmo nome e unidade, sem acento e sem caixa', () => {
    const key = materialKeyOf(product({ name: 'CORDÃO  Branco' }));
    expect(materialKeyOf(product({ name: 'cordao branco' }))).toBe(key);
    expect(
      materialKeyOf(
        product({ name: 'cordao branco', items: [{ unitKind: 'LENGTH' }] }),
      ),
    ).not.toBe(key);
  });
});

describe('separar materiais: o material que a conta já tem', () => {
  const data = materialFromProduct(
    product({ fiscalData: { ncm: '39219019' } }),
  );

  it('em uso, só recebe o que falta nele', () => {
    expect(
      adoptionChanges(known({ fiscal: { ncm: '1' } }), data, false),
    ).toEqual({});
    expect(adoptionChanges(known({ price: null }), data, false)).toEqual({
      price: 2785,
      fiscal: { ncm: '39219019' },
    });
  });

  it('inativo, volta ativo com o preço que o produto tem hoje', () => {
    expect(
      adoptionChanges(
        known({ active: false, fiscal: { ncm: '1' } }),
        data,
        false,
      ),
    ).toEqual({ active: true, price: 2785 });
  });

  it('com variações ou preço variável, o preço não muda', () => {
    const inactive = { active: false, price: null, fiscal: { ncm: '1' } };
    expect(
      adoptionChanges(
        known({ ...inactive, variations: [{ id: 'v-1' }] }),
        data,
        false,
      ),
    ).toEqual({ active: true });
    expect(
      adoptionChanges(
        known({ ...inactive, priceRule: 'VARIABLE' }),
        data,
        false,
      ),
    ).toEqual({ active: true });
  });

  it('a venda direta pedida liga; a que ele já tem não desliga', () => {
    const fiscal = { ncm: '1' };
    expect(adoptionChanges(known({ fiscal }), data, true)).toEqual({
      directSale: true,
    });
    expect(
      adoptionChanges(known({ fiscal, directSale: true }), data, false),
    ).toEqual({});
  });
});
