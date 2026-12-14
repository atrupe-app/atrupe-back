/**
 * Situação da parcela na importação do financeiro.
 *
 * O importador só reconhecia os quatro nomes do enum do Prisma, em inglês, e
 * caía em PENDING sem avisar diante de qualquer outro texto. O extrator do
 * legado emitia PAGO, então toda parcela baixada entrava em aberto e a data e
 * o valor do pagamento eram descartados junto — o cliente migrado via o
 * financeiro inteiro vencido. Planilha montada pelo próprio cliente escreve
 * PAGO, QUITADO ou BAIXADO pelo mesmo motivo.
 *
 * Aqui o texto vira uma situação do enum, e o que não vira é devolvido como
 * nulo para a validação reprovar antes da carga, em vez de perder dinheiro em
 * silêncio.
 */

export type ImportInstallmentStatus =
  | 'PENDING'
  | 'PAID'
  | 'OVERDUE'
  | 'CANCELED';

const SINONIMOS: Record<string, ImportInstallmentStatus> = {
  PENDING: 'PENDING',
  PENDENTE: 'PENDING',
  ABERTO: 'PENDING',
  ABERTA: 'PENDING',
  'EM ABERTO': 'PENDING',
  'A RECEBER': 'PENDING',
  'A PAGAR': 'PENDING',

  PAID: 'PAID',
  PAGO: 'PAID',
  PAGA: 'PAID',
  QUITADO: 'PAID',
  QUITADA: 'PAID',
  LIQUIDADO: 'PAID',
  LIQUIDADA: 'PAID',
  BAIXADO: 'PAID',
  BAIXADA: 'PAID',
  RECEBIDO: 'PAID',
  RECEBIDA: 'PAID',

  OVERDUE: 'OVERDUE',
  VENCIDO: 'OVERDUE',
  VENCIDA: 'OVERDUE',
  ATRASADO: 'OVERDUE',
  ATRASADA: 'OVERDUE',

  CANCELED: 'CANCELED',
  CANCELLED: 'CANCELED',
  CANCELADO: 'CANCELED',
  CANCELADA: 'CANCELED',
};

/** Lista para a mensagem de erro e para a descrição do campo no schema. */
export const SITUACOES_ACEITAS = Object.keys(SINONIMOS);

/**
 * Converte o texto da planilha numa situação do enum.
 *
 * Devolve null quando o campo está vazio ou quando o texto não corresponde a
 * nenhuma situação conhecida. Quem chama decide o que fazer com cada caso: a
 * validação reprova o texto desconhecido e a carga trata o vazio pela
 * presença da data de pagamento.
 */
export function normalizeInstallmentStatus(
  raw: string | null | undefined,
): ImportInstallmentStatus | null {
  const texto = String(raw ?? '')
    .normalize('NFD')
    // Remove os acentos para que PENDENTE e PÊNDENTE cheguem ao mesmo lugar
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();

  if (!texto) return null;
  return SINONIMOS[texto] ?? null;
}

/**
 * Situação a gravar, considerando também o pagamento informado.
 *
 * Sem situação na planilha, a data de pagamento preenchida é o sinal de que a
 * parcela foi baixada: era assim que o legado marcava a baixa antes de o
 * extrator passar a dizer a situação por extenso.
 */
export function resolveInstallmentStatus(item: {
  Status?: string | null;
  DataPagamento?: string | null;
}): ImportInstallmentStatus {
  const informada = normalizeInstallmentStatus(item.Status);
  if (informada) return informada;

  return String(item.DataPagamento ?? '').trim() ? 'PAID' : 'PENDING';
}
