import { Prisma } from '@prisma/client';
import { CashActor } from './cash-ledger';
import { attachPaidTitle } from './paid-title';

type Tx = Prisma.TransactionClient;
type Side = 'INCOME' | 'OUTCOME';

/** A categoria da quebra no plano de contas (CX-5: "quebra de caixa → a sua"). */
export const BREAKAGE_CATEGORY = 'Quebra de caixa';

/**
 * Onde a categoria nasce quando a empresa ainda não a tem: a falta é despesa
 * (com as tarifas e os juros pagos); a sobra é receita (com os descontos e os
 * juros recebidos). Os códigos são os do plano de contas padrão.
 */
const HOST: Record<
  Side,
  { level1: string; level2: string; code: string; description: string }
> = {
  OUTCOME: {
    level1: '02',
    level2: '02',
    code: '04',
    description: 'Despesas Financeiras',
  },
  INCOME: { level1: '01', level2: '02', code: '01', description: 'Vendas' },
};

/**
 * A natureza e a categoria "Quebra de caixa" da empresa, do lado certo
 * (despesa para a falta, receita para a sobra). Sem a categoria, ela é
 * criada na natureza padrão; sem nenhuma natureza daquele lado, devolve nulo.
 */
export async function breakageCategory(tx: Tx, companyId: string, side: Side) {
  const host = HOST[side];
  const existing = await tx.subCategory.findFirst({
    where: {
      companyId,
      isActive: true,
      description: { equals: BREAKAGE_CATEGORY, mode: 'insensitive' },
      nature: { isActive: true, level1: host.level1 },
    },
    orderBy: { createdAt: 'asc' },
    select: { id: true, natureId: true },
  });
  if (existing) {
    return { natureId: existing.natureId, subCategoryId: existing.id };
  }
  const ofSide = { companyId, isActive: true, level1: host.level1 };
  const nature =
    (await tx.nature.findFirst({
      where: {
        ...ofSide,
        description: { equals: host.description, mode: 'insensitive' },
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    })) ??
    (await tx.nature.findFirst({
      where: { ...ofSide, level2: host.level2, code: host.code },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    })) ??
    (await tx.nature.findFirst({
      where: ofSide,
      orderBy: [{ level2: 'asc' }, { code: 'asc' }, { createdAt: 'asc' }],
      select: { id: true },
    }));
  if (!nature) return null;
  // O próximo código livre da natureza, com dois dígitos como os outros
  const codes = await tx.subCategory.findMany({
    where: { natureId: nature.id },
    select: { code: true },
  });
  const last = Math.max(
    0,
    ...codes.map((row) => parseInt(row.code ?? '', 10) || 0),
  );
  const created = await tx.subCategory.create({
    data: {
      description: BREAKAGE_CATEGORY,
      code: String(last + 1).padStart(2, '0'),
      companyId,
      natureId: nature.id,
    },
    select: { id: true },
  });
  return { natureId: nature.id, subCategoryId: created.id };
}

export type BreakageTitleInput = {
  companyId: string;
  /** O lançamento da quebra, que já mexeu no saldo da conta */
  transactionId: string;
  /** OUTCOME é a falta; INCOME, a sobra */
  type: Side;
  /** Em centavos, positivo */
  amount: number;
  date: Date;
  bankAccountId: string;
  /** De onde veio, quando não é o caixa do dia: "FC nº 7" */
  source?: string;
  /** A explicação de quem fechou */
  note?: string | null;
  /** No nome de quem operava (4.1) */
  actor: CashActor;
  origin: string;
};

/**
 * A quebra do fechamento vira conta paga em "Quebra de caixa" (4.1, CX-5;
 * decisão do Maicol em 01/01/2027). Antes ela só mexia no saldo da conta:
 * não aparecia no fluxo, em A pagar, em A receber nem nos relatórios, e o
 * total deles não batia com o saldo. O saldo não muda: o lançamento é o
 * mesmo, e passa a levar o plano de contas.
 */
export async function attachBreakageTitle(tx: Tx, input: BreakageTitleInput) {
  const category = await breakageCategory(tx, input.companyId, input.type);
  if (!category) return null;
  await tx.transaction.update({
    where: { id: input.transactionId },
    data: category,
  });
  const description = [
    `${BREAKAGE_CATEGORY} · ${input.type === 'OUTCOME' ? 'falta' : 'sobra'}`,
    input.source,
    input.note?.trim(),
  ]
    .filter(Boolean)
    .join(' · ');
  return attachPaidTitle(tx, {
    companyId: input.companyId,
    transactionId: input.transactionId,
    type: input.type,
    amount: input.amount,
    date: input.date,
    bankAccountId: input.bankAccountId,
    natureId: category.natureId,
    subCategoryId: category.subCategoryId,
    description,
    actor: input.actor,
    origin: input.origin,
  });
}
