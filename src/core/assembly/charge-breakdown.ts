import { COMMERCIAL_FACTOR, ProductRow, rawAmountOf } from './assembly-graph';
import { UnitKind } from './engine/types';

/**
 * O custo por cobrança (decisões C1, C3 e C6 de 27/11/2026; Maicol,
 * 29/11/2026): o produto pode ter mais de uma linha de cobrança (Adesivo por
 * m² e Instalação por hora), e cada etapa da composição diz qual delas a
 * paga. O preço continua sendo o que a pessoa informou em cada linha; a
 * composição só dá o custo e o sugerido de cada uma.
 *
 * - Produto com uma cobrança só: todas as etapas são dela, como sempre foi.
 * - Com mais de uma: a etapa sem cobrança não empresta o custo a nenhuma
 *   linha (C6). O custo dela aparece separado e entra no custo do produto.
 *
 * Tudo aqui é valor: só sai para quem vê valores, na tela da composição.
 */

type Item = ProductRow['items'][number];

export type ChargeBlock = {
  id: string;
  cost: number;
  sale: number;
  chargeItemId: string | null;
};

export type ChargeLine = {
  id: string;
  name: string;
  unitKind: UnitKind;
  /** O preço que a pessoa cobra, em centavos por unidade comercial */
  unitPrice: number | null;
  /** Quanto de unidade comercial a medida tem nesta cobrança */
  amount: number;
  stages: number;
  cost: number;
  /** O sugerido da cobrança: a venda dos recursos das etapas dela */
  sale: number;
  suggestedUnitPrice: number | null;
  priceForMeasure: number | null;
  margin: number | null;
};

const kindOf = (item: Item) => (item.unitKind ?? 'UNITY') as UnitKind;

const round = (value: number, digits: number) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

/** Quanto a cobrança tem na medida padrão do cadastro, por peça. */
export const standardAmountOf = (item: Item) => {
  const kind = kindOf(item);
  if (kind === 'UNITY' || kind === 'SHEET') return 1;
  const amount = rawAmountOf(kind, item) / COMMERCIAL_FACTOR[kind];
  return amount > 0 ? amount : 1;
};

export const unitPriceOf = (item: Item) => {
  const raw = item.unitCost ?? 0;
  return raw > 0 ? Math.round(raw * COMMERCIAL_FACTOR[kindOf(item)]) : null;
};

export function chargeBreakdown(
  items: Item[],
  blocks: ChargeBlock[],
  /**
   * Quanto de cada cobrança a medida tem. A principal vem do cálculo da
   * composição; sem valor, vale a medida padrão do cadastro.
   */
  amounts: Record<string, number> = {},
) {
  const single = items.length === 1;
  const known = new Set(items.map((item) => item.id));
  const ownerOf = (block: ChargeBlock) =>
    single
      ? items[0].id
      : block.chargeItemId && known.has(block.chargeItemId)
        ? block.chargeItemId
        : null;

  const charges: ChargeLine[] = [...items]
    .sort(
      (a, b) =>
        (a.position ?? 0) - (b.position ?? 0) ||
        a.name.localeCompare(b.name, 'pt-BR'),
    )
    .map((item) => {
      const own = blocks.filter((block) => ownerOf(block) === item.id);
      const cost = own.reduce((sum, block) => sum + block.cost, 0);
      const sale = own.reduce((sum, block) => sum + block.sale, 0);
      const given = amounts[item.id];
      const amount = given && given > 0 ? given : standardAmountOf(item);
      const unitPrice = unitPriceOf(item);
      const priceForMeasure =
        unitPrice === null ? null : Math.round(unitPrice * amount);
      return {
        id: item.id,
        name: item.name,
        unitKind: kindOf(item),
        unitPrice,
        amount: round(amount, 4),
        stages: own.length,
        cost,
        sale,
        suggestedUnitPrice: own.length
          ? Math.round(sale / Math.max(amount, 0.0001))
          : null,
        priceForMeasure,
        margin:
          priceForMeasure && cost
            ? round(((priceForMeasure - cost) / priceForMeasure) * 100, 1)
            : null,
      };
    });

  const loose = blocks.filter((block) => ownerOf(block) === null);
  return {
    charges,
    // O custo sem cobrança (C6): a etapa que não é cobrada
    unassigned: {
      stages: loose.length,
      cost: loose.reduce((sum, block) => sum + block.cost, 0),
      sale: loose.reduce((sum, block) => sum + block.sale, 0),
    },
  };
}
