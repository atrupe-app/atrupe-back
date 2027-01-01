import { Prisma } from '@prisma/client';
import { deleteEntryFilesInTx } from '../files/entry-files-cleanup';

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

/**
 * Desfaz a conta paga de um lançamento que vai ser apagado (a quebra que
 * sai quando o caixa é reaberto): a parcela, o histórico, os arquivos e a
 * conta. Só a conta de uma parcela só, que é como ela nasce; a que o usuário
 * parcelou depois fica. Devolve as chaves dos arquivos, para saírem do
 * armazenamento depois que a transação fechar.
 */
export async function detachPaidTitle(tx: Tx, transactionId: string) {
  const fileKeys: string[] = [];
  const payables = await tx.payableInstallment.findMany({
    where: { transactionId },
    select: { payableId: true },
  });
  for (const id of new Set(payables.map((row) => row.payableId))) {
    const others = await tx.payableInstallment.count({
      where: { payableId: id, NOT: { transactionId } },
    });
    if (others) continue;
    await tx.payableInstallment.deleteMany({ where: { payableId: id } });
    await tx.payableHistory.deleteMany({ where: { payableId: id } });
    fileKeys.push(...(await deleteEntryFilesInTx(tx, 'PAYABLE', id)));
    await tx.payable.delete({ where: { id } });
  }
  const receivables = await tx.receivableInstallment.findMany({
    where: { transactionId },
    select: { receivableId: true },
  });
  for (const id of new Set(receivables.map((row) => row.receivableId))) {
    const others = await tx.receivableInstallment.count({
      where: { receivableId: id, NOT: { transactionId } },
    });
    if (others) continue;
    await tx.receivableInstallment.deleteMany({ where: { receivableId: id } });
    await tx.receivableHistory.deleteMany({ where: { receivableId: id } });
    fileKeys.push(...(await deleteEntryFilesInTx(tx, 'RECEIVABLE', id)));
    await tx.receivable.delete({ where: { id } });
  }
  return fileKeys;
}
