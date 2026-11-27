import { randomUUID } from 'crypto';
import { CategoryKind, type Prisma, type PrismaClient } from '@prisma/client';
import { unitSectorFromFlow } from 'src/core/product/production-flow';
import { BASE_PRODUCTS, type ProductType } from './products-base';
import { BASE_PRODUCTS_CATEGORIES } from './products-categories';
import { createSectorBaseProducts } from './sector-base-products';

/**
 * Os grupos e os produtos que a conta nova recebe (27/11/2026).
 *
 * Um lugar só: a criação da conta chamava este trecho copiado em dois
 * serviços, e a base tinha de ser mudada duas vezes. Os produtos são gravados
 * em lote, porque a base passou de 25 para 172 produtos e um a um a criação da
 * conta ficaria lenta.
 */

type Db = Pick<
  PrismaClient,
  'companySector' | 'category' | 'product' | 'productItem'
>;

type Sector = { id: string; name: string };
type Category = { id: string; name: string; sectorId: string | null };

/** Cria os grupos de produtos da conta nova, cada um no seu setor. */
export async function createBaseProductCategories(db: Db, companyId: string) {
  const sectors = await db.companySector.findMany({ where: { companyId } });
  await db.category.createMany({
    data: BASE_PRODUCTS_CATEGORIES.map((category) => ({
      name: category.name,
      kind: CategoryKind.PRODUCT,
      companyId,
      sectorId: sectors.find((sector) => sector.name === category.sectorName)
        ?.id,
    })),
  });
}

/** A medida padrão do item, nos campos do cadastro. */
const dimensionsOf = (item: ProductType['produto'][number]) => {
  const source = item.dimensoes ?? {};
  return {
    ...(source.largura ? { width: source.largura } : {}),
    ...(source.altura ? { height: source.altura } : {}),
    ...(source.duracao ? { duration: source.duracao } : {}),
    ...(source.comprimento ? { length: source.comprimento } : {}),
    ...(source.distancia ? { distance: source.distancia } : {}),
  };
};

/**
 * As linhas a gravar: o produto e as suas unidades de venda. O produto sem
 * setor ou sem grupo na conta fica de fora, com aviso.
 */
export function baseProductRows(
  companyId: string,
  sectors: Sector[],
  categories: Category[],
  warn: (message: string) => void = () => undefined,
  startedAt = Date.now(),
) {
  const products: Prisma.ProductCreateManyInput[] = [];
  const items: Prisma.ProductItemCreateManyInput[] = [];

  BASE_PRODUCTS.forEach((data, index) => {
    const sector = sectors.find((item) => item.name === data.setorNome);
    if (!sector) return warn(`Setor não encontrado: ${data.setorNome}`);
    // O grupo é do setor: o mesmo nome pode existir em dois setores
    const category = categories.find(
      (item) => item.name === data.categoriaNome && item.sectorId === sector.id,
    );
    if (!category) {
      return warn(`Categoria não encontrada: ${data.categoriaNome}`);
    }

    const productionStages = data.etapasProducao
      .map((name) => sectors.find((item) => item.name === name))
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
      categoryId: category.id,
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

/** Cria os produtos da conta nova e o Produto base de cada setor. */
export async function createBaseProducts(
  db: Db,
  companyId: string,
  warn?: (message: string) => void,
) {
  const sectors = await db.companySector.findMany({ where: { companyId } });
  const categories = await db.category.findMany({ where: { companyId } });

  const rows = baseProductRows(companyId, sectors, categories, warn);
  await db.product.createMany({ data: rows.products });
  await db.productItem.createMany({ data: rows.items });

  const bases = await createSectorBaseProducts(
    db,
    companyId,
    sectors,
    categories,
  );
  return { products: rows.products.length, bases };
}
