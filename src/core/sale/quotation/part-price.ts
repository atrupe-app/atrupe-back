import { BadRequestException } from '@nestjs/common';
import { COMMERCIAL_FACTOR } from '../../assembly/assembly-graph';
import { UnitKind } from '../../assembly/engine/types';

/**
 * O preço do produto acrescentado dentro de um item (a linha PART do
 * orçamento): é assim que o acabamento entra no LITE (Maicol, 15/12/2026).
 * O acabamento é um produto, com a tabela de preço completa do cadastro, a
 * mesma conta do formulário do item (QuotationProdDetailModal):
 *
 * - com variação escolhida, o preço dela; a variação com faixas próprias usa
 *   as faixas dela, e a que não tem fica no preço da variação;
 * - sem variação, a faixa de quantidade do produto;
 * - abaixo da quantidade mínima do produto, cobra o mínimo, pelo preço da
 *   faixa do mínimo;
 * - preço zero vale: o acabamento incluso entra no item e na produção sem
 *   somar no valor. Só o produto sem preço informado é recusado.
 *
 * Variação, faixa e mínimo valem no produto de uma linha de cobrança, como
 * no formulário. Valores em centavos; medida em mm.
 */

export const PART_WITHOUT_PRICE = 'Este produto está sem preço de venda';
export const PART_VARIATION_NOT_FOUND = 'Variação não encontrada neste produto';
export const partVariationRequired = (product: string) =>
  `Escolha a variação de ${product}`;

export type PartMeasure = { quantity: number; width: number; height: number };

/**
 * O que o metro linear da parte conta quando ela usa a medida do item
 * (30/12/2026): a largura, ou o perímetro (o contorno da peça).
 */
export type LengthBy = 'WIDTH' | 'PERIMETER';

type Tier = { from: number; unitPrice: number };

export type PartProduct = {
  name: string;
  unitKind: UnitKind;
  /** O unitCost da primeira linha do produto: centavos por unidade bruta */
  rawUnitCost: number | null;
  /** Produto de uma linha de cobrança só */
  single: boolean;
  /** Na unidade comercial (un, m², m) */
  minQuantity: number | null;
  variations: {
    id: string;
    name: string;
    unitPrice: number | null;
    tiers: Tier[];
  }[];
  /** As faixas do produto, sem variação */
  tiers: Tier[];
  /** O preço por tamanho da folha do item (complemento, 23/12/2026) */
  formatPrices?: { format: string; unitPrice: number }[];
};

export type PartPrice = {
  name: string;
  variationId: string | null;
  /** Centavos por unidade comercial */
  unitPrice: number;
  price: number;
  /** A faixa que valeu: "a partir de" */
  tierFrom: number | null;
  /** A quantidade mínima cobrada, quando a vendida ficou abaixo dela */
  minimum: number | null;
  /** O tamanho da folha que deu o preço, quando foi a tabela por tamanho */
  format: string | null;
};

/** Por área ou por metro, a parte tem medida; o resto, só quantidade. */
export const isMeasured = (unitKind: UnitKind) =>
  unitKind === 'AREA' || unitKind === 'LENGTH';

/** Quanto de unidade comercial cada peça tem na medida da linha. */
export const partAmount = (unitKind: UnitKind, measure: PartMeasure) =>
  unitKind === 'AREA'
    ? (measure.width / 1000) * (measure.height / 1000)
    : unitKind === 'LENGTH'
      ? measure.width / 1000
      : 1;

/** O contorno da peça, em mm: os quatro lados. */
export const perimeterOf = (measure: PartMeasure) =>
  2 * (measure.width + measure.height);

/** O metro linear que conta o perímetro do item, e não a largura. */
export const byPerimeter = (unitKind: UnitKind, lengthBy?: LengthBy | null) =>
  unitKind === 'LENGTH' && lengthBy === 'PERIMETER';

/**
 * A medida que a linha guarda a partir da medida do item: sem largura e
 * altura no vendido por unidade. No metro linear pelo perímetro, o
 * comprimento da linha é o contorno da peça (um banner de 0,60 × 0,90 m tem
 * 3 m), guardado na largura como o comprimento informado à mão.
 */
export const partMeasureOf = (
  unitKind: UnitKind,
  measure: PartMeasure,
  lengthBy?: LengthBy | null,
): PartMeasure =>
  !isMeasured(unitKind)
    ? { quantity: measure.quantity, width: 0, height: 0 }
    : byPerimeter(unitKind, lengthBy)
      ? { quantity: measure.quantity, width: perimeterOf(measure), height: 0 }
      : measure;

const activeTier = (tiers: Tier[], quantity: number) =>
  [...tiers]
    .sort((a, b) => b.from - a.from)
    .find((tier) => quantity >= tier.from) ?? null;

export function pricePart(
  product: PartProduct,
  variationId: string | null | undefined,
  measure: PartMeasure,
  format?: string | null,
): PartPrice {
  const variations = product.single ? product.variations : [];
  const variation = variationId
    ? variations.find((row) => row.id === variationId)
    : null;
  if (variationId && !variation) {
    throw new BadRequestException(PART_VARIATION_NOT_FOUND);
  }
  if (variations.length && !variation) {
    throw new BadRequestException(partVariationRequired(product.name));
  }

  let unitPrice =
    product.rawUnitCost === null || product.rawUnitCost === undefined
      ? null
      : Math.round(product.rawUnitCost * COMMERCIAL_FACTOR[product.unitKind]);
  if (variation && variation.unitPrice !== null) {
    unitPrice = variation.unitPrice;
  }
  const tiers = !product.single
    ? []
    : variation
      ? variation.tiers
      : product.tiers;
  // Abaixo da tiragem mínima vale o preço da faixa do mínimo (Maicol,
  // 15/12/2026: pediu 200 com mínimo de 500, paga o valor dos 500). Só no
  // vendido por unidade: por m², o mínimo é área e a faixa é quantidade
  const minUnits =
    product.single && !isMeasured(product.unitKind)
      ? (product.minQuantity ?? 0)
      : 0;
  // O tamanho da folha do item com preço na tabela do complemento vale no
  // lugar do preço do cadastro e da faixa de quantidade: é uma tabela ou a
  // outra (Maicol, 23/12/2026). Sem preço para o tamanho, segue como antes
  const sized = format
    ? (product.formatPrices?.find((row) => row.format === format) ?? null)
    : null;
  const tier = sized
    ? null
    : activeTier(tiers, Math.max(measure.quantity, minUnits));
  if (sized) unitPrice = sized.unitPrice;
  if (tier) unitPrice = tier.unitPrice;
  if (unitPrice === null || !(unitPrice >= 0)) {
    throw new BadRequestException(PART_WITHOUT_PRICE);
  }

  const sold = partAmount(product.unitKind, measure) * measure.quantity;
  const minimum =
    product.single && product.minQuantity && product.minQuantity > sold
      ? product.minQuantity
      : null;

  return {
    name: variation ? `${product.name} · ${variation.name}` : product.name,
    variationId: variation?.id ?? null,
    unitPrice,
    price: Math.round(unitPrice * (minimum ?? sold)),
    tierFrom: tier?.from ?? null,
    minimum,
    format: sized?.format ?? null,
  };
}
