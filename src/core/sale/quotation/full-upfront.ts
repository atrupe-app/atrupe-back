import { wholeCents } from '../../financial/utils/whole-cents';

/**
 * A venda inteira paga à vista: a entrada cobre o total e não há parcelas
 * (Lista Lite 24/11, item 1). É o "Receber R$ X à vista" do cliente sem
 * crédito livre, e vale como condição de pagamento na aprovação.
 *
 * A entrada tem de ser o total de agora. Com o item, o frete ou o desconto
 * alterado depois, a condição ficou velha e a aprovação pede para revisar.
 */
export function isFullUpfront(sale: {
  totalValue?: number | null;
  deliveryValue?: number | null;
  payment?: {
    downPayment?: number | null;
    discountTotal?: number | null;
    commission?: { type: string; totalCommission: number | null } | null;
    _count?: { quotationInstallment: number };
  } | null;
}): boolean {
  const { payment } = sale;
  const downPayment = wholeCents(payment?.downPayment);
  if (!(downPayment > 0) || payment?._count?.quotationInstallment) return false;

  const commission =
    payment?.commission?.type === 'ADD'
      ? payment.commission.totalCommission || 0
      : 0;
  const total = wholeCents(
    (sale.totalValue || 0) +
      (sale.deliveryValue || 0) -
      (payment?.discountTotal || 0) +
      commission,
  );
  return Math.abs(downPayment - total) <= 1;
}
