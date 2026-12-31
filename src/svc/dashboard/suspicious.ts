/**
 * As ações a conferir (Maicol, 24/12/2026): o que foge do comum no
 * financeiro, tirado do histórico dos títulos, com quem fez, dia e hora. Só
 * avisa o administrador; nada é bloqueado. Cada regra descreve algo que a
 * tela deixa fazer: conferir no sistema antes de acrescentar outra.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
// São Paulo, sem horário de verão desde 2019
const SAO_PAULO_OFFSET_MS = 3 * 60 * 60 * 1000;

/** Data de competência ou vencimento mais velha que isso, no lançamento */
export const OLD_DATE_DAYS = 60;
/** Data mais à frente que isso, no lançamento */
export const FAR_DATE_DAYS = 365;
/** Baixa com data de pagamento mais velha que isso */
export const BACKDATED_PAYMENT_DAYS = 30;

export type SuspiciousKind =
  | 'old_date'
  | 'far_date'
  | 'payment_date'
  | 'new_supplier_paid'
  | 'same_day_cash'
  | 'undo_payment'
  | 'canceled_after_paid'
  // O estorno de uma transferência entre contas (30/12/2026)
  | 'transfer_reversed';

export type TitleEvent = {
  id: string;
  side: 'payable' | 'receivable';
  action: string;
  at: Date;
  userId: string;
  userName: string | null;
  metadata: Record<string, unknown> | null;
  title: {
    id: string;
    description: string | null;
    referenceDate: Date;
    firstDueDate: Date | null;
    totalAmount: number;
    installmentQty: number | null;
    /** Lançado à mão: o título da venda nasce do sistema */
    manual: boolean;
    partyName: string | null;
    /** Só no a pagar: quando o fornecedor foi cadastrado (o importado não conta) */
    supplierCreatedAt: Date | null;
    /** No a pagar lançado já pago: a forma de pagamento e o valor pago */
    paidOnCreate: { paymentConditionId: string | null; amount: number } | null;
    /** O histórico inteiro do título, do mais antigo ao mais novo */
    history: { action: string; userId: string; at: Date }[];
  };
};

export type SuspiciousAlert = {
  key: string;
  kind: SuspiciousKind;
  /** 'transfer': o aviso não é de um título (o estorno da transferência) */
  side: 'payable' | 'receivable' | 'transfer';
  at: string;
  userId: string;
  userName: string | null;
  titleId: string;
  description: string | null;
  partyName: string | null;
  /** Em centavos */
  amount: number;
  /** A data que chamou a atenção, quando a regra é de data */
  date: string | null;
};

/** O dia de um instante, em São Paulo, como data sem horário (meia-noite UTC). */
const localDay = (instant: Date) => {
  const local = new Date(instant.getTime() - SAO_PAULO_OFFSET_MS);
  return Date.UTC(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate(),
  );
};

/** O dia de uma data sem horário (competência, vencimento, pagamento). */
const plainDay = (date: Date) =>
  Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());

const dateOf = (value: unknown) => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
};

const PAID_ACTIONS = ['PAY_INSTALLMENT', 'PAID_WITH_DIFFERENCE'];

/**
 * Os avisos de uma lista de eventos do histórico. `cashConditionIds` são as
 * formas de pagamento em dinheiro da empresa.
 */
