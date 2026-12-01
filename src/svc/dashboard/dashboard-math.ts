/**
 * As contas do painel inicial (Maicol, 01/12/2026), sem banco. As mesmas
 * definições do fluxo financeiro (flow.service `sumInstallmentTotals`): o
 * previsto é o valor mais o acréscimo; o aberto é o previsto menos o pago,
 * fora o cancelado, o pago e o provisionado; o vencido é o aberto com a data
 * antes de hoje. Datas sem horário, em AAAA-MM-DD. Dinheiro em reais.
 */

export type Installment = {
  /** Cliente, fornecedor ou colaborador do título */
  partyId: string | null;
  partyName: string | null;
  /** AAAA-MM-DD */
  dueDate: string;
  paidDate: string | null;
  amount: number;
  additionalFee: number | null;
  paidAmount: number | null;
  status: string;
  /** A forma de pagamento (Pix, boleto…), para as faixas do cartão */
  method: string | null;
  description?: string | null;
};

export const expectedOf = (inst: Installment) =>
  inst.status === 'CANCELED' ? 0 : inst.amount + (inst.additionalFee ?? 0);

export const openOf = (inst: Installment) =>
  ['CANCELED', 'PAID', 'PROVISIONED'].includes(inst.status)
    ? 0
    : Math.max(0, expectedOf(inst) - (inst.paidAmount ?? 0));

const cents = (value: number) => Math.round(value * 100) / 100;

const daysBetween = (from: string, to: string) =>
  Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      86_400_000,
  );

export type Bucket = {
  amount: number;
  count: number;
  /** Quantos clientes (ou fornecedores) diferentes */
  parties: number;
  /** A divisão pela forma de pagamento, da maior para a menor */
  segments: { label: string; amount: number }[];
  /** No vencido: há quantos dias venceu a mais antiga */
  oldestDays: number | null;
};

const NO_METHOD = 'Sem forma de pagamento';

export const bucketOf = (
  rows: { inst: Installment; value: number }[],
  today: string,
): Bucket => {
  const used = rows.filter((row) => row.value > 0);
  const byMethod = new Map<string, number>();
  for (const { inst, value } of used) {
    const label = inst.method || NO_METHOD;
    byMethod.set(label, (byMethod.get(label) ?? 0) + value);
  }
  const oldest = used.reduce<string | null>(
    (first, { inst }) =>
      !first || inst.dueDate < first ? inst.dueDate : first,
    null,
  );
  return {
    amount: cents(used.reduce((sum, row) => sum + row.value, 0)),
    count: used.length,
    parties: new Set(
      used.map(({ inst }) => inst.partyId ?? `sem:${inst.partyName}`),
    ).size,
    segments: [...byMethod.entries()]
      .map(([label, amount]) => ({ label, amount: cents(amount) }))
      .sort((a, b) => b.amount - a.amount),
    oldestDays: oldest && oldest < today ? daysBetween(oldest, today) : null,
  };
};

export type FinanceCards = {
  /** Pago no período, pela data do pagamento */
  paid: Bucket;
  /** Em aberto que vence hoje */
  dueToday: Bucket;
  /** Em aberto no prazo, com vencimento no período */
  open: Bucket;
  /** Tudo o que está em aberto e já venceu, de qualquer data */
  overdue: Bucket;
};

export const financeCardsOf = (
  installments: Installment[],
  period: { start: string; end: string },
  today: string,
): FinanceCards => {
  const inPeriod = (date: string | null) =>
    !!date && date >= period.start && date <= period.end;
  const withOpen = installments.map((inst) => ({ inst, value: openOf(inst) }));
  return {
    paid: bucketOf(
      installments
        .filter((inst) => inPeriod(inst.paidDate) && inst.status !== 'CANCELED')
        .map((inst) => ({ inst, value: inst.paidAmount ?? 0 })),
      today,
    ),
    dueToday: bucketOf(
      withOpen.filter(({ inst }) => inst.dueDate === today),
      today,
    ),
    open: bucketOf(
      withOpen.filter(
        ({ inst }) => inst.dueDate >= today && inPeriod(inst.dueDate),
      ),
      today,
    ),
    overdue: bucketOf(
      withOpen.filter(({ inst }) => inst.dueDate < today),
      today,
    ),
  };
};

/** Quem mais deve: só o vencido, somado por cliente (Maicol, 01/12/2026). */
export const debtorsOf = (
  installments: Installment[],
  today: string,
  limit = 5,
) => {
  const byParty = new Map<
    string,
    { name: string; amount: number; count: number; oldest: string }
  >();
  for (const inst of installments) {
    const value = openOf(inst);
    if (!value || inst.dueDate >= today) continue;
    const key = inst.partyId ?? `sem:${inst.partyName}`;
    const row = byParty.get(key) ?? {
      name: inst.partyName || 'Sem cliente',
      amount: 0,
      count: 0,
      oldest: inst.dueDate,
    };
    row.amount += value;
    row.count += 1;
    if (inst.dueDate < row.oldest) row.oldest = inst.dueDate;
    byParty.set(key, row);
  }
  return [...byParty.values()]
    .sort((a, b) => b.amount - a.amount)
    .slice(0, limit)
    .map((row) => ({
      name: row.name,
      amount: cents(row.amount),
      count: row.count,
      oldestDays: daysBetween(row.oldest, today),
    }));
};

/** As contas de cada dia, de hoje em diante: quantas e quanto em aberto. */
export const agendaOf = (
  installments: Installment[],
  days: string[],
): { date: string; count: number; amount: number }[] =>
  days.map((date) => {
    const rows = installments
      .filter((inst) => inst.dueDate === date)
      .map(openOf)
      .filter((value) => value > 0);
    return {
      date,
      count: rows.length,
      amount: cents(rows.reduce((sum, value) => sum + value, 0)),
    };
  });

/** Os próximos dias de expediente, com hoje (mesmo que hoje não seja). */
export const nextWorkDays = (
  today: string,
  quantity: number,
  calendar: { workDays: number[]; holidays: string[] },
): string[] => {
  const days = [today];
  const holidays = new Set(calendar.holidays);
  const cursor = new Date(`${today}T00:00:00Z`);
  // Um calendário sem dia de expediente não trava a conta
  for (let guard = 0; days.length < quantity && guard < 60; guard++) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const key = cursor.toISOString().slice(0, 10);
    if (calendar.workDays.includes(cursor.getUTCDay()) && !holidays.has(key)) {
      days.push(key);
    }
  }
  return days;
};

export const overdueDaysOf = (dueDate: string, today: string) =>
  daysBetween(dueDate, today);
