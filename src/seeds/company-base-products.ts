import { randomUUID } from 'crypto';
import { CategoryKind, type Prisma, type PrismaClient } from '@prisma/client';
import { unitSectorFromFlow } from 'src/core/product/production-flow';
import { BASE_PRODUCTS, type ProductType } from './products-base';
import { sectorBaseProducts } from './sector-base-products';

/**
 * Os produtos de fábrica de um setor (27/11/2026).
 *
 * A conta nova nasce com os setores que têm produtos de fábrica inativos e
 * sem produto nenhum. Na primeira ativação de cada setor, a empresa vê a
 * lista do setor, toda marcada, e confirma o que vende: só esses produtos
 * são criados, com os grupos deles. Ativar tudo na criação da conta e
 * inativar depois deixava lixo no cadastro.
 */

type Db = Pick<
  PrismaClient,
  'companySector' | 'category' | 'product' | 'productItem'
>;

type Sector = { id: string; name: string; baseName?: string | null };

/** Os setores da base que têm produtos de fábrica: nascem inativos. */
export const SECTORS_WITH_BASE_PRODUCTS = new Set(
  BASE_PRODUCTS.map((product) => product.setorNome),
);

const UNIT_LABEL: Record<string, string> = {
  AREA: 'm²',
  LENGTH: 'm',
  UNITY: 'un',
  DURATION: 'h',
  DISTANCE: 'km',
  WEIGHT: 'kg',
};

/** A lista que a tela mostra na primeira ativação do setor. */
export const baseProductsOfSector = (baseName: string) =>
  BASE_PRODUCTS.filter((product) => product.setorNome === baseName).map(
    (product) => ({
      code: product.codigo,
      name: product.nome,
      group: product.categoriaNome,
      unit: UNIT_LABEL[product.produto[0]?.tipo] ?? 'un',
    }),
  );

/** A medida padrão do item, nos campos do cadastro. */
const dimensionsOf = (item: ProductType['produto'][number]) => {
  const source = item.dimensoes ?? {};
  return {
    ...(source.largura ? { width: source.largura } : {}),
    ...(source.altura ? { height: source.altura } : {}),
    ...(source.duracao ? { duration: source.duracao } : {}),
    ...(source.comprimento ? { length: source.comprimento } : {}),
    ...(source.distancia ? { distance: source.distancia } : {}),
    ...(source.peso ? { weight: source.peso } : {}),
  };
};

/**
 * As linhas a gravar para os produtos escolhidos de um setor: o produto e a
 * sua unidade de venda. `categoryIdOf` devolve o grupo do setor pelo nome.
 */
export function baseProductRows(
  companyId: string,
  sector: Sector,
  sectors: Sector[],
  categoryIdOf: (name: string) => string,
  codes: string[],
  startedAt = Date.now(),
) {
  const products: Prisma.ProductCreateManyInput[] = [];
  const items: Prisma.ProductItemCreateManyInput[] = [];
  const wanted = new Set(codes);
  // As etapas apontam para os setores pelo nome de fábrica: o setor pode ter
  // sido renomeado antes de ser ativado
  const byBaseName = (name: string) =>
    sectors.find((item) => (item.baseName ?? item.name) === name);

  BASE_PRODUCTS.filter(
    (data) => data.setorNome === sector.baseName && wanted.has(data.codigo),
  ).forEach((data, index) => {
    const productionStages = data.etapasProducao
      .map(byBaseName)
      .filter((item): item is Sector => !!item)
      .map((item) => ({ id: item.id, isActive: true }));

    const id = randomUUID();
    products.push({
      id,
      // A lista de produtos segue a ordem de cadastro: um milissegundo por
      // produto mantém a ordem da base
      createdAt: new Date(startedAt + index),
      name: data.nome,
      code: data.codigo,
      categoryId: categoryIdOf(data.categoriaNome),
      sectorId: sector.id,
      companyId,
      ...(productionStages.length ? { productionStages } : {}),
      isStandard: true,
      imageUrl: data.imageUrl,
      // Sem as liberações: o limite de desconto vale sobre o preço do
      // cadastro; o que não está cadastrado vai pelo Produto base do setor
      allowEditValues: false,
      allowEditDescription: false,
    });

    data.produto.forEach((item, position) => {
      items.push({
        name: item.nome,
        position,
        productId: id,
        // A etapa de cobrança já com o setor dela (área 9 §4.16)
        sectorId: unitSectorFromFlow(
          item.nome,
          data.produto.length,
          sector.id,
          productionStages,
          sectors,
        ),
        unitKind: item.tipo,
        salePrice: item.precoVenda || 0,
        unitCost: item.precoUnitario || 0,
        ...dimensionsOf(item),
      });
    });
  });

  return { products, items };
}

/**
 * Cria, no setor, os produtos de fábrica escolhidos, os grupos deles e o
 * "Produto base" do setor (a porta para vender o que não está cadastrado).
 * O código que a empresa já tem não é criado de novo. Devolve quantos criou.
 */
export async function createSectorBaseSelection(
  db: Db,
  companyId: string,
  sector: Sector,
  codes: string[],
) {
  if (!sector.baseName) return { products: 0 };
  const sectors: Sector[] = await db.companySector.findMany({
    where: { companyId },
    select: { id: true, name: true, baseName: true },
  });
  const existing = await db.product.findMany({
    where: { companyId, code: { not: null } },
    select: { code: true },
  });
  const taken = new Set(existing.map((product) => product.code));
  const fresh = codes.filter((code) => !taken.has(code));

  const base = sectorBaseProducts().find(
    (item) => item.setorNome === sector.baseName,
  );
  // Os grupos dos produtos escolhidos e o do Produto base
  const groupNames = new Set(
    BASE_PRODUCTS.filter(
      (data) =>
        data.setorNome === sector.baseName && fresh.includes(data.codigo),
    ).map((data) => data.categoriaNome),
  );
  if (base && !taken.has(base.codigo)) groupNames.add(base.categoriaNome);

  const categories = await db.category.findMany({
    where: { companyId, sectorId: sector.id, kind: CategoryKind.PRODUCT },
    select: { id: true, name: true },
  });
  const categoryIds = new Map(categories.map((row) => [row.name, row.id]));
  const newCategories = [...groupNames]
    .filter((name) => !categoryIds.has(name))
    .map((name) => ({
      id: randomUUID(),
      name,
      kind: CategoryKind.PRODUCT,
      companyId,
      sectorId: sector.id,
    }));
  if (newCategories.length) {
    await db.category.createMany({ data: newCategories });
    newCategories.forEach((row) => categoryIds.set(row.name, row.id));
  }

  const rows = baseProductRows(
    companyId,
    sector,
    sectors,
    (name) => categoryIds.get(name) as string,
    fresh,
  );
  if (base && !taken.has(base.codigo)) {
    const id = randomUUID();
    rows.products.push({
      id,
      createdAt: new Date(Date.now() + rows.products.length),
      name: base.nome,
      code: base.codigo,
      categoryId: categoryIds.get(base.categoriaNome) as string,
      sectorId: sector.id,
      companyId,
      productionStages: [{ id: sector.id, isActive: true }],
      isStandard: true,
      allowEditValues: true,
      allowEditDescription: true,
    });
    rows.items.push({
      name: base.nome,
      productId: id,
      unitKind: 'UNITY',
      salePrice: 0,
      unitCost: 0,
    });
  }
  if (rows.products.length) {
    await db.product.createMany({ data: rows.products });
    await db.productItem.createMany({ data: rows.items });
  }
  return { products: rows.products.length };
}