export const suspiciousOf = (
  events: TitleEvent[],
  cashConditionIds: Set<string>,
): SuspiciousAlert[] => {
  const alerts: SuspiciousAlert[] = [];
  for (const event of events) {
    const { title } = event;
    const day = localDay(event.at);
    const push = (
      kind: SuspiciousKind,
      amount: number,
      date: Date | null = null,
    ) =>
      alerts.push({
        key: `${kind}:${event.id}`,
        kind,
        side: event.side,
        at: event.at.toISOString(),
        userId: event.userId,
        userName: event.userName,
        titleId: title.id,
        description: title.description,
        partyName: title.partyName,
        amount: Math.round(amount),
        date: date ? new Date(plainDay(date)).toISOString() : null,
      });

    if (event.action === 'CREATE' && title.manual) {
      // A data mais antiga entre a competência e o primeiro vencimento
      const oldest =
        title.firstDueDate && title.firstDueDate < title.referenceDate
          ? title.firstDueDate
          : title.referenceDate;
      if (day - plainDay(oldest) > OLD_DATE_DAYS * DAY_MS) {
        push('old_date', title.totalAmount, oldest);
        continue;
      }
      // À frente: a competência, ou o vencimento de um título de parcela única
      const single =
        (title.installmentQty ?? 1) <= 1 ? title.firstDueDate : null;
      const farthest =
        single && single > title.referenceDate ? single : title.referenceDate;
      if (plainDay(farthest) - day > FAR_DATE_DAYS * DAY_MS) {
        push('far_date', title.totalAmount, farthest);
        continue;
      }
      // Lançado já pago: vale o mesmo que lançar e dar baixa em seguida
      const paid = event.side === 'payable' ? title.paidOnCreate : null;
      if (!paid) continue;
      if (
        title.supplierCreatedAt &&
        localDay(title.supplierCreatedAt) === day
      ) {
        push('new_supplier_paid', paid.amount);
      } else if (cashConditionIds.has(paid.paymentConditionId ?? '')) {
        push('same_day_cash', paid.amount);
      }
      continue;
    }

    if (PAID_ACTIONS.includes(event.action)) {
      const paidAmount =
        Number(event.metadata?.paidAmount ?? event.metadata?.amount) ||
        title.totalAmount;
      const paidDate = dateOf(event.metadata?.paidDate);
      if (paidDate) {
        const gap = day - plainDay(paidDate);
        if (gap > BACKDATED_PAYMENT_DAYS * DAY_MS || gap < -DAY_MS) {
          push('payment_date', paidAmount, paidDate);
        }
      }
      if (event.side !== 'payable') continue;
      if (
        title.supplierCreatedAt &&
        localDay(title.supplierCreatedAt) === day
      ) {
        push('new_supplier_paid', paidAmount);
        continue;
      }
      const conditionId = String(event.metadata?.paymentConditionId ?? '');
      const createdSameDay = title.history.some(
        (row) =>
          row.action === 'CREATE' &&
          row.userId === event.userId &&
          localDay(row.at) === day,
      );
      if (title.manual && createdSameDay && cashConditionIds.has(conditionId)) {
        push('same_day_cash', paidAmount);
      }
      continue;
    }

    if (event.action === 'UNDO_PAYMENT') {
      push(
        'undo_payment',
        Number(event.metadata?.revertedAmount) || title.totalAmount,
      );
      continue;
    }

    if (event.action === 'CANCEL' && title.manual) {
      // Pago antes de cancelar, sem a baixa ter sido desfeita depois
      let paid = 0;
      for (const row of title.history) {
        if (row.at >= event.at) break;
        if (PAID_ACTIONS.includes(row.action)) paid += 1;
        if (row.action === 'UNDO_PAYMENT') paid = Math.max(0, paid - 1);
      }
      if (paid > 0) push('canceled_after_paid', title.totalAmount);
    }
  }
  return alerts.sort((a, b) => (a.at < b.at ? 1 : -1));
};

/** O estorno de uma ponta da transferência, como sai do caixa. */
export type TransferReversal = {
  id: string;
  createdAt: Date;
  amount: number;
  description: string | null;
  reason: string | null;
  responsibleId: string | null;
  responsibleName: string | null;
  accountName: string | null;
};

/**
 * O aviso do estorno de uma transferência entre contas (Maicol, 30/12/2026):
 * todo estorno aparece, com quem fez, as contas, o motivo e o valor. Lançar e
 * depois estornar é o caminho clássico para esconder um desvio.
 */
export const transferReversalAlert = (
  row: TransferReversal,
): SuspiciousAlert => ({
  key: `transfer_reversed:${row.id}`,
  kind: 'transfer_reversed',
  side: 'transfer',
  at: row.createdAt.toISOString(),
  userId: row.responsibleId ?? '',
  userName: row.responsibleName,
  titleId: '',
  description: [
    row.accountName,
    (row.description ?? '').replace(/^Estorno · /, '') || null,
  ]
    .filter(Boolean)
    .join(' · '),
  partyName: row.reason ? `motivo: ${row.reason}` : null,
  amount: Math.round(row.amount),
  date: null,
});
