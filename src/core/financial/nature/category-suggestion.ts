import { matchScore } from '../../ai/ai-text-match';

/**
 * A categoria sugerida para o lançamento (área 11 §8.3, AF-1 e AF-2; Maicol,
 * 28/11/2026): sai do que a empresa já classificou, sem o modelo e sem
 * gastar a cota da IA. Cada lançamento parecido vota na natureza e na
 * categoria dele: pela descrição e, com peso maior, pelo mesmo fornecedor ou
 * cliente (quem sempre é "Energia elétrica" já traz a categoria).
 *
 * Confiança alta (2 parecidos ou mais e 60% dos votos numa categoria): a
 * tela já preenche, e a pessoa só confirma. Baixa: a tela mostra a sugestão
 * para clicar.
 */

export type HistoryRow = {
  description: string | null;
  partyId: string | null;
  natureId: string;
  natureName: string | null;
  subCategoryId: string | null;
  subCategoryName: string | null;
};

export type CategorySuggestion = {
  suggestion: {
    natureId: string;
    natureName: string | null;
    subCategoryId: string | null;
    subCategoryName: string | null;
  } | null;
  confidence: 'HIGH' | 'LOW';
  /** Quantos lançamentos parecidos votaram */
  similar: number;
  /** A sugestão veio do fornecedor ou cliente, não só da descrição */
  byParty: boolean;
};

const MIN_SCORE = 0.3;
const PARTY_WEIGHT = 0.5;

export function suggestCategory(
  history: HistoryRow[],
  input: { description?: string | null; partyId?: string | null },
): CategorySuggestion {
  const description = (input.description ?? '').trim();
  const scored = history
    .map((row) => {
      const sameParty = !!input.partyId && row.partyId === input.partyId;
      const text = description
        ? matchScore(description, { name: row.description ?? '' })
        : 0;
      return { row, sameParty, score: text + (sameParty ? PARTY_WEIGHT : 0) };
    })
    .filter((entry) => entry.score >= MIN_SCORE);
  if (!scored.length) {
    return { suggestion: null, confidence: 'LOW', similar: 0, byParty: false };
  }
  const keyOf = (row: HistoryRow) =>
    `${row.natureId}|${row.subCategoryId ?? ''}`;
  const totals = new Map<string, number>();
  for (const { row, score } of scored) {
    totals.set(keyOf(row), (totals.get(keyOf(row)) ?? 0) + score);
  }
  const [bestKey, bestWeight] = [...totals.entries()].sort(
    (a, b) => b[1] - a[1],
  )[0];
  const total = [...totals.values()].reduce((sum, weight) => sum + weight, 0);
  const winners = scored.filter(({ row }) => keyOf(row) === bestKey);
  const best = winners[0].row;
  return {
    suggestion: {
      natureId: best.natureId,
      natureName: best.natureName,
      subCategoryId: best.subCategoryId,
      subCategoryName: best.subCategoryName,
    },
    confidence:
      scored.length >= 2 && bestWeight / total >= 0.6 ? 'HIGH' : 'LOW',
    similar: scored.length,
    byParty: winners.some((entry) => entry.sameParty),
  };
}
