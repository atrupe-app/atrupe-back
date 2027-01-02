/**
 * O item do orçamento sem produto do cadastro (Fase 4.4 e 4.5, decisões do
 * PO de 14/10/2026): o material de venda direta (`MATERIAL`) e o item
 * montado na hora (`COMPOSED`). Eles não têm as linhas de composição do
 * produto (`QuotationProductItem`): o valor fica no próprio item.
 */

type ValueRow = {
  unitCost?: number | null;
  totalValue?: number | null;
  salePrice?: number | null;
  productItem?: { salePrice?: number | null } | null;
};

type ItemValues = {
  productId?: string | null;
  quantity?: number | null;
  totalValue?: number | null;
  unitPrice?: number | null;
  items?: ValueRow[] | null;
};

/** Valor por unidade, valor e valor de catálogo do item, em centavos. */
export function itemValuesOf(qp: ItemValues) {
  const rows = qp.items ?? [];
  if (qp.productId || rows.length) {
    return {
      unitValue: rows.reduce((sum, row) => sum + (row.unitCost || 0), 0),
      totalValue: rows.reduce((sum, row) => sum + (row.totalValue || 0), 0),
      // O preço do catálogo, que a edição no orçamento não muda
      originalValue: rows.reduce(
        (sum, row) => sum + (row.productItem?.salePrice ?? row.salePrice ?? 0),
        0,
      ),
    };
  }
  const totalValue = qp.totalValue ?? 0;
  const quantity = qp.quantity || 1;
  const unitValue = qp.unitPrice ?? Math.round(totalValue / quantity);
  return { unitValue, totalValue, originalValue: unitValue };
}

/** O nome da variação do material: marca e cor. */
export const materialVariationName = (
  variation?: { brand?: string | null; color?: string | null } | null,
) =>
  variation
    ? [variation.brand, variation.color].filter(Boolean).join(' ') || null
    : null;

/** O nome do material vendido, com a variação: "Lona 440 · Marca X Branca". */
export const materialItemName = (
  material: { name: string },
  variation?: { brand?: string | null; color?: string | null } | null,
) => {
  const variationName = materialVariationName(variation);
  return variationName ? `${material.name} · ${variationName}` : material.name;
};

/**
 * O que foi vendido, por natureza (Maicol, 01/01/2027): o trabalho do setor
 * (máquina e mão de obra), o material e o terceirizado. No resultado por
 * setor eles aparecem separados, como no legado: "o material é um custo
 * variável, e normalmente tem margem... mas os equipamentos e custos do
 * setor nem sempre se pagam". O setor de impressão precisa ver o que foi
 * cobrado só pela impressão.
 */
export type SaleKind = 'WORK' | 'MATERIAL' | 'OUTSOURCED';

export const SALE_KINDS: SaleKind[] = ['WORK', 'MATERIAL', 'OUTSOURCED'];

export type KindTotals = Record<SaleKind, { sale: number; cost: number }>;

/** O tipo do recurso da composição → a natureza da venda. */
export const saleKindOf = (kind: unknown): SaleKind =>
  kind === 'MATERIAL'
    ? 'MATERIAL'
    : kind === 'OUTSOURCED'
      ? 'OUTSOURCED'
      : 'WORK';

/** A venda e o custo das linhas de uma etapa, ou de um processo, por natureza. */
export function kindTotalsOf(lines: unknown): KindTotals {
  const totals: KindTotals = {
    WORK: { sale: 0, cost: 0 },
    MATERIAL: { sale: 0, cost: 0 },
    OUTSOURCED: { sale: 0, cost: 0 },
  };
  if (!Array.isArray(lines)) return totals;
  for (const line of lines) {
    const row = totals[saleKindOf(line?.kind)];
    row.sale += Number(line?.sale) || 0;
    row.cost += Number(line?.cost) || 0;
  }
  return totals;
}

/**
 * Um valor repartido por natureza, no peso da venda de cada uma (`sale`) ou
 * do custo (`cost`). Sem venda nas linhas, como no processo de preço
 * tabelado, vale o peso do custo; sem nenhum dos dois, é tudo trabalho do
 * setor: o que não se sabe do que é feito não vira material.
 */
export function splitByKind(
  amount: number,
  totals: KindTotals,
  by: 'sale' | 'cost' = 'sale',
): Record<SaleKind, number> {
  const weigh = (field: 'sale' | 'cost') =>
    SALE_KINDS.map((kind) => Math.max(0, totals[kind][field]));
  let weights = weigh(by);
  let sum = weights.reduce((total, weight) => total + weight, 0);
  if (!(sum > 0) && by === 'sale') {
    weights = weigh('cost');
    sum = weights.reduce((total, weight) => total + weight, 0);
  }
  if (!(sum > 0)) return { WORK: amount, MATERIAL: 0, OUTSOURCED: 0 };
  return {
    WORK: (amount * weights[0]) / sum,
    MATERIAL: (amount * weights[1]) / sum,
    OUTSOURCED: (amount * weights[2]) / sum,
  };
}

