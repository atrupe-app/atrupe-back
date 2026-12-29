import {
  SECTORS_WITH_BASE_PRODUCTS,
  baseProductRows,
  baseProductsOfSector,
} from './company-base-products';
import { BASE_PRODUCTS } from './products-base';
import { BASE_SECTORS } from './sectors-base';
import { sectorBaseProducts } from './sector-base-products';

const sectors = BASE_SECTORS.map((sector, index) => ({
  id: `s${index}`,
  name: sector.name,
  baseName: sector.name,
}));
const sectorOf = (name: string) => sectors.find((s) => s.name === name)!;
const all = (name: string) =>
  baseProductsOfSector(name).map((product) => product.code);

describe('Base de produtos da conta nova (27/11/2026)', () => {
  it('175 produtos em 13 setores, com código único', () => {
    expect(BASE_PRODUCTS).toHaveLength(175);
    expect(SECTORS_WITH_BASE_PRODUCTS.size).toBe(13);
    const codes = [
      ...BASE_PRODUCTS.map((product) => product.codigo),
      ...sectorBaseProducts().map((product) => product.codigo),
    ];
    expect(new Set(codes).size).toBe(175 + 13);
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

  it('Administração, Comercial e Almoxarifado não têm produto e nascem ativos', () => {
    for (const name of ['Administração', 'Comercial', 'Almoxarifado']) {
      expect(SECTORS_WITH_BASE_PRODUCTS.has(name)).toBe(false);
    }
    expect(SECTORS_WITH_BASE_PRODUCTS.has('Impressão')).toBe(true);
  });

  it('a lista do setor traz o grupo e a unidade de cada produto', () => {
    const list = baseProductsOfSector('Impressão');
    expect(list).toHaveLength(56);
    expect(new Set(list.map((product) => product.group))).toEqual(
      new Set([
        'Solvente',
        'UV',
        'Sublimação',
        'DTF',
        'Recorte',
        'Flexografia',
      ]),
    );
    expect(
      list.find((product) => product.name === 'DTF impresso (por metro)'),
    ).toMatchObject({ unit: 'm' });
    expect(baseProductsOfSector('Frota').map((p) => p.unit)).toContain('km');
  });

  it('todos com R$ 100,00 na medida padrão e o preço por unidade bruta', () => {
    const items = [...SECTORS_WITH_BASE_PRODUCTS].flatMap(
      (name) =>
        baseProductRows('empresa', sectorOf(name), sectors, (g) => g, all(name))
          .items,
    );
    expect(items).toHaveLength(175);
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

  it('só os escolhidos viram linha, no setor, com as etapas e a ordem', () => {
    const { products, items } = baseProductRows(
      'empresa',
      sectorOf('Impressão'),
      sectors,
      (group) => `grupo-${group}`,
      ['BANER', 'LOIMP', 'CAVIL'],
      1000,
    );
    // O cavalete é da Serralheria: não entra na Impressão
    expect(products.map((product) => product.code)).toEqual(['LOIMP', 'BANER']);
    const banner = products[1];
    expect(banner).toMatchObject({
      name: 'Banner com bastão e cordão',
      sectorId: sectorOf('Impressão').id,
      categoryId: 'grupo-Solvente',
      isStandard: true,
      allowEditValues: false,
      productionStages: [
        { id: sectorOf('Impressão').id, isActive: true },
        { id: sectorOf('Produção').id, isActive: true },
      ],
    });
    // A foto é a do código do produto
    expect(banner.imageUrl).toMatch(/\/base-de-produtos\/[\d-]+\/BANER\.jpg$/);
    // Uma unidade de venda só: a cobrança fica no setor do produto
    expect(items[1]).toMatchObject({
      productId: banner.id,
      sectorId: sectorOf('Impressão').id,
      position: 0,
    });
    expect((products[0].createdAt as Date).getTime()).toBe(1000);
    expect((products[1].createdAt as Date).getTime()).toBe(1001);
  });

  it('seis produtos esperam a foto corrigida e entram sem foto', () => {
    const semFoto = BASE_PRODUCTS.filter((product) => !product.imageUrl);
    expect(semFoto.map((product) => product.codigo).sort()).toEqual([
      'PIN002',
      'PIN003',
      'PNACM',
      'PRO009',
      'PRO010',
      'PRO012',
    ]);
  });
});
