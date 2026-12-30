import { createHash } from 'crypto';

/** Os avisos que o assistente sabe dar; a rota só aceita estes. */
export const AI_NOTICE_KEYS = [
  'follow_up_due',
  'quotations_expiring',
  'receivables_overdue',
  'receivables_due_today',
  'payables_overdue',
  'payables_due_today',
  'cash_forgotten_open',
  'invoice_rejections',
  'certificate_expired',
  'certificate_expiring',
  'setup_products',
  'setup_clients',
  'setup_first_quotation',
  'setup_fiscal',
] as const;

export type AiNoticeKey = (typeof AI_NOTICE_KEYS)[number];

/** Os primeiros passos da conta nova: não são pendência do dia. */
export const isSetupNotice = (key: string) => key.startsWith('setup_');

/** Quantos registros por aviso são acompanhados, dos mais recentes. */
export const AI_NOTICE_REF_LIMIT = 300;

/**
 * A marca curta de um registro por trás de um aviso. Leva o que o faz ser
 * novidade: a parcela com o vencimento, o orçamento com a data do contato.
 * Não revela o registro, e cabe às centenas na resposta.
 */
export const noticeRef = (
  ...parts: (string | number | Date | null | undefined)[]
) =>
  createHash('sha1')
    .update(
      parts
        .map((part) =>
          part instanceof Date
            ? part.toISOString().slice(0, 10)
            : String(part ?? ''),
        )
        .join('|'),
    )
    .digest('hex')
    .slice(0, 10);
