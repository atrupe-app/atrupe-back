/**
 * O valor de uma parcela: o dela mais o acréscimo da forma de pagamento
 * (Maicol, 31/12/2026). A venda de 1.050,00, com 50,00 de acréscimo, vale
 * 1.050,00 na lista, na baixa, nos relatórios e no recibo. O que a
 * operadora desconta entra à parte, como despesa de taxa.
 *
 * A parcela guarda os dois valores separados (`amount` e `additionalFee`);
 * cada tela somava ou não por conta própria, e os totais não batiam.
 */
export const installmentValueOf = (installment: {
  amount?: number | null;
  additionalFee?: number | null;
}): number => (installment.amount || 0) + (installment.additionalFee || 0);

/**
 * O valor que vai no recibo de uma parcela.
 *
 * - Sem pagamento informado: o valor da parcela, com o acréscimo.
 * - `feeIncluded`: o valor pago já traz o acréscimo (a baixa de hoje parte
 *   do valor cheio). Vale o que foi pago.
 * - Sem esse aviso (a baixa antiga, que partia do valor sem o acréscimo): o
 *   pago que já cobre a parcela inteira vale como está; o que não cobre
 *   ganha o acréscimo, como o recibo sempre fez.
 */
export function receiptValueOf(
  installment: { amount?: number | null; additionalFee?: number | null },
  paid: number | null | undefined,
  feeIncluded = false,
): number {
  const full = installmentValueOf(installment);
  if (paid === null || paid === undefined) return full;
  if (feeIncluded || paid >= full - 0.5) return paid;
  return paid + (installment.additionalFee || 0);
}
