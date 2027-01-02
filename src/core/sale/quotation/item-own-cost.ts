import { UNIT_SYMBOL } from '../../material/material-text';
import { RAW_UNITS, Row, soldMeasureOf } from './item-base-price';
import { UNIT_LABEL } from './item-price';

/**
 * O custo do item que não tem composição, mas tem custo no cadastro (Maicol,
 * 01/01/2027: "o terceirizado eu sempre preciso informar quanto custa";
 * "esse material tem custo e preço de venda"):
 *
 * - produto terceirizado: o custo do fornecedor por unidade bruta × a medida
 *   vendida, a mesma conta da conta a pagar ao fornecedor (T-5);
 * - material de venda direta: o custo da variação vendida, ou o do material,
 *   × a quantidade.
 *
 * Com a venda em digitação vale o custo de hoje; a aprovação grava o valor
 * no item (`ownCost`) e ele não muda mais, como o retrato (ORC-10). Nulo
 * quando o item não é um desses ou o cadastro não tem custo: custo que a
 * empresa não informou não é inventado.
 */
export type OwnCostItem = {
  quantity?: number | null;
  items?: Row[] | null;
  product?: {
    isOutsourced?: boolean | null;
    outsourcedCost?: number | null;
  } | null;
  materialId?: string | null;
  material?: { cost?: number | null; unit?: string | null } | null;
  materialVariation?: { cost?: number | null } | null;
};

export type OwnCost = {
  kind: 'OUTSOURCED' | 'MATERIAL';
  /** Em centavos */
  cost: number;
  /** Quanto foi vendido, na unidade comercial, para a tela do resultado */
  quantity: number;
  unit: string;
};

export function ownCostOf(item: OwnCostItem): OwnCost | null {
  if (item.product?.isOutsourced) {
    const unitCost = item.product.outsourcedCost ?? 0;
    const rows = item.items ?? [];
    // A medida vendida já leva a quantidade (a da linha, e a do item no
    // produto de várias linhas); sem linha, a quantidade do item
    const measure = rows.length ? soldMeasureOf(item) : item.quantity || 1;
    const cost = Math.round(unitCost * measure);
    if (!(cost > 0)) return null;
    // Uma cobrança só: a medida na unidade dela; várias, a quantidade do item
    const unitKind = rows.length === 1 ? (rows[0].unitKind ?? 'UNITY') : null;
    return {
      kind: 'OUTSOURCED',
      cost,
      quantity: unitKind
        ? measure / (RAW_UNITS[unitKind] ?? 1)
        : item.quantity || 1,
      unit: (unitKind && UNIT_LABEL[unitKind]) || 'un',
    };
  }
  if (item.materialId) {
    const unitCost = item.materialVariation?.cost ?? item.material?.cost ?? 0;
    const quantity = item.quantity || 1;
    const cost = Math.round(unitCost * quantity);
    if (!(cost > 0)) return null;
    return {
      kind: 'MATERIAL',
      cost,
      quantity,
      unit:
        UNIT_SYMBOL[item.material?.unit as keyof typeof UNIT_SYMBOL] ?? 'un',
    };
  }
  return null;
}
