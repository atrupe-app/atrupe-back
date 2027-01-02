/**
 * O resultado da locação por bem (área 14, LC-7 e §4.8; Maicol, 01/01/2027),
 * sem banco. Dinheiro em centavos.
 *
 *   resultado = recebido no período − custo do patrimônio no período
 *               − material, mão de obra e máquinas das locações recebidas
 *
 * O recebido é o do financeiro, nas datas das parcelas, sem repartir pelos
 * meses da locação. O custo é o do cadastro do patrimônio: a depreciação e
 * os custos dele (aluguel do terreno, energia, manutenção). O painel é a
 * máquina medida em dias na composição do produto de locação.
 */

import { parseGroupRef } from '../../core/asset/group-cost';

const DAY = 86_400_000;

export type Period = { days: number; months: number | null };

/** O custo de um mês no período: mês inteiro cheio; senão, pelos dias. */
export const costInPeriod = (monthly: number, period: Period) =>
  period.months !== null
    ? monthly * period.months
    : Math.round((monthly * period.days) / 30);

/**
 * A parte de um item no que a venda recebeu: o valor dele sobre o total da
 * venda com o frete. A venda só com a locação fica inteira com o painel.
 */
export const receivedShareOf = (
  received: number,
  itemValue: number,
  saleValue: number,
) => (saleValue > 0 ? Math.round((received * itemValue) / saleValue) : 0);

/**
 * Os dias do período em que o bem esteve alugado. Duas locações no mesmo dia
 * (dois anúncios no painel de LED) contam o dia uma vez. Datas sem hora, em
 * UTC, com o primeiro e o último dia dentro.
 */
export function occupiedDaysOf(
  rentals: { start: Date; end: Date }[],
  start: Date,
  end: Date,
) {
  const first = start.getTime();
  const last = end.getTime();
  const spans = rentals
    .map((rental) => [
      Math.max(rental.start.getTime(), first),
      Math.min(rental.end.getTime(), last),
    ])
    .filter(([from, to]) => to >= from)
    .sort((a, b) => a[0] - b[0]);
  let days = 0;
  let next = -Infinity;
  for (const [from, to] of spans) {
    const begin = Math.max(from, next);
    if (to < begin) continue;
    days += Math.round((to - begin) / DAY) + 1;
    next = to + DAY;
  }
  return days;
}

/**
 * A ocupação de referência no período (LC-7): a média mensal do patrimônio,
 * quando ela está em dias do mês. Só no bem único: nas peças iguais a média
 * soma os dias de todas.
 */
export const referenceDaysOf = (
  monthlyProductivity: number | null,
  single: boolean,
  period: Period,
) =>
  single &&
  monthlyProductivity !== null &&
  monthlyProductivity > 0 &&
  monthlyProductivity <= 31
    ? Math.round(
        Math.min(
          period.days,
          period.months !== null
            ? monthlyProductivity * period.months
            : (monthlyProductivity * period.days) / 30,
        ),
      )
    : null;

/** Um recurso da composição e o painel dele, quando é medido em dias. */
export type PanelUse = { resourceId: string | null; cost: number };

/**
 * Os painéis de um item, com a parte de cada um no valor recebido: pelo
 * custo na composição vendida. Sem custo nenhum, em partes iguais.
 */
export function panelSharesOf(
  uses: PanelUse[],
  panelOf: { get: (resourceId: string) => string | undefined },
): Map<string, number> {
  const costs = new Map<string, number>();
  for (const use of uses) {
    const panel = use.resourceId ? panelOf.get(use.resourceId) : undefined;
    if (panel) costs.set(panel, (costs.get(panel) ?? 0) + use.cost);
  }
  const total = [...costs.values()].reduce((sum, cost) => sum + cost, 0);
  return new Map(
    [...costs].map(([panel, cost]) => [
      panel,
      total > 0 ? cost / total : 1 / costs.size,
    ]),
  );
}

/**
 * O custo da venda que não é do painel (a lona, a impressão, a instalação),
 * na proporção do que já foi recebido dela.
 */
export const otherCostOf = (
  itemCost: number | null,
  panelCost: number,
  received: number,
  itemValue: number,
) =>
  itemCost === null || itemValue <= 0
    ? 0
    : Math.round(
        Math.max(itemCost - panelCost, 0) *
          Math.min(Math.max(received / itemValue, 0), 1),
      );

type PanelAsset = {
  id: string;
  name: string;
  groupId: string | null;
  group: { name: string } | null;
  setups: { id: string }[];
};

/**
 * Os painéis da empresa: cada bem medido em dias é um, e os bens iguais num
 * grupo são um só, como na composição. `panelOf` diz de que painel é cada
 * recurso de máquina (a configuração do bem ou o modo do grupo).
 */
export function panelsOf<A extends PanelAsset>(assets: A[]) {
  const byPanel = new Map<string, { id: string; name: string; assets: A[] }>();
  const inGroup = (groupId: string) =>
    assets.filter((asset) => asset.groupId === groupId).length;
  for (const asset of assets) {
    // Grupo de um bem só não é grupo: o bem aparece com o nome dele
    const grouped = !!asset.groupId && inGroup(asset.groupId) > 1;
    const id = grouped ? (asset.groupId as string) : asset.id;
    const panel = byPanel.get(id) ?? {
      id,
      name: (grouped && asset.group?.name) || asset.name,
      assets: [],
    };
    panel.assets.push(asset);
    byPanel.set(id, panel);
  }
  const panels = [...byPanel.values()];
  const setupPanel = new Map<string, string>(
    panels.flatMap((panel) =>
      panel.assets.flatMap((asset) =>
        asset.setups.map((setup) => [`machine:${setup.id}`, panel.id] as const),
      ),
    ),
  );
  const groupPanel = new Map<string, string>(
    panels.flatMap((panel) =>
      panel.assets.flatMap((asset) =>
        asset.groupId ? [[asset.groupId, panel.id] as const] : [],
      ),
    ),
  );
  const panelOf = {
    get: (resourceId: string) =>
      resourceId.startsWith('machine-group:')
        ? groupPanel.get(
            parseGroupRef(resourceId.slice('machine-group:'.length)).groupId,
          )
        : setupPanel.get(resourceId),
  };
  return { panels, panelOf };
}
