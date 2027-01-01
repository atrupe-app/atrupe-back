/**
 * A parcela da linha, como as telas do financeiro a recebem.
 *
 * É a mesma no Fluxo financeiro, em Contas a receber e em Contas a pagar: as
 * três telas abrem as mesmas janelas (baixa, Compensar e consulta) com ela.
 * Até 01/01/2027 cada lista montava a sua, e as de Contas a receber e de
 * Contas a pagar ficaram sem a forma de pagamento, a conta e a data do
 * recebimento. Nelas a coluna "Forma de pagamento" saía vazia, a baixa abria
 * sem a forma, e o Compensar abria sem a conta e sem sugerir a taxa do cartão.
 */

/** O que a consulta da lista precisa trazer de cada parcela do título. */
export const CURRENT_INSTALLMENT_SELECT = {
  id: true,
  installmentNumber: true,
  status: true,
  amount: true,
  paidAmount: true,
  additionalFee: true,
  dueDate: true,
  paidDate: true,
  provisionDate: true,
  paymentCondition: { select: { id: true, name: true } },
  bankAccount: {
    select: {
      id: true,
      name: true,
      bank: { select: { id: true, name: true } },
    },
  },
} as const;

type CurrentInstallmentRow = {
  id: string;
  installmentNumber?: number | null;
  amount?: number | null;
  additionalFee?: number | null;
  paidAmount?: number | null;
  dueDate?: Date | string | null;
  paidDate?: Date | string | null;
  provisionDate?: Date | string | null;
  paymentCondition?: { id: string; name: string } | null;
  bankAccount?: {
    id: string;
    name: string;
    bank?: { id: string; name: string } | null;
  } | null;
};

/**
 * `status` já vem resolvido por quem chama: "Cancelado" para a parcela do
 * título cancelado, "Atrasado" para a que venceu.
 */
export function currentInstallmentView(
  currentInst: CurrentInstallmentRow,
  status: string,
) {
  return {
    id: currentInst.id,
    installmentNumber: currentInst.installmentNumber || 1,
    status,
    paymentCondition: currentInst.paymentCondition
      ? {
          id: currentInst.paymentCondition.id,
          name: currentInst.paymentCondition.name,
        }
      : null,
    bankAccount: currentInst.bankAccount
      ? {
          id: currentInst.bankAccount.id,
          name: currentInst.bankAccount.name,
        }
      : null,
    bank: currentInst.bankAccount
      ? {
          id: currentInst.bankAccount?.bank?.id,
          name: currentInst.bankAccount?.bank?.name,
        }
      : null,
    value: currentInst.amount || 0,
    additionalFee: currentInst.additionalFee || 0,
    dueDate: currentInst.dueDate,
    paidValue: currentInst.paidAmount || 0,
    // O dia em que foi recebido ou pago. Na conta que provisiona é o
    // provisionDate: o paidDate só é gravado na compensação
    paymentDate: currentInst.provisionDate
      ? new Date(currentInst.provisionDate)
      : currentInst.paidDate
        ? new Date(currentInst.paidDate)
        : null,
    compensateDate: currentInst.paidDate
      ? new Date(currentInst.paidDate)
      : null,
    current: true,
  };
}
