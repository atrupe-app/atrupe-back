import { MaterialUnit, Prisma, UnitKind } from '@prisma/client';
import { pickMaterialFiscal } from '../fiscal/utils/item-fiscal.util';
import { rawToDisplayUnitCost } from '../import/product-unit';
import { normalizeText } from './material-text';

/**
 * Separar materiais (23/12/2026). No sistema antigo, produto e material eram
 * um cadastro só, e a migração traz todos como produto. A tela Separar
 * materiais lista os produtos e a pessoa marca os que são material. Aqui
 * ficam as regras: quem pode passar para Materiais e com que dados.
 */

/** O que a decisão lê de cada produto. */
export const FROM_PRODUCT_SELECT = {
  id: true,
  name: true,
  code: true,
  isActive: true,
  isService: true,
  structure: true,
  sectorId: true,
  categoryId: true,
  sector: { select: { name: true, isActive: true } },
  category: { select: { name: true } },
  items: {
    select: { unitKind: true, unitCost: true },
    orderBy: [{ position: 'asc' }, { name: 'asc' }],
  },
  // Só para saber se tem: a composição sem etapa não conta
  assemblies: {
    where: { blocks: { some: {} } },
    select: { id: true },
    take: 1,
  },
  // O rascunho do item montado no orçamento não é composição de produto
  partOfBlocks: {
    where: { assembly: { productId: { not: null } } },
    select: { id: true },
    take: 1,
  },
  variations: { select: { id: true }, take: 1 },
} satisfies Prisma.ProductSelect;

export type FromProductRow = Prisma.ProductGetPayload<{
  select: typeof FROM_PRODUCT_SELECT;
}>;

/** Por que o produto não passa para Materiais. A tela escreve o motivo. */
export type FromProductBlock =
  | 'SECTOR_BASE'
  | 'SERVICE'
  | 'OUTSOURCED'
  | 'RENTAL'
  | 'PRINT'
  | 'COMPOSITION'
  | 'PART'
  | 'VARIATIONS'
  | 'UNITS';

/** O nome que o Produto base de cada setor recebe na criação da conta. */
const SECTOR_BASE_PREFIX = 'Produto base – ';

/**
 * O material tem uma unidade, um preço e nada dentro. O produto que tem mais
 * que isso perderia dados ao passar, ou deixaria outro produto quebrado.
 */
export function blockOf(product: FromProductRow): FromProductBlock | null {
  if (product.name.startsWith(SECTOR_BASE_PREFIX)) return 'SECTOR_BASE';
  if (product.isService) return 'SERVICE';
  if (product.structure === 'OUTSOURCED') return 'OUTSOURCED';
  if (product.structure === 'RENTAL') return 'RENTAL';
  if (product.structure !== 'STANDARD') return 'PRINT';
  if (product.assemblies.length) return 'COMPOSITION';
  if (product.partOfBlocks.length) return 'PART';
  if (product.variations.length) return 'VARIATIONS';
  if (product.items.length > 1) return 'UNITS';
  return null;
}

const MATERIAL_UNIT: Record<UnitKind, MaterialUnit> = {
  AREA: 'M2',
  LENGTH: 'M',
  UNITY: 'UN',
  WEIGHT: 'KG',
  CAPACITY: 'LT',
  DURATION: 'HR',
  DISTANCE: 'KM',
  // A folha é vendida por unidade
  SHEET: 'UN',
};

type SaleUnit = { unitKind: UnitKind | null; unitCost: number | null };

/** A unidade do material. O produto sem unidade é vendido por unidade. */
export const materialUnitOf = (item?: Pick<SaleUnit, 'unitKind'> | null) =>
  item?.unitKind ? MATERIAL_UNIT[item.unitKind] : MaterialUnit.UN;

/**
 * O preço de venda do produto na unidade do material, em centavos inteiros.
 * O produto guarda a taxa por mm², mm, ml, mg ou segundo. Sem preço, nulo: a
 * tela mostra "-" em vez de R$ 0,00.
 */
export function materialPriceOf(item?: SaleUnit | null): number | null {
  if (!item) return null;
  const price = Math.round(
    rawToDisplayUnitCost(item.unitCost, item.unitKind) ?? 0,
  );
  return price > 0 ? price : null;
}

/**
 * O mesmo material é o de mesmo nome e mesma unidade. Unidade diferente é
 * outro material: o consumo da composição sairia errado.
 */
export const materialKey = (name: string, unit: MaterialUnit) =>
  `${unit}|${normalizeText(name)}`;

export const materialKeyOf = (product: {
  name: string;
  items: Pick<SaleUnit, 'unitKind'>[];
}) => materialKey(product.name, materialUnitOf(product.items[0]));

/**
 * Os dados do material novo. O preço entra fixo, como a empresa pratica. O
 * custo fica vazio: o produto não guarda custo. O grupo vira a subcategoria,
 * e os dados fiscais vão junto, para a venda direta sair na nota como saía.
 */
export function materialFromProduct(
  product: FromProductRow & { fiscalData?: unknown },
) {
  const [item] = product.items;
  const fiscal = pickMaterialFiscal(product.fiscalData);
  return {
    name: product.name.trim(),
    searchName: normalizeText(product.name),
    sectorId: product.sectorId,
    subcategory: product.category?.name ?? '',
    unit: materialUnitOf(item),
    productionMaterial: true,
    priceRule: 'FIXED' as const,
    price: materialPriceOf(item),
    ...(Object.keys(fiscal).length ? { fiscal } : {}),
  };
}

/** O que a decisão lê do material que a conta já tem. */
export const KNOWN_MATERIAL_SELECT = {
  id: true,
  code: true,
  searchName: true,
  unit: true,
  active: true,
  directSale: true,
  priceRule: true,
  price: true,
  fiscal: true,
  variations: { select: { id: true }, take: 1 },
} satisfies Prisma.MaterialSelect;

export type KnownMaterial = Prisma.MaterialGetPayload<{
  select: typeof KNOWN_MATERIAL_SELECT;
}>;

/**
 * O que muda no material que a conta já tinha, com o mesmo nome e a mesma
 * unidade. O material em uso só recebe o que falta nele. O inativo volta
 * ativo, com o preço do produto, que é o que a empresa pratica hoje. Com
 * variações, o preço vive em cada uma e não muda aqui.
 */
export function adoptionChanges(
  material: KnownMaterial,
  data: ReturnType<typeof materialFromProduct>,
  directSale: boolean,
) {
  const takesPrice =
    data.price !== null &&
    data.price !== material.price &&
    material.priceRule === 'FIXED' &&
    !material.variations.length &&
    (material.price === null || !material.active);
  const hasFiscal = Object.keys(pickMaterialFiscal(material.fiscal)).length > 0;
  return {
    ...(material.active ? {} : { active: true }),
    ...(takesPrice ? { price: data.price } : {}),
    ...(directSale && !material.directSale ? { directSale: true } : {}),
    ...(data.fiscal && !hasFiscal ? { fiscal: data.fiscal } : {}),
  };
}
