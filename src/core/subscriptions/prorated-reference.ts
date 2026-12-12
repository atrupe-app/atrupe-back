/**
 * A referência que liga a cobrança da diferença (ver `prorated-charge.ts`) à
 * assinatura. Fica à parte para o gateway consultá-la sem depender do resto.
 */
export const PRORATED_REFERENCE_PREFIX = 'proporcional:';

export function proratedReferenceOf(subscriptionId: string): string {
  return `${PRORATED_REFERENCE_PREFIX}${subscriptionId}`;
}

/** Cobrança da diferença, pela referência que ela leva no Asaas. */
export function isProratedCharge(charge: {
  externalReference?: string | null;
}): boolean {
  return !!charge.externalReference?.startsWith(PRORATED_REFERENCE_PREFIX);
}
