/**
 * A meta de vendas do mês (Maicol, 01/12/2026), sem banco.
 *
 * A meta é de cada vendedor, por mês; a da empresa é a soma. Enquanto
 * ninguém define a meta do vendedor, a base é o resultado dele:
 *
 *   - sem mês anterior com venda: não há meta, só a venda do mês;
 *   - com um mês anterior: o resultado desse mês;
 *   - com dois ou mais: o resultado do melhor mês.
 *
 * A meta é dividida pelos dias úteis do mês: o esperado até hoje é a meta
 * do dia vezes os dias úteis que já passaram (hoje conta), e o andamento é
 * o vendido menos o esperado. Dinheiro em reais, como o relatório de vendas.
 */

export type GoalSource = 'DEFINED' | 'LAST_RESULT' | 'BEST_MONTH' | 'NONE';

/** O vendido num mês fechado (AAAA-MM). */
export type MonthResult = { month: string; sold: number };

export type GoalBase = {
  source: GoalSource;
  goal: number | null;
  /** O mês de onde a base saiu, quando ninguém definiu a meta. */
  baseMonth: string | null;
};

export const goalBaseOf = (
  defined: number | null | undefined,
  history: MonthResult[],
): GoalBase => {
  if (defined != null && defined > 0) {
    return { source: 'DEFINED', goal: defined, baseMonth: null };
  }
  const months = history.filter((row) => row.sold > 0);
  if (!months.length) return { source: 'NONE', goal: null, baseMonth: null };
  // No empate, o mês mais recente
  const best = months.reduce((top, row) =>
    row.sold > top.sold || (row.sold === top.sold && row.month > top.month)
      ? row
      : top,
  );
  return {
    source: months.length === 1 ? 'LAST_RESULT' : 'BEST_MONTH',
    goal: best.sold,
    baseMonth: best.month,
  };
};

/* ------------------------------------------------------------ dias úteis */

export type WorkCalendar = {
  /** 0 = domingo … 6 = sábado */
  workDays: number[];
  /** AAAA-MM-DD */
  holidays: string[];
};

export const DEFAULT_CALENDAR: WorkCalendar = {
  workDays: [1, 2, 3, 4, 5],
  holidays: [],
};

export type BusinessDays = {
  total: number;
  /** Até hoje, com hoje. No mês passado, todos; no mês que vem, nenhum. */
  elapsed: number;
  remaining: number;
};

const pad = (value: number) => String(value).padStart(2, '0');

export const businessDaysOf = (
  month: string,
  today: string,
  calendar: WorkCalendar = DEFAULT_CALENDAR,
): BusinessDays => {
  const [year, number] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const holidays = new Set(calendar.holidays);
  let total = 0;
  let elapsed = 0;
  for (let day = 1; day <= last; day++) {
    const key = `${month}-${pad(day)}`;
    const weekDay = new Date(Date.UTC(year, number - 1, day)).getUTCDay();
    if (!calendar.workDays.includes(weekDay) || holidays.has(key)) continue;
    total++;
    if (key <= today) elapsed++;
  }
  return { total, elapsed, remaining: total - elapsed };
};

/**
 * O ritmo da meta dia a dia: em cada dia do mês, a fração da meta que já
 * devia estar vendida (sobe só nos dias úteis). O gráfico multiplica pela
 * meta de quem está olhando.
 */
export const paceOf = (
  month: string,
  calendar: WorkCalendar = DEFAULT_CALENDAR,
): { date: string; share: number }[] => {
  const [year, number] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const total = businessDaysOf(month, `${month}-${pad(last)}`, calendar).total;
  const holidays = new Set(calendar.holidays);
  let done = 0;
  return Array.from({ length: last }, (_, index) => {
    const date = `${month}-${pad(index + 1)}`;
    const weekDay = new Date(Date.UTC(year, number - 1, index + 1)).getUTCDay();
    if (calendar.workDays.includes(weekDay) && !holidays.has(date)) done++;
    return {
      date,
      share: total ? Math.round((done / total) * 10000) / 10000 : 1,
    };
  });
};

/* ------------------------------------------------------------ o andamento */

export type GoalProgress = GoalBase & {
  sold: number;
  /** A meta de cada dia útil. */
  dailyGoal: number | null;
  /** Quanto já devia ter vendido até hoje. */
  expected: number | null;
  /** O vendido menos o esperado: positivo é acima da meta. */
  ahead: number | null;
  /** Quanto falta para a meta do mês; zero quando já bateu. */
  missing: number | null;
  /** Quanto precisa vender por dia útil que resta para bater a meta. */
  neededPerDay: number | null;
  /** Quanto da meta já foi vendido, em %, com uma casa. */
  reachedPercent: number | null;
};

const cents = (value: number) => Math.round(value * 100) / 100;

export const goalProgressOf = (
  base: GoalBase,
  sold: number,
  days: BusinessDays,
): GoalProgress => {
  const goal = base.goal;
  if (goal == null || goal <= 0) {
    return {
      ...base,
      goal: null,
      sold: cents(sold),
      dailyGoal: null,
      expected: null,
      ahead: null,
      missing: null,
      neededPerDay: null,
      reachedPercent: null,
    };
  }
  // Mês sem dia útil (calendário todo fechado): a meta vale inteira
  const expected = days.total ? (goal * days.elapsed) / days.total : goal;
  const missing = Math.max(0, goal - sold);
  return {
    ...base,
    goal: cents(goal),
    sold: cents(sold),
    dailyGoal: days.total ? cents(goal / days.total) : null,
    expected: cents(expected),
    ahead: cents(sold - expected),
    missing: cents(missing),
    neededPerDay: days.remaining ? cents(missing / days.remaining) : null,
    reachedPercent: Math.round((sold / goal) * 1000) / 10,
  };
};
