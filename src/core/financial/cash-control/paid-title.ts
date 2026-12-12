import { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

export type PaidTitleInput = {
  companyId: string;
  /** O lançamento que já mexeu no saldo: a conta paga passa a ser dona dele */
  transactionId: string;
  /** INCOME vira conta a receber recebida; OUTCOME, conta a pagar paga */
  type: 'INCOME' | 'OUTCOME';
  /** Em centavos, positivo */
  amount: number;
  date: Date;
  bankAccountId: string;
  natureId: string;
  subCategoryId: string;
  description: string;
  paymentConditionId?: string | null;
  /** Para o histórico da conta */
  actor: { id: string | null; name: string };
  /** O texto do histórico: de onde a conta veio */
  origin: string;
};

/**
 * O lançamento com plano de contas feito fora do fluxo (a conciliação, o
 * ajuste do caixa) vira conta a pagar ou a receber já paga, dona do
 * lançamento. Assim ele aparece no fluxo, em A pagar e A receber e nos
 * relatórios, com as mesmas ações das outras contas. O saldo não muda: o
 * lançamento é o mesmo.
 */
export async function attachPaidTitle(tx: Tx, input: PaidTitleInput) {
  const amount = Math.abs(input.amount);
  const installment = {
    installmentNumber: 1,
    dueDate: input.date,
    amount,
    paidAmount: amount,
    status: 'PAID' as const,
    paidDate: input.date,
    paymentConditionId: input.paymentConditionId ?? null,
    bankAccountId: input.bankAccountId,
    transactionId: input.transactionId,
  };
  const title = {
    companyId: input.companyId,
    status: 'PAID' as const,
    description: input.description,
    referenceDate: input.date,
    natureId: input.natureId,
    subCategoryId: input.subCategoryId,
    totalAmount: amount,
    totalValue: amount,
    installmentQty: 1,
  };
  const history = {
    action: 'CREATE',
    description: input.origin,
    createdBy: input.actor.id!,
    createdByName: input.actor.name,
    metadata: { totalAmount: amount, installmentQty: 1 } as Prisma.JsonObject,
  };
  if (input.type === 'OUTCOME') {
    const payable = await tx.payable.create({
      data: {
        ...title,
        expenseSource: 'OTHER',
        installments: { create: installment },
      },
      select: { id: true, installments: { select: { id: true } } },
    });
    if (input.actor.id) {
      await tx.payableHistory.create({
        data: { payableId: payable.id, ...history },
      });
    }
    return {
      kind: 'payable' as const,
      id: payable.id,
      installmentId: payable.installments[0].id,
    };
  }
  const receivable = await tx.receivable.create({
    data: { ...title, installments: { create: installment } },
    select: { id: true, installments: { select: { id: true } } },
  });
  if (input.actor.id) {
    await tx.receivableHistory.create({
      data: { receivableId: receivable.id, ...history },
    });
  }
  return {
    kind: 'receivable' as const,
    id: receivable.id,
    installmentId: receivable.installments[0].id,
  };
}
