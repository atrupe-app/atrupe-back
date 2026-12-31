import { Prisma } from '@prisma/client';
import { CashActor, reverseTransaction } from '../cash-control/cash-ledger';

type Tx = Prisma.TransactionClient;

/** O motivo gravado no título que saiu junto com a baixa desfeita. */
export const BAIXA_UNDONE_REASON = 'Cancelamento automático - baixa desfeita';

/** A descrição do título da diferença, a mesma na baixa e no desfazer. */
export const differenceDescriptionOf = (
  installmentNumber: number,
  titleDescription: string | null | undefined,
) =>
  `Diferença no pagamento da parcela ${installmentNumber} - ${titleDescription || 'Sem descrição'}`;

const EXTRA_SELECT = {
  id: true,
  installments: {
    select: { id: true, status: true, transactionId: true },
  },
} as const;

type Extra = {
  id: string;
  installments: {
    id: string;
    status: string;
    transactionId: string | null;
  }[];
};

/**
 * O que nasceu de uma baixa (31/12/2026): o título da diferença (juros,
 * multa, desconto) e o da taxa da operadora. Desfazer a baixa leva os dois
 * junto: o título é cancelado, a parcela dele deixa de estar paga e o
 * lançamento que ele fez na conta é estornado, como o da baixa (nada com
 * histórico é apagado, CX-2).
 *
 * Antes só o título da diferença mudava para cancelado: o dinheiro dela
 * continuava no saldo da conta e no caixa, e a taxa da operadora nem era
 * cancelada.
 *
 * O título novo guarda a parcela que o criou (`fromInstallmentId`). O de
 * antes desse campo é achado pela descrição da diferença, como sempre foi; a
 * taxa antiga não tem como ser achada com segurança e fica como está.
 *
 * Devolve quantos títulos saíram junto.
 */
export async function undoBaixaExtras(
  tx: Tx,
  origin: {
    installmentId: string;
    companyId: string | null | undefined;
    installmentNumber: number;
    titleDescription: string | null | undefined;
  },
  by: CashActor & { isAdmin?: boolean },
  reason?: string | null,
): Promise<number> {
  if (!origin.companyId) return 0;
  const where = {
    companyId: origin.companyId,
    status: { not: 'CANCELED' as const },
    OR: [
      { fromInstallmentId: origin.installmentId },
      {
        fromInstallmentId: null,
        description: differenceDescriptionOf(
          origin.installmentNumber,
          origin.titleDescription,
        ),
      },
    ],
  };
  const payables: Extra[] = await tx.payable.findMany({
    where,
    select: EXTRA_SELECT,
  });
  const receivables: Extra[] = await tx.receivable.findMany({
    where,
    select: EXTRA_SELECT,
  });

  // O que a parcela do título pôs na conta volta por um lançamento inverso
  const reverse = async (extra: Extra) => {
    for (const installment of extra.installments) {
      if (installment.status !== 'PAID' || !installment.transactionId) continue;
      await reverseTransaction(tx, installment.transactionId, by, reason);
    }
  };
  const settled = {
    status: 'CANCELED' as const,
    paidAmount: null,
    paidDate: null,
    provisionDate: null,
    // O lançamento estornado fica; a parcela se solta dele
    transactionId: null,
  };
  const canceled = {
    status: 'CANCELED' as const,
    cancelReason: BAIXA_UNDONE_REASON,
  };

  for (const extra of payables) {
    await reverse(extra);
    await tx.payableInstallment.updateMany({
      where: { payableId: extra.id },
      data: settled,
    });
    await tx.payable.update({ where: { id: extra.id }, data: canceled });
  }
  for (const extra of receivables) {
    await reverse(extra);
    await tx.receivableInstallment.updateMany({
      where: { receivableId: extra.id },
      data: settled,
    });
    await tx.receivable.update({ where: { id: extra.id }, data: canceled });
  }
  return payables.length + receivables.length;
}
