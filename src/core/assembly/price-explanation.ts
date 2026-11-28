/**
 * Explicar o preço (IA-4; Maicol, 28/11/2026): por que o mesmo produto saiu
 * por outro valor. Compara o retrato da composição de duas vendas, linha a
 * linha, e diz de onde vem a diferença: o custo do recurso mudou, a
 * quantidade mudou, a linha entrou ou saiu. A conta é do sistema, sem o
 * modelo: o mesmo par de vendas dá sempre a mesma explicação. Valores em
 * centavos.
 */

type Line = {
  name?: string;
  resource?: string | null;
  quantity?: number | null;
  unit?: string;
  unitCost?: number | null;
  cost?: number | null;
  sale?: number | null;
};

type Stage = { name?: string; sector?: string; lines?: Line[] };

export type PriceSnapshot = {
  /** O valor do item na venda */
  total: number;
  stages?: Stage[];
};

export type PriceReason =
  | 'UNIT_COST'
  | 'QUANTITY'
  | 'ADDED'
  | 'REMOVED'
  | 'OTHER';

export type PriceChange = {
  stage: string;
  resource: string;
  reason: PriceReason;
  /** Quanto esta linha mexeu no valor (positivo = encareceu) */
  delta: number;
  unit: string;
  unitCostFrom: number | null;
  unitCostTo: number | null;
  quantityFrom: number | null;
  quantityTo: number | null;
};

export type PriceExplanation = {
  from: number;
  to: number;
  diff: number;
  changes: PriceChange[];
  /** O que as linhas não explicam: margem, desconto, arredondamento */
  remainder: number;
};

const valueOf = (line: Line) => Math.round(line.sale ?? line.cost ?? 0);

const index = (stages: Stage[] | undefined) => {
  const map = new Map<string, { stage: string; line: Line }>();
  for (const stage of stages ?? []) {
    const stageName = stage.name || stage.sector || '';
    for (const line of stage.lines ?? []) {
      const resource = line.resource || line.name || '';
      const key = `${stageName}|${resource}`;
      const found = map.get(key);
      if (!found) {
        map.set(key, { stage: stageName, line: { ...line, resource } });
        continue;
      }
      // A mesma linha duas vezes na etapa: soma
      found.line = {
        ...found.line,
        quantity: (found.line.quantity ?? 0) + (line.quantity ?? 0),
        cost: (found.line.cost ?? 0) + (line.cost ?? 0),
        sale: (found.line.sale ?? 0) + (line.sale ?? 0),
      };
    }
  }
  return map;
};

const differs = (a: number | null | undefined, b: number | null | undefined) =>
  Math.abs((a ?? 0) - (b ?? 0)) > 1e-6;

export function explainPrice(
  previous: PriceSnapshot,
  current: PriceSnapshot,
): PriceExplanation {
  const before = index(previous.stages);
  const after = index(current.stages);
  const changes: PriceChange[] = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(key);
    const now = after.get(key);
    const delta = (now ? valueOf(now.line) : 0) - (old ? valueOf(old.line) : 0);
    if (!delta) continue;
    const line = (now ?? old)!;
    changes.push({
      stage: line.stage,
      resource: line.line.resource || 'Linha',
      reason: !old
        ? 'ADDED'
        : !now
          ? 'REMOVED'
          : differs(old.line.unitCost, now.line.unitCost)
            ? 'UNIT_COST'
            : differs(old.line.quantity, now.line.quantity)
              ? 'QUANTITY'
              : 'OTHER',
      delta,
      unit: line.line.unit ?? '',
      unitCostFrom: old?.line.unitCost ?? null,
      unitCostTo: now?.line.unitCost ?? null,
      quantityFrom: old?.line.quantity ?? null,
      quantityTo: now?.line.quantity ?? null,
    });
  }
  changes.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  const diff = Math.round(current.total - previous.total);
  const explained = changes.reduce((sum, change) => sum + change.delta, 0);
  return {
    from: Math.round(previous.total),
    to: Math.round(current.total),
    diff,
    changes,
    remainder: diff - explained,
  };
}
