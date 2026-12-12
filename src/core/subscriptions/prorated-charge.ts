import { AsaasPaymentStatus, BillingType, Prisma } from '@prisma/client';
import { AsaasGatewayService } from './asaas-gateway.service';
import { PricingCycle } from './pricing/pricing.engine';
import { FIRST_DUE_DAYS, MIN_CHARGE_CENTS } from './checkout/contracting-steps';
import { proratedReferenceOf } from './prorated-reference';

export {
  isProratedCharge,
  proratedReferenceOf,
  PRORATED_REFERENCE_PREFIX,
} from './prorated-reference';

/**
 * A cobrança da diferença (decisão de 12/12/2026): o que se inclui numa
 * assinatura em curso — usuário adicional, módulo, espaço, ou o plano seguinte
 * pela troca do suporte — é liberado na hora e cobrado na hora, só pelo tempo
 * que falta até a renovação. Da renovação em diante, o valor novo já vem na
 * mensalidade (ou na anuidade). Sem pagamento, a cobrança vence e o bloqueio
 * por atraso segue a régua de sempre.
 *
 * Ela é avulsa no Asaas: não pertence à assinatura recorrente nem ao
 * parcelamento. Quem a liga à assinatura é a referência externa, que a
 * listagem das cobranças (`AsaasGatewayService.getChargesOf`) consulta — é por
 * ela que o atraso, o bloqueio e a regularização a enxergam.
 */
export const PRORATED_PAYMENT_KIND = 'PRORATION';

const DAY_MS = 86_400_000;

function subtractCycle(date: Date, cycle: PricingCycle): Date {
  const result = new Date(date.getTime());
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() - (cycle === 'YEARLY' ? 12 : 1));
  const lastDay = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

export interface Proration {
  /** O que se cobra agora; 0 quando não há o que cobrar. */
  cents: number;
  /** O valor bruto da proporção, antes do mínimo de cobrança. */
  proratedCents: number;
  remainingDays: number;
  periodDays: number;
  /** Até quando a cobrança vale: a próxima renovação. */
  periodEnd: Date;
}

/**
 * A diferença do ciclo (positiva: o que se inclui) pelos dias que faltam até a
 * renovação, contados como no crédito da evolução: a fração de dia conta como
 * dia inteiro. Abaixo do mínimo que o Asaas cobra, não se cobra nada — os dias
 * que faltam saem de graça.
 */
export function computeProration(input: {
  deltaCycleCents: number;
  cycle: PricingCycle;
  /** A próxima renovação ainda não paga. */
  periodEnd: Date;
  now: Date;
}): Proration {
  const end = input.periodEnd.getTime();
  const start = subtractCycle(input.periodEnd, input.cycle).getTime();
  const periodDays = Math.max(1, Math.round((end - start) / DAY_MS));
  const remainingDays = Math.min(
    periodDays,
    Math.max(
      0,
      Math.ceil((end - Math.max(input.now.getTime(), start)) / DAY_MS),
    ),
  );
  const proratedCents =
    input.deltaCycleCents > 0
      ? Math.round((input.deltaCycleCents * remainingDays) / periodDays)
      : 0;
  return {
    cents: proratedCents >= MIN_CHARGE_CENTS ? proratedCents : 0,
    proratedCents,
    remainingDays,
    periodDays,
    periodEnd: input.periodEnd,
  };
}

export interface OpenedProratedCharge {
  asaasPaymentId: string;
  valueCents: number;
  dueDate: Date;
  invoiceUrl: string | null;
}

/**
 * Abre a cobrança no Asaas. O cliente escolhe na fatura como pagar (Pix,
 * boleto ou cartão). O registro local vem depois, em `recordProratedCharge`,
 * dentro da transação de quem alterou a assinatura.
 */
export async function openProratedCharge(
  gateway: AsaasGatewayService,
  input: {
    subscriptionId: string;
    asaasCustomerId: string;
    proration: Proration;
    description: string;
    now: Date;
  },
): Promise<OpenedProratedCharge | null> {
  if (input.proration.cents <= 0) return null;
  const dueDate = new Date(input.now.getTime() + FIRST_DUE_DAYS * DAY_MS);
  const created = await gateway.createCharge({
    customer: input.asaasCustomerId,
    billingType: 'UNDEFINED',
    value: input.proration.cents / 100,
    dueDate: dueDate.toISOString().slice(0, 10),
    description: input.description,
    externalReference: proratedReferenceOf(input.subscriptionId),
  });
  return {
    asaasPaymentId: created.id,
    valueCents: input.proration.cents,
    dueDate: new Date(
      `${created.dueDate ?? dueDate.toISOString().slice(0, 10)}T12:00:00.000Z`,
    ),
    invoiceUrl: created.invoiceUrl ?? null,
  };
}

/** Desfaz a cobrança aberta quando o registro local não pôde ser feito. */
export async function cancelProratedCharge(
  gateway: AsaasGatewayService,
  charge: OpenedProratedCharge | null,
  logger: { error: (message: string) => void },
) {
  if (!charge) return;
  try {
    await gateway.deleteAsaasPayment(charge.asaasPaymentId);
  } catch (error) {
    logger.error(
      `RECONCILIAR: a cobrança ${charge.asaasPaymentId} ficou aberta no Asaas, mas a alteração não foi registrada: ${error.message}`,
    );
  }
}

export async function recordProratedCharge(
  tx: Prisma.TransactionClient,
  input: {
    subscriptionId: string;
    asaasCustomerId: string;
    billingType: BillingType | string | null;
    charge: OpenedProratedCharge;
    description: string;
    now: Date;
    periodEnd: Date;
  },
) {
  return tx.payment.create({
    data: {
      subscriptionId: input.subscriptionId,
      asaasPaymentId: input.charge.asaasPaymentId,
      asaasCustomerId: input.asaasCustomerId,
      value: input.charge.valueCents / 100,
      dueDate: input.charge.dueDate,
      // Na fatura o cliente escolhe; aqui fica a forma da assinatura.
      billingType: (input.billingType as BillingType) ?? 'PIX',
      status: AsaasPaymentStatus.PENDING,
      description: input.description,
      externalReference: proratedReferenceOf(input.subscriptionId),
      invoiceUrl: input.charge.invoiceUrl,
      // O período que ela paga entra no crédito de uma evolução futura.
      periodStart: input.now,
      periodEnd: input.periodEnd,
      grossValue: input.charge.valueCents / 100,
      kind: PRORATED_PAYMENT_KIND,
    },
  });
}
