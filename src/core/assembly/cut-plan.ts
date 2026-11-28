/**
 * O plano de corte (CP-20; Maicol, 28/11/2026): as peças que a produção
 * corta, tiradas do retrato da composição vendida. Não é regra nova: sai da
 * fórmula que cada material já tem na composição.
 *
 * - por altura (PER_HEIGHT): N peças com a altura do item;
 * - por largura (PER_WIDTH): N peças com a largura;
 * - por perímetro (PER_PERIMETER): 2N com a largura e 2N com a altura;
 * - por área (PER_AREA): N peças de largura × altura (chapa, lona, vidro).
 *
 * N é o consumo por unidade da linha vezes a quantidade do item. As outras
 * fórmulas (fixa, por tempo, com campo extra, a fórmula aberta) não dizem a
 * medida de cada peça: a linha entra só com o total. Medidas em milímetros.
 */

type SnapshotLine = {
  kind?: string;
  name?: string;
  resource?: string | null;
  quantity?: number | null;
  unit?: string;
  formula?: string;
  perUnit?: number | null;
};

type SnapshotStage = {
  name?: string;
  sector?: string;
  measure?: { quantity?: number; width?: number; height?: number } | null;
  lines?: SnapshotLine[];
};

export type CutPiece = {
  stage: string;
  material: string;
  /** Quantas peças; nulo quando a linha só tem o total */
  pieces: number | null;
  /** Milímetros; nulo quando a peça não tem a medida */
  width: number | null;
  height: number | null;
  /** O total da linha, na unidade do material */
  total: number | null;
  unit: string;
};

const count = (value: number) => Math.round(value * 1000) / 1000;

export function cutPlan(
  snapshot: { measure?: SnapshotStage['measure']; stages?: SnapshotStage[] },
  itemMeasure?: SnapshotStage['measure'],
): CutPiece[] {
  const rows: CutPiece[] = [];
  for (const stage of snapshot?.stages ?? []) {
    const measure = stage.measure ?? snapshot.measure ?? itemMeasure ?? {};
    const quantity = Number(measure.quantity) || 1;
    const width = Number(measure.width) || 0;
    const height = Number(measure.height) || 0;
    for (const line of stage.lines ?? []) {
      if (line.kind !== 'MATERIAL') continue;
      const base = {
        stage: stage.name || stage.sector || '',
        material: line.resource || line.name || 'Material',
        total: line.quantity ?? null,
        unit: line.unit ?? '',
      };
      const each = count((Number(line.perUnit) || 0) * quantity);
      const piece = (pieces: number, w: number | null, h: number | null) =>
        rows.push({ ...base, pieces, width: w, height: h });
      if (each > 0 && line.formula === 'PER_HEIGHT' && height > 0) {
        piece(each, null, height);
      } else if (each > 0 && line.formula === 'PER_WIDTH' && width > 0) {
        piece(each, width, null);
      } else if (
        each > 0 &&
        line.formula === 'PER_PERIMETER' &&
        width > 0 &&
        height > 0
      ) {
        piece(each * 2, width, null);
        piece(each * 2, null, height);
      } else if (
        each > 0 &&
        line.formula === 'PER_AREA' &&
        width > 0 &&
        height > 0
      ) {
        piece(each, width, height);
      } else {
        rows.push({ ...base, pieces: null, width: null, height: null });
      }
    }
  }
  return rows;
}
