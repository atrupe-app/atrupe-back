import { CostCriterion } from '@prisma/client';
import { monthOfDate, monthsUpTo, shiftMonth } from './months';

/**
 * As despesas administrativas (DC-17, BC-T5, BC-T6): o pago da conta no
 * último mês completo e as médias de 3, 6 e 12 meses, e o custo mensal de
 * referência pelo critério da conta. Valores em centavos.
 */

/** A parcela de um título do contas a pagar, com a conta do título. */
export type ExpenseInstallment = {
  accountId: string;
  status: string;
  dueDate: Date;
  paidDate: Date | null;
  provisionDate: Date | null;
  amount: number;
  paidAmount: number | null;
  additionalFee: number | null;
};

export type AccountMovement = {
  /** O pago por mês (AAAA-MM) */
  byMonth: Map<string, number>;
  /** O primeiro mês com pagamento */
  firstMonth: string | null;
  /** O vencido e não pago até hoje: só aviso, fora da média */
  overdue: number;
};

/**
 * O que entra na média de cada conta (Maicol, 24/12/2026): o valor pago,
 * parcela por parcela, no mês em que foi paga. A parcela em aberto ou vencida
 * não entra; a vencida soma no aviso de "vencido e não pago". A data do
 * pagamento é a do fluxo financeiro: a da provisão (cartão) e, sem ela, a da
 * baixa. O título cancelado não chega aqui.
 */
export const movementsOf = (
  installments: ExpenseInstallment[],
  today: Date,
  untilMonth: string,
) => {
  const dayStart = new Date(today);
  dayStart.setUTCHours(0, 0, 0, 0);
  const byAccount = new Map<string, AccountMovement>();
  for (const row of installments) {
    const movement = byAccount.get(row.accountId) ?? {
      byMonth: new Map<string, number>(),
      firstMonth: null,
      overdue: 0,
    };
    byAccount.set(row.accountId, movement);
    const owed = row.amount + (row.additionalFee || 0);
    if (row.status === 'PAID' || row.status === 'PROVISIONED') {
      const paidOn = row.provisionDate ?? row.paidDate;
      if (!paidOn) continue;
      const month = monthOfDate(paidOn);
      if (month > untilMonth) continue;
      movement.byMonth.set(
        month,
        (movement.byMonth.get(month) ?? 0) + Math.round(row.paidAmount ?? owed),
      );
      if (movement.firstMonth === null || month < movement.firstMonth) {
        movement.firstMonth = month;
      }
    } else if (
      (row.status === 'PENDING' || row.status === 'OVERDUE') &&
      row.dueDate < dayStart
    ) {
      movement.overdue += Math.round(owed);
    }
  }
  return byAccount;
};

export type ExpenseStats = {
  lastMonth: number | null;
  avg3: number | null;
  avg6: number | null;
  avg12: number | null;
};

/**
 * `byMonth` é o pago da conta por mês; `firstMonth`, o primeiro mês com
 * pagamento nela. A média de N meses só existe com N meses de histórico
 * (antes disso, nula); o mês sem pagamento dentro do histórico conta zero.
 */
export const statsOf = (
  byMonth: Map<string, number>,
  firstMonth: string | null,
  reference: string,
): ExpenseStats => {
  const covers = (count: number) =>
    firstMonth !== null && firstMonth <= shiftMonth(reference, -(count - 1));
  const average = (count: number) =>
    covers(count)
      ? Math.round(
          monthsUpTo(reference, count).reduce(
            (sum, month) => sum + (byMonth.get(month) ?? 0),
            0,
          ) / count,
        )
      : null;
  return {
    lastMonth: covers(1) ? Math.round(byMonth.get(reference) ?? 0) : null,
    avg3: average(3),
    avg6: average(6),
    avg12: average(12),
  };
};

/**
 * O critério da conta que ninguém escolheu: a média mais longa que já tem
 * histórico, senão o último mês.
 */
export const defaultCriterionOf = (stats: ExpenseStats): CostCriterion =>
  stats.avg12 !== null
    ? 'AVG_12'
    : stats.avg6 !== null
      ? 'AVG_6'
      : stats.avg3 !== null
        ? 'AVG_3'
        : 'LAST_MONTH';

/** O valor do critério; `MANUAL` é o valor informado. */
export const criterionValueOf = (
  stats: ExpenseStats,
  criterion: CostCriterion,
  manualValue: number | null,
) =>
  ({
    LAST_MONTH: stats.lastMonth,
    AVG_3: stats.avg3,
    AVG_6: stats.avg6,
    AVG_12: stats.avg12,
    MANUAL: manualValue,
  })[criterion];

export type ExpenseShare = { sectorId: string; percentage: number };

/** A parte do custo de referência da conta que vai para um setor (BC-8). */
export const shareValueOf = (referenceValue: number, percentage: number) =>
  Math.round((referenceValue * percentage) / 100);

/** Os percentuais gravados na conta, só os maiores que zero. */
export const sharesOf = (allocations: unknown): ExpenseShare[] =>
  Array.isArray(allocations)
    ? allocations
        .filter(
          (share): share is ExpenseShare =>
            !!share &&
            typeof share.sectorId === 'string' &&
            typeof share.percentage === 'number' &&
            share.percentage > 0,
        )
        .map(({ sectorId, percentage }) => ({ sectorId, percentage }))
    : [];
