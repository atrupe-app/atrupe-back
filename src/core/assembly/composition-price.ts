import { suggestedCoversCost } from '../pricing/pricing-math';
import {
  COMMERCIAL_FACTOR,
  ProductRow,
  productPricing,
} from './assembly-graph';
import { tierFor } from './engine/compute';
import { ComputedAssembly } from './engine/types';

/**
 * O preço do produto que acompanha a composição (DC-14; Maicol, 29/12/2026).
 * O produto nasce com o preço tabelado e o mantém ao ganhar composição. Quem
 * usa o preço sugerido passa a vender pelo que a composição calcula em cada
 * medida; quem digita um preço volta ao tabelado.
 *
 * Vale para o produto padrão de uma cobrança só e sem variação. Os outros
 * seguem com o preço do cadastro.
 */
export const canFollowComposition = (product: ProductRow) =>
  product.structure === 'STANDARD' &&
  product.items.length === 1 &&
  !product.variations.length;

export const followsComposition = (product: ProductRow) =>
  !!product.priceFromComposition && canFollowComposition(product);

export type CompositionPrice = {
  /** O preço do item, em centavos, já com a quantidade mínima do produto */
  total: number;
  /** Por unidade bruta (mm², mm, un…), como o `unitCost` do item */
  unitCost: number;
};

/**
 * O preço do item pela composição calculada na medida dele; nulo quando vale
 * o preço do cadastro: o produto não acompanha a composição, uma faixa de
 * quantidade vale para o item ou o calculado não passa do custo.
 */
export function compositionPriceOf(
  product: ProductRow,
  computed: ComputedAssembly,
  /** O que o vendedor escolheu nas listas: fica fora da conta do motor */
  lists: { cost: number; sale: number } = { cost: 0, sale: 0 },
  /** Quanto o item vendeu, na unidade comercial (3 m, 2 h) */
  sold?: number,
): CompositionPrice | null {
  if (!followsComposition(product)) return null;
  const { unitKind, unitPrice } = productPricing(product);
  const pieces = unitKind === 'UNITY' || unitKind === 'SHEET';
  const minimum = product.minQuantity ?? 0;
  const quantity = computed.measure.quantity;
  if (
    tierFor(product.priceTiers, pieces ? Math.max(quantity, minimum) : quantity)
  ) {
    return null;
  }

  const sale = computed.suggestedPrice + lists.sale;
  if (!suggestedCoversCost(sale, computed.cost + lists.cost)) return null;
  if (!(computed.saleAmount > 0)) return null;

  // Por área e por peça, a composição já calculou o que foi vendido. Por
  // metro, hora ou peso, ela calcula a medida padrão: vale o valor por unidade
  const measured = unitKind === 'AREA' || pieces;
  const amount = measured
    ? computed.saleAmount
    : sold && sold > 0
      ? sold
      : computed.saleAmount;
  const own = measured ? sale : (sale / computed.saleAmount) * amount;
  // Abaixo da quantidade mínima, o item não sai por menos que o mínimo dela
  const billed = Math.max(amount, minimum);
  const total = !(billed > amount)
    ? own
    : measured
      ? Math.max(own, (unitPrice ?? 0) * billed)
      : (own / amount) * billed;
  return {
    total: Math.round(total),
    unitCost: total / billed / COMMERCIAL_FACTOR[unitKind],
  };
}

/** O preço por unidade bruta mudou, fora o arredondamento da conta. */
export const priceChanged = (
  before: number | null | undefined,
  after: number | null | undefined,
) => Math.abs((after ?? 0) - (before ?? 0)) > Math.abs(before ?? 0) * 1e-6;
