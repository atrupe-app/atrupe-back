/**
 * A parcela cancelada: ela própria, ou a que ficou em aberto num título
 * cancelado. Até 01/01/2027 cancelar uma conta já vencida deixava a parcela
 * em aberto no banco, e as canceladas antes disso seguem assim: quem lê
 * trata as duas do mesmo jeito, sem mexer no que está gravado. A parcela
 * paga continua paga: o dinheiro passou pela conta.
 */
export const isCanceledInstallment = (
  status: string | null | undefined,
  titleStatus: string | null | undefined,
) =>
  status === 'CANCELED' ||
  (titleStatus === 'CANCELED' &&
    (status === 'PENDING' || status === 'OVERDUE'));
