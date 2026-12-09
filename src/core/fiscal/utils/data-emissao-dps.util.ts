import { parseProjectDayBoundary, toProjectDateKey } from './project-date.util';

/** Um minuto, em milissegundos. */
export const ATRASO_EMISSAO_DPS_MS = 60_000;

/**
 * Data e hora de emissão da DPS, recuada em um minuto.
 *
 * O Ambiente Nacional da NFS-e recusa com E0008 — "a data de emissão da DPS
 * não pode ser posterior à data do seu processamento" — quando o relógio dele
 * está alguns segundos atrás do nosso. Não é defeito do documento: é diferença
 * de relógio, e ela aparece justamente quando o ambiente está instável e a
 * mensagem demora a ser processada. O suporte do provedor orientou emitir com
 * a hora atrasada em um minuto, e é o que o sistema legado já faz.
 *
 * O recuo não atravessa a meia-noite. Uma nota emitida 00:00:30 sairia datada
 * do dia anterior: desencontraria a emissão da competência e jogaria o
 * documento para outro período, um estrago maior do que a rejeição que
 * estamos evitando. Nesse caso vale o começo do próprio dia, que também
 * satisfaz a regra do Ambiente Nacional.
 *
 * O dia é o civil brasileiro, não o do relógio do contêiner, que roda em UTC.
 */
export function dataEmissaoDps(agora: Date = new Date()): Date {
  const recuada = new Date(agora.getTime() - ATRASO_EMISSAO_DPS_MS);
  const inicioDoDia = parseProjectDayBoundary(toProjectDateKey(agora), 'start');

  if (inicioDoDia && recuada < inicioDoDia) return inicioDoDia;
  return recuada;
}
