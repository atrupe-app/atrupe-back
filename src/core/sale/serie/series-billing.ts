import { BiilingKind } from '@prisma/client';

/**
 * O faturamento da venda pela série e pelo plano (Maicol, 01/12/2026).
 *
 * - START: fatura só no pedido (a parcela entra no Fluxo financeiro ao
 *   aprovar). "Sem lançamento" continua em todos os planos.
 * - LITE em diante (recurso `can_bill_on_delivery_and_checkout`): a série
 *   pode faturar no pedido, na entrega, ou deixar o vendedor definir na
 *   venda (`SELLER_CHOICE`).
 * - "Cobrar na venda" (`ON_SALE`) também pede o recurso (decisão 4 da
 *   atualização do Start, 02/12/2026). A tela da série já escondia a opção
 *   no START pela mesma chave, mas o servidor aceitava a série. Por ser
 *   chave de plano, o Super Admin pode ligá-la no Start sem código.
 *
 * O orçamento nunca guarda `SELLER_CHOICE`: guarda a escolha do vendedor,
 * que nasce "no pedido".
 */
export const BILLING_FEATURE = 'can_bill_on_delivery_and_checkout';

/** As opções de série que pedem o recurso do plano. */
export const PLAN_BILLING_KINDS: readonly BiilingKind[] = [
  'ON_DELIVERY',
  'SELLER_CHOICE',
  'ON_SALE',
];

/** O que o vendedor pode escolher na série "O vendedor define na venda". */
export const SELLER_BILLING_CHOICES: readonly BiilingKind[] = [
  'ON_ORDER',
  'ON_DELIVERY',
];

export const billingNeedsPlan = (billing?: BiilingKind | null) =>
  !!billing && PLAN_BILLING_KINDS.includes(billing);

/**
 * O faturamento com que o orçamento nasce (ou fica, ao trocar de série).
 * `chosen` é o que o orçamento de origem tinha: vale na cópia de uma venda
 * da série em que o vendedor define.
 */
export const quotationBillingOf = (
  seriesBilling: BiilingKind,
  hasFeature: boolean,
  chosen?: BiilingKind | null,
): BiilingKind => {
  // Sem o recurso (START, ou a conta que desceu de plano com a série já
  // configurada), fatura no pedido
  if (!hasFeature && billingNeedsPlan(seriesBilling)) return 'ON_ORDER';
  if (seriesBilling === 'SELLER_CHOICE') {
    return chosen && SELLER_BILLING_CHOICES.includes(chosen)
      ? chosen
      : 'ON_ORDER';
  }
  return seriesBilling;
};

/**
 * O faturamento que a tela de pagamento pediu: só vale na série em que o
 * vendedor define, com o recurso do plano, e entre as duas escolhas. Fora
 * disso devolve `undefined` (o orçamento fica como está: o faturamento é
 * da série).
 */
export const requestedBillingOf = (
  seriesBilling: BiilingKind | null | undefined,
  hasFeature: boolean,
  requested?: string | null,
): BiilingKind | undefined =>
  seriesBilling === 'SELLER_CHOICE' &&
  hasFeature &&
  SELLER_BILLING_CHOICES.includes(requested as BiilingKind)
    ? (requested as BiilingKind)
    : undefined;
