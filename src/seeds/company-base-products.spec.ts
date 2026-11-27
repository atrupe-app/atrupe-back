import { baseProductRows, createBaseProducts } from './company-base-products';
import { BASE_PRODUCTS } from './products-base';
import { BASE_PRODUCTS_CATEGORIES } from './products-categories';
import { BASE_SECTORS } from './sectors-base';

const sectors = BASE_SECTORS.map((sector, index) => ({
  id: `s${index}`,
  name: sector.name,
}));
const categories = BASE_PRODUCTS_CATEGORIES.map((category, index) => ({
  id: `c${index}`,
  name: category.name,
  sectorId: sectors.find((sector) => sector.name === category.sectorName)!.id,
}));

describe('Base de produtos da conta nova (27/11/2026)', () => {
  it('172 produtos em 13 setores, com código único', () => {
    expect(BASE_PRODUCTS).toHaveLength(172);
    expect(new Set(BASE_PRODUCTS.map((p) => p.setorNome)).size).toBe(13);
    expect(new Set(BASE_PRODUCTS.map((p) => p.codigo)).size).toBe(172);
  });

  it('todo setor e toda etapa existem nos setores da conta', () => {
    const names = new Set(BASE_SECTORS.map((sector) => sector.name));
    for (const product of BASE_PRODUCTS) {
      expect(names.has(product.setorNome)).toBe(true);
      for (const stage of product.etapasProducao) {
        expect(names.has(stage)).toBe(true);
      }
    }
  });

  it('os grupos saem dos produtos: nenhum vazio, nenhum repetido no setor', () => {
    const keys = BASE_PRODUCTS_CATEGORIES.map(
      (group) => `${group.sectorName}›${group.name}`,
    );
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain('Impressão›Solvente');
    expect(keys).toContain('Impressão›UV');
    expect(keys).toContain('CNC›Laser');
  });

  it('todos com R$ 100,00 na medida padrão e o preço por unidade bruta', () => {
    const { items } = baseProductRows('empresa', sectors, categories);
    expect(items.every((item) => item.salePrice === 10000)).toBe(true);
    const of = (name: string) => items.find((item) => item.name === name)!;
    expect(of('Lona impressa')).toMatchObject({
      unitKind: 'AREA',
      width: 1000,
      height: 1000,
      unitCost: 0.01,
    });
    expect(of('DTF impresso (por metro)')).toMatchObject({
      unitKind: 'LENGTH',
      length: 1000,
      unitCost: 10,
    });
    expect(of('Criação de arte')).toMatchObject({
      unitKind: 'DURATION',
      duration: 3600,
    });
    expect(of('Deslocamento')).toMatchObject({
      unitKind: 'DISTANCE',
      distance: 1000,
      unitCost: 10,
    });
    expect(of('Criação de logotipo')).toMatchObject({
      unitKind: 'UNITY',
      unitCost: 10000,
    });
  });

  it('o produto guarda o setor, o grupo do setor, as etapas e a ordem', () => {
    const { products, items } = baseProductRows(
      'empresa',
      sectors,
      categories,
      undefined,
      1000,
    );
    expect(products).toHaveLength(172);
    expect(items).toHaveLength(172);
    const banner = products.find(
      (product) => product.name === 'Banner com bastão e cordão',
    )!;
    const id = (name: string) => sectors.find((s) => s.name === name)!.id;
    expect(banner).toMatchObject({
      code: 'BANER',
      sectorId: id('Impressão'),
      isStandard: true,
      allowEditValues: false,
      productionStages: [
        { id: id('Impressão'), isActive: true },
        { id: id('Produção'), isActive: true },
      ],
    });
    expect(
      categories.find((category) => category.id === banner.categoryId),
    ).toMatchObject({ name: 'Solvente', sectorId: id('Impressão') });
    expect(banner.imageUrl).toContain('banner');
    // Uma unidade de venda só: a cobrança fica no setor do produto
    expect(items.find((item) => item.productId === banner.id)).toMatchObject({
      sectorId: id('Impressão'),
      position: 0,
    });
    // A ordem de cadastro é a da lista
    expect((products[0].createdAt as Date).getTime()).toBe(1000);
    expect((products[171].createdAt as Date).getTime()).toBe(1171);
  });

  it('sem o setor na conta, o produto fica de fora com aviso', () => {
    const warn = jest.fn();
    const { products } = baseProductRows(
      'empresa',
      sectors.filter((sector) => sector.name !== 'Frota'),
      categories,
      warn,
    );
    expect(products).toHaveLength(170);
    expect(warn).toHaveBeenCalledWith('Setor não encontrado: Frota');
  });

  it('grava em lote e cria o Produto base de cada setor', async () => {
    const db: any = {
      companySector: { findMany: jest.fn(async () => sectors) },
      category: { findMany: jest.fn(async () => categories) },
      product: {
        createMany: jest.fn(async () => ({ count: 172 })),
        create: jest.fn(async () => ({ id: 'base' })),
      },
      productItem: {
        createMany: jest.fn(async () => ({ count: 172 })),
        create: jest.fn(async () => ({})),
      },
    };
    const created = await createBaseProducts(db, 'empresa');
    expect(created).toEqual({ products: 172, bases: 13 });
    expect(db.product.createMany).toHaveBeenCalledTimes(1);
    expect(db.productItem.createMany).toHaveBeenCalledTimes(1);
  });
});
