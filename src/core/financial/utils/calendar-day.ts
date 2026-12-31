import {
  parseProjectDayBoundary,
  toProjectDateKey,
} from '../../fiscal/utils/project-date.util';

/**
 * O dia de calendário de uma data do financeiro (31/12/2026), pela mesma
 * regra com que as telas mostram a data (`formatToCalendarDate` do front,
 * EC-1):
 *
 * - a data "só dia" (o vencimento, a competência, a data escolhida num
 *   calendário) é gravada à meia-noite UTC e vale pelo dia UTC;
 * - qualquer outro horário é um instante (a baixa feita às 21h30) e vale
 *   pelo dia no fuso da operação.
 *
 * O Fluxo financeiro, as listas e os relatórios cortavam o dia sempre em
 * UTC: a baixa feita depois das 21h aparecia no dia seguinte, com a linha
 * mostrando a data de um dia dentro do grupo de outro, e a conta que vencia
 * hoje virava "vencida" às 21h. O Controle de caixa já usava o fuso da
 * operação; os números das duas telas não batiam à noite e na virada do mês.
 */
export function calendarDayKey(date: Date | string): string {
  const value = new Date(date);
  const pure =
    value.getUTCHours() === 0 &&
    value.getUTCMinutes() === 0 &&
    value.getUTCSeconds() === 0 &&
    value.getUTCMilliseconds() === 0;
  return pure ? value.toISOString().slice(0, 10) : toProjectDateKey(value);
}

/** O dia de calendário, ou nulo quando não há data (ou ela é inválida). */
export function calendarDayOf(
  date: Date | string | null | undefined,
): string | null {
  if (!date) return null;
  const value = new Date(date);
  return Number.isNaN(value.getTime()) ? null : calendarDayKey(value);
}

/** Hoje (AAAA-MM-DD), no fuso da operação. */
export const todayKey = (now = new Date()) => toProjectDateKey(now);

/** A meia-noite UTC do dia: a data "só dia" gravada, e a data dos grupos. */
export const pureDate = (day: string) => new Date(`${day}T00:00:00.000Z`);

/** dd/MM/aaaa do dia de calendário da data. */
export function calendarDateBR(date: Date | string): string {
  const [year, month, day] = calendarDayKey(date).split('-');
  return `${day}/${month}/${year}`;
}

/** O dia, o mês por extenso e o ano do dia de calendário (os recibos). */
export function calendarDayParts(date: Date | string) {
  const key = calendarDayKey(date);
  const [year, , day] = key.split('-');
  const month = new Intl.DateTimeFormat('pt-BR', {
    month: 'long',
    timeZone: 'UTC',
  }).format(pureDate(key));
  return { day, month, year };
}

/** O dia tantos dias depois (ou antes). */
export const shiftDay = (day: string, days: number) =>
  new Date(pureDate(day).getTime() + days * 86_400_000)
    .toISOString()
    .slice(0, 10);

/** O período pedido por um filtro, em dias de calendário. */
export type DayRange = { start?: string | null; end?: string | null };

/** O período do filtro: a tela manda as datas sem hora. */
export const dayRangeOf = (
  start: Date | string | null | undefined,
  end: Date | string | null | undefined,
): DayRange => ({ start: calendarDayOf(start), end: calendarDayOf(end) });

/** A data cai entre os dias do período? Sem data, não. */
export function inCalendarDays(
  date: Date | string | null | undefined,
  range: DayRange,
): boolean {
  const day = calendarDayOf(date);
  if (!day) return false;
  if (range.start && day < range.start) return false;
  if (range.end && day > range.end) return false;
  return true;
}

/** A data é de um dia anterior ao informado? (o vencido: antes de hoje) */
export const isBeforeDay = (
  date: Date | string | null | undefined,
  day: string,
) => {
  const key = calendarDayOf(date);
  return !!key && key < day;
};

/**
 * O where de "a data do campo cai entre os dias do período", pela regra de
 * `calendarDayKey`. O intervalo é o dos instantes do fuso da operação, com
 * dois acertos para a data "só dia" (meia-noite UTC, que no Brasil são 21h
 * da véspera):
 * - a do primeiro dia fica antes do começo do intervalo e entra à parte;
 * - a do dia seguinte ao último cai dentro do intervalo e fica de fora.
 *
 * Devolve nulo quando o período não tem começo nem fim.
 */
export function calendarDayWhere(
  field: string,
  range: DayRange,
): Record<string, unknown> | null {
  const from = range.start
    ? parseProjectDayBoundary(range.start, 'start')
    : null;
  const to = range.end ? parseProjectDayBoundary(range.end, 'end') : null;
  if (!from && !to) return null;
  const instants = {
    [field]: {
      ...(from ? { gte: from } : {}),
      ...(to ? { lte: to, not: pureDate(shiftDay(range.end, 1)) } : {}),
    },
  };
  return from
    ? { OR: [instants, { [field]: pureDate(range.start) }] }
    : instants;
}

/**
 * O where de "a data do campo é de um dia anterior ao informado" (o vencido:
 * antes de hoje). A data "só dia" do próprio dia fica antes do começo do dia
 * no fuso da operação, e não é anterior a ele.
 */
export const beforeCalendarDayWhere = (field: string, day: string) => ({
  [field]: { lt: parseProjectDayBoundary(day, 'start'), not: pureDate(day) },
});
