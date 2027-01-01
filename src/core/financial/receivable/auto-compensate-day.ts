import { calendarDayKey, todayKey } from '../utils/calendar-day';

/**
 * O dia em que a parcela provisionada fica paga sozinha ("Compensar sozinho
 * na data", 01/01/2027): o do vencimento; provisionada depois dele, o dia em
 * que foi provisionada (o dinheiro não caiu antes do recebimento).
 * AAAA-MM-DD.
 */
export function autoCompensateDay(installment: {
  dueDate: Date | string;
  provisionDate?: Date | string | null;
}): string {
  const dueDay = calendarDayKey(installment.dueDate);
  const provisionDay = installment.provisionDate
    ? calendarDayKey(installment.provisionDate)
    : null;
  return provisionDay && provisionDay > dueDay ? provisionDay : dueDay;
}

/** O dia em que a opção foi ligada (AAAA-MM-DD, no fuso da operação). */
export const autoCompensateSinceDay = (since: Date | null | undefined) =>
  since ? todayKey(since) : null;

/** O mesmo dia, como a tela mostra (dd/MM/aaaa). */
export const autoCompensateSinceBR = (since: Date | null | undefined) =>
  autoCompensateSinceDay(since)?.split('-').reverse().join('/') ?? null;

/**
 * A opção vale do dia em que foi ligada em diante: a parcela com data de
 * antes continua esperando o Compensar ou a conciliação. Assim, ligar a
 * opção não lança nada nos meses que já passaram.
 */
export function autoCompensateCovers(
  day: string,
  since: Date | null | undefined,
): boolean {
  const sinceDay = autoCompensateSinceDay(since);
  return !sinceDay || day >= sinceDay;
}
