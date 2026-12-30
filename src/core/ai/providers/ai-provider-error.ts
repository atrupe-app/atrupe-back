/**
 * Por que o provedor não respondeu:
 * - `account`: a chave, o saldo ou a permissão da conta (401, 402, 403);
 * - `temporary`: fora do ar, lento ou no limite (sem resposta, 408, 429, 5xx);
 * - `request`: este pedido, e não o provedor (400 e resposta inválida).
 */
export type AiFailureKind = 'account' | 'temporary' | 'request';

const MAX_REASON = 300;

export class AiProviderError extends Error {
  constructor(
    reason: string,
    readonly kind: AiFailureKind,
    readonly statusCode?: number,
  ) {
    super(reason.slice(0, MAX_REASON));
  }
}

/** Chave inválida e saldo zerado também chegam como 400 ou 429. */
const ACCOUNT_REASON =
  /credit balance|current quota|insufficient_quota|billing|api key/i;

function kindOf(statusCode: number | undefined, reason: string): AiFailureKind {
  if (!statusCode) return 'temporary';
  if (statusCode < 500 && ACCOUNT_REASON.test(reason)) return 'account';
  if ([401, 402, 403].includes(statusCode)) return 'account';
  if ([408, 409, 425, 429].includes(statusCode) || statusCode >= 500) {
    return 'temporary';
  }
  return 'request';
}

/** O erro do axios, do SDK da Anthropic ou nosso, num formato só. */
export function providerErrorOf(error: any): AiProviderError {
  if (error instanceof AiProviderError) return error;
  const statusCode: number | undefined =
    error?.response?.status ??
    (typeof error?.status === 'number' ? error.status : undefined);
  const data = error?.response?.data;
  const reason = String(
    (typeof data === 'string' ? data : data?.error?.message) ||
      error?.message ||
      'Falha desconhecida.',
  );
  return new AiProviderError(reason, kindOf(statusCode, reason), statusCode);
}