/**
 * As etapas do retrato do item (ORC-10, ORC-11): o setor, a venda e o custo
 * de cada uma, e quanto disso é de cada natureza, para a agenda e o
 * resultado por setor. O retrato antigo, sem o id do setor, devolve o setor
 * nulo.
 */
export function snapshotStages(data: unknown): {
  sectorId: string | null;
  sale: number;
  cost: number;
  kinds: KindTotals;
}[] {
  const stages = (data as { stages?: unknown } | null)?.stages;
  if (!Array.isArray(stages)) return [];
  return stages.map((stage) => ({
    sectorId:
      typeof stage?.sectorId === 'string' && stage.sectorId
        ? stage.sectorId
        : null,
    sale: Number(stage?.sale) || 0,
    cost: Number(stage?.cost) || 0,
    kinds: kindTotalsOf(stage?.lines),
  }));
}

/**
 * O custo gravado do item vendido (01/01/2027), para os relatórios das
 * vendas aprovadas: as etapas do retrato, ou o custo próprio do item sem
 * composição (terceirizado e material de venda direta), mais as linhas
 * acrescentadas. Nulo quando nada disso existe: o custo não é conhecido.
 */
export function soldItemCost(qp: {
  ownCost?: number | null;
  snapshot?: { data: unknown } | null;
  lines?: { cost?: number | null }[] | null;
}): number | null {
  const lines = qp.lines ?? [];
  const own = qp.snapshot ? null : (qp.ownCost ?? null);
  if (!qp.snapshot && own === null && !lines.length) return null;
  return (
    snapshotStages(qp.snapshot?.data).reduce(
      (sum, stage) => sum + stage.cost,
      0,
    ) +
    (own ?? 0) +
    lines.reduce((sum, line) => sum + (line.cost ?? 0), 0)
  );
}

/**
 * Quanto da venda do item está sem custo conhecido (Maicol, 02/01/2027: o
 * relatório mostra um traço e avisa quanto das vendas está sem custo, em vez
 * de contar custo zero). É a parte do próprio item quando ele não tem retrato
 * nem custo gravado: o produto sem composição e sem custo no cadastro, e o
 * terceirizado ou o material vendido antes de o custo ser gravado na venda.
 * As linhas acrescentadas têm o custo delas e ficam fora.
 */
export function soldItemUnknownCostValue(qp: {
  finalValue?: number | null;
  totalValue?: number | null;
  ownCost?: number | null;
  snapshot?: unknown;
  lines?: { price?: number | null }[] | null;
}): number {
  if (qp.snapshot || (qp.ownCost ?? null) !== null) return 0;
  const lines = (qp.lines ?? []).reduce(
    (sum, line) => sum + Math.max(0, line.price ?? 0),
    0,
  );
  return Math.max(0, (qp.finalValue ?? qp.totalValue ?? 0) - lines);
}

/**
 * O que foi vendido, para os relatórios: o produto; o material com a
 * variação; ou o item montado, pelo nome dele.
 */
export function soldItemOf(qp: {
  productId?: string | null;
  materialId?: string | null;
  materialVariationId?: string | null;
  description?: string | null;
  product?: { name?: string | null } | null;
  material?: { name: string } | null;
  materialVariation?: { brand?: string | null; color?: string | null } | null;
}) {
  if (qp.productId) {
    return {
      key: `p:${qp.productId}`,
      name: qp.product?.name || 'Produto',
      type: 'Produto',
    };
  }
  if (qp.materialId) {
    return {
      key: `m:${qp.materialId}:${qp.materialVariationId ?? ''}`,
      name: qp.material
        ? materialItemName(qp.material, qp.materialVariation)
        : qp.description || 'Material',
      type: 'Material',
    };
  }
  const name = (qp.description || '').trim() || 'Item montado';
  return { key: `c:${name.toLowerCase()}`, name, type: 'Item montado' };
}

/**
 * O nome do produto do item, como as telas e o PDF leem: o do cadastro; sem
 * produto, o do material ou a descrição do item.
 */
export const itemProductName = (qp: {
  description?: string | null;
  product?: { name?: string | null } | null;
  material?: { name: string } | null;
  materialVariation?: { brand?: string | null; color?: string | null } | null;
}) =>
  qp.product?.name ??
  (qp.material ? materialItemName(qp.material, qp.materialVariation) : null) ??
  qp.description ??
  '';
