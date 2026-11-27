/**
 * O ponto de equilíbrio do relatório de vendas do PRO (backlog PR-5,
 * decidido em 27/11/2026), sem banco. Conta simples, como a do VivaSign
 * (legado-vivasign-relatorios.md §1): quanto a empresa precisa vender no mês
 * para pagar o custo do mês da Base de custos, depois do que sai de toda
 * venda (tributação, comissão e custo financeiro da Precificação).
 *
 *   precisa vender = custo do mês ÷ (1 − encargos)
 *
 * Não desconta o material de cada trabalho: a tela diz isso (BR-BE-006).
 * Dinheiro em centavos; encargos em décimos de ponto (60 = 6,0 %).
 */

export type BreakEvenStatus = 'OK' | 'NO_COSTS' | 'CHARGES_TOO_HIGH';

export type BreakEven = {
  status: BreakEvenStatus;
  /** Custo do mês da Base de custos (produtivo + administrativo). */
  fixedCost: number;
  /** Tributação + comissão + custo financeiro, em %. */
  chargesPercent: number;
  /** Quanto precisa vender num mês. */
  monthlyRequired: number | null;
  /** Quanto precisa vender no período filtrado. */
  periodRequired: number | null;
  /** Vendas aprovadas no período (o mesmo total do card "Vendas"). */
  sold: number;
  /** Quanto falta vender no período; zero quando já passou. */
  missing: number | null;
  /** Quanto do necessário já foi vendido, em %, com uma casa. */
  reachedPercent: number | null;
  /** Meses inteiros do período, ou nulo quando é proporcional aos dias. */
  months: number | null;
  days: number;
};

const DAY = 86_400_000;

const parseDay = (value: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
};

/**
 * Os dias do período (com o primeiro e o último) e, quando ele começa no dia
 * 1 e termina no último dia de um mês, quantos meses inteiros tem.
 */
export function periodOf(startDate: string, endDate: string) {
  const start = parseDay(startDate);
  const end = parseDay(endDate);
  if (start === null || end === null || end < start) {
    return { days: 0, months: null as number | null };
  }
  const days = Math.round((end - start) / DAY) + 1;
  const first = new Date(start);
  const last = new Date(end);
  const nextDay = new Date(end + DAY);
  const wholeMonths = first.getUTCDate() === 1 && nextDay.getUTCDate() === 1;
  const months = wholeMonths
    ? (last.getUTCFullYear() - first.getUTCFullYear()) * 12 +
      (last.getUTCMonth() - first.getUTCMonth()) +
      1
    : null;
  return { days, months };
}

export function breakEvenOf(input: {
  fixedCost: number;
  charges: number;
  sold: number;
  days: number;
  months: number | null;
}): BreakEven {
  const { fixedCost, charges, sold, days, months } = input;
  const base = {
    fixedCost,
    chargesPercent: Math.round(charges) / 10,
    sold,
    months,
    days,
  };
  const empty = {
    monthlyRequired: null,
    periodRequired: null,
    missing: null,
    reachedPercent: null,
  };
  if (!(fixedCost > 0)) return { status: 'NO_COSTS', ...base, ...empty };
  if (charges >= 1000) {
    return { status: 'CHARGES_TOO_HIGH', ...base, ...empty };
  }
  const monthlyRequired = Math.round(fixedCost / (1 - charges / 1000));
  const periodRequired =
    months !== null
      ? monthlyRequired * months
      : Math.round((monthlyRequired * days) / 30);
  return {
    status: 'OK',
    ...base,
    monthlyRequired,
    periodRequired,
    missing: Math.max(0, periodRequired - sold),
    reachedPercent:
      periodRequired > 0
        ? Math.round((sold / periodRequired) * 1000) / 10
        : null,
  };
}
