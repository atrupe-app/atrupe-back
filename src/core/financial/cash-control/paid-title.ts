import { PaymentStatus, Prisma } from '@prisma/client';
import { deleteEntryFilesInTx } from '../files/entry-files-cleanup';
import { resolveTitleStatus } from '../utils/title-status.util';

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
 * sai quando o caixa é reaberto). A conta de uma parcela só, que é como ela
 * nasce, sai inteira: a parcela, o histórico, os arquivos e a conta. A que o
 * usuário parcelou depois fica com as outras parcelas: só a da quebra sai, e
 * o total e a situação do título acompanham. Devolve as chaves dos arquivos,
 * para saírem do armazenamento depois que a transação fechar.
 */
export async function detachPaidTitle(
  tx: Tx,
  transactionId: string,
  actor?: { id: string | null; name: string },
) {
  const fileKeys: string[] = [];
  // A parcela em aberto não tem lançamento (`transactionId` nulo), e o
  // `NOT` do Prisma não a devolve: sem o `null` escrito, a conta parcelada
  // parecia ter uma parcela só e era apagada inteira
  const others = { OR: [{ transactionId: null }, { NOT: { transactionId } }] };
  const history = {
    action: 'UPDATE_INSTALLMENTS',
    description: 'Caixa reaberto: a parcela da quebra saiu desta conta',
    createdBy: actor?.id as string,
    createdByName: actor?.name,
  };

  const payables = await tx.payableInstallment.findMany({
    where: { transactionId },
    select: { id: true, payableId: true, amount: true },
  });
  for (const id of new Set(payables.map((row) => row.payableId))) {
    const kept = await tx.payableInstallment.findMany({
      where: { payableId: id, ...others },
      orderBy: { installmentNumber: 'asc' },
      select: { id: true, status: true },
    });
    if (kept.length) {
      const gone = payables.filter((row) => row.payableId === id);
      await tx.payableInstallment.deleteMany({
        where: { id: { in: gone.map((row) => row.id) } },
      });
      for (const [index, row] of kept.entries()) {
        await tx.payableInstallment.update({
          where: { id: row.id },
          data: { installmentNumber: index + 1 },
        });
      }
      const title = await tx.payable.findUnique({
        where: { id },
        select: { totalAmount: true },
      });
      const total = remainingTotal(title?.totalAmount, gone);
      await tx.payable.update({
        where: { id },
        data: {
          installmentQty: kept.length,
          totalAmount: total,
          totalValue: total,
          status: statusOf(kept),
        },
      });
      if (actor?.id) {
        await tx.payableHistory.create({
          data: { payableId: id, ...history },
        });
      }
      continue;
    }
    await tx.payableInstallment.deleteMany({ where: { payableId: id } });
    await tx.payableHistory.deleteMany({ where: { payableId: id } });
    fileKeys.push(...(await deleteEntryFilesInTx(tx, 'PAYABLE', id)));
    await tx.payable.delete({ where: { id } });
  }

  const receivables = await tx.receivableInstallment.findMany({
    where: { transactionId },
    select: { id: true, receivableId: true, amount: true },
  });
  for (const id of new Set(receivables.map((row) => row.receivableId))) {
    const kept = await tx.receivableInstallment.findMany({
      where: { receivableId: id, ...others },
      orderBy: { installmentNumber: 'asc' },
      select: { id: true, status: true },
    });
    if (kept.length) {
      const gone = receivables.filter((row) => row.receivableId === id);
      await tx.receivableInstallment.deleteMany({
        where: { id: { in: gone.map((row) => row.id) } },
      });
      for (const [index, row] of kept.entries()) {
        await tx.receivableInstallment.update({
          where: { id: row.id },
          data: { installmentNumber: index + 1 },
        });
      }
      const title = await tx.receivable.findUnique({
        where: { id },
        select: { totalAmount: true },
      });
      const total = remainingTotal(title?.totalAmount, gone);
      await tx.receivable.update({
        where: { id },
        data: {
          installmentQty: kept.length,
          totalAmount: total,
          totalValue: total,
          status: statusOf(kept),
        },
      });
      if (actor?.id) {
        await tx.receivableHistory.create({
          data: { receivableId: id, ...history },
        });
      }
      continue;
    }
    await tx.receivableInstallment.deleteMany({ where: { receivableId: id } });
    await tx.receivableHistory.deleteMany({ where: { receivableId: id } });
    fileKeys.push(...(await deleteEntryFilesInTx(tx, 'RECEIVABLE', id)));
    await tx.receivable.delete({ where: { id } });
  }
  return fileKeys;
}

/** O total do título sem as parcelas que saíram. */
function remainingTotal(
  total: number | null | undefined,
  gone: { amount: number | null }[],
) {
  const removed = gone.reduce((sum, row) => sum + (row.amount ?? 0), 0);
  return Math.max(0, Math.round((total ?? 0) - removed));
}

/** A situação do título pelas parcelas que ficaram; só provisionadas, em aberto. */
function statusOf(kept: { status: PaymentStatus }[]): PaymentStatus {
  return resolveTitleStatus(kept.map((row) => row.status)) ?? 'PENDING';
}
