import { Prisma } from '@prisma/client';

/**
 * A origem do cadastro de teste (Maicol, 17/12/2026): de qual anúncio ou canal
 * a pessoa veio. O site institucional grava dois cookies (primeira visita e
 * visita mais recente); a tela do cadastro lê os dois e manda no primeiro
 * passo, para valer também no cadastro incompleto.
 *
 * Tudo aqui vem do navegador do visitante, que pode escrever o que quiser:
 * cada campo é conferido, limpo e cortado antes de ser gravado, e nada disto
 * lança erro — origem estranha vira origem vazia, e o cadastro segue.
 */

export interface SignupOrigin {
  source: string;
  medium: string;
  campaign: string;
  content: string;
  term: string;
  /** A página de entrada, sem parâmetros. */
  landing: string;
  /** O domínio de onde a pessoa veio. */
  referrer: string;
  /** Os códigos de clique das plataformas (gclid, fbclid...), para a 2ª etapa. */
  click_ids: Record<string, string>;
  /** Quando a visita aconteceu, em ISO. */
  ts: string;
}

export interface SignupOriginPair {
  first: SignupOrigin | null;
  last: SignupOrigin | null;
}

/** O que vai para as colunas da empresa ou do cadastro incompleto. */
export interface SignupOriginColumns {
  first: Prisma.InputJsonValue | typeof Prisma.JsonNull;
  last: Prisma.InputJsonValue | typeof Prisma.JsonNull;
  source: string | null;
  campaign: string | null;
}

/** Quem chegou sem anúncio, sem link marcado e sem site de origem. */
export const DIRECT_SOURCE = 'direto';

const TEXT_MAX = 150;
const URL_MAX = 300;
const CLICK_ID_MAX = 300;
const CLICK_ID_KEYS_MAX = 10;
const CLICK_ID_KEY = /^[a-z0-9_]{1,30}$/;
/** Acima disto o corpo inteiro é descartado sem ser lido campo a campo. */
const PAYLOAD_MAX = 8000;

/** Texto curto e sem caracteres de controle, de marcação ou de quebra. */
function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return (
    value
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f<>"'`\\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max)
  );
}

/** Só endereço http(s), sem parâmetros nem âncora. */
function cleanLanding(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2000) return '';
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    return cleanText(`${url.origin}${url.pathname}`, URL_MAX);
  } catch {
    return '';
  }
}

function cleanClickIds(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(value)) {
    if (Object.keys(out).length >= CLICK_ID_KEYS_MAX) break;
    const key = rawKey.toLowerCase();
    if (!CLICK_ID_KEY.test(key)) continue;
    const text = cleanText(rawValue, CLICK_ID_MAX);
    if (text) out[key] = text;
  }
  return out;
}

function cleanTimestamp(value: unknown): string {
  if (typeof value !== 'string' || value.length > 40) return '';
  const time = Date.parse(value);
  if (Number.isNaN(time)) return '';
  return new Date(time).toISOString();
}

/** Uma visita conferida, ou nulo quando não sobra nada que identifique. */
export function sanitizeOrigin(raw: unknown): SignupOrigin | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const origin: SignupOrigin = {
    source: cleanText(value.source, TEXT_MAX).toLowerCase(),
    medium: cleanText(value.medium, TEXT_MAX).toLowerCase(),
    campaign: cleanText(value.campaign, TEXT_MAX),
    content: cleanText(value.content, TEXT_MAX),
    term: cleanText(value.term, TEXT_MAX),
    landing: cleanLanding(value.landing),
    referrer: cleanText(value.referrer, TEXT_MAX).toLowerCase(),
    click_ids: cleanClickIds(value.click_ids),
    ts: cleanTimestamp(value.ts),
  };
  const identified =
    origin.source ||
    origin.medium ||
    origin.campaign ||
    origin.referrer ||
    Object.keys(origin.click_ids).length > 0;
  if (!identified) return null;
  if (!origin.source) origin.source = sourceFromClues(origin);
  return origin;
}

/** Sem `source`: o código de clique ou o site de origem dizem de onde veio. */
function sourceFromClues(origin: SignupOrigin): string {
  const ids = origin.click_ids;
  if (ids.gclid || ids.gbraid || ids.wbraid) return 'google';
  if (ids.fbclid) return 'meta';
  if (ids.oppref) return 'chatgpt';
  if (origin.referrer) return origin.referrer;
  return 'desconhecida';
}

/**
 * O que a tela do cadastro mandou (`{ first, last }`), conferido. Nulo quando
 * não veio nada aproveitável — é o caso da tela antiga, que não manda origem.
 */
export function sanitizeOriginPair(raw: unknown): SignupOriginPair | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  try {
    if (JSON.stringify(raw).length > PAYLOAD_MAX) return null;
    const value = raw as Record<string, unknown>;
    const first = sanitizeOrigin(value.first);
    const last = sanitizeOrigin(value.last);
    if (!first && !last) return null;
    // Com um cookie só, ele vale pelas duas visitas.
    return { first: first ?? last, last: last ?? first };
  } catch {
    return null;
  }
}

/**
 * A origem que o cadastro já guardava antes dos cookies: os parâmetros do
 * próprio link do cadastro, mandados no último passo. Serve de reserva quando
 * o primeiro passo não trouxe origem.
 */
export function originFromLegacyParams(params: {
  utm?: unknown;
  gclid?: unknown;
  oppref?: unknown;
}): SignupOriginPair | null {
  const utm =
    params.utm && typeof params.utm === 'object' && !Array.isArray(params.utm)
      ? (params.utm as Record<string, unknown>)
      : {};
  const origin = sanitizeOrigin({
    source: utm.utm_source,
    medium: utm.utm_medium,
    campaign: utm.utm_campaign,
    content: utm.utm_content,
    term: utm.utm_term,
    click_ids: { gclid: params.gclid, oppref: params.oppref },
  });
  return origin ? { first: origin, last: origin } : null;
}

export function originColumns(pair: SignupOriginPair): SignupOriginColumns {
  const main = pair.last ?? pair.first;
  return {
    first: pair.first
      ? (pair.first as unknown as Prisma.InputJsonValue)
      : Prisma.JsonNull,
    last: pair.last
      ? (pair.last as unknown as Prisma.InputJsonValue)
      : Prisma.JsonNull,
    source: main?.source || null,
    campaign: main?.campaign || null,
  };
}

/** O que as telas do Super Admin recebem: o resumo e as duas visitas. */
export function originForAdmin(row: {
  source: string | null;
  campaign: string | null;
  first: unknown;
  last: unknown;
}) {
  if (!row.source && !row.first && !row.last) return null;
  // Relido pelo mesmo crivo na saída: o que está no banco não vai cru à tela.
  const first = sanitizeOrigin(row.first);
  const last = sanitizeOrigin(row.last);
  return {
    source: row.source ? cleanText(row.source, TEXT_MAX) : (last?.source ?? ''),
    campaign: row.campaign ? cleanText(row.campaign, TEXT_MAX) : '',
    first,
    last,
  };
}

/** O valor do filtro "sem origem" nas listas do Super Admin. */
export const NO_ORIGIN_FILTER = 'sem-origem';

/** O filtro por origem, pronto para o `where` do Prisma. */
export function originFilter(value?: string): string | null | undefined {
  const text = cleanText(value, TEXT_MAX).toLowerCase();
  if (!text) return undefined;
  return text === NO_ORIGIN_FILTER ? null : text;
}

/** As colunas de origem do cadastro incompleto. */
export function mailOriginData(pair: SignupOriginPair) {
  const columns = originColumns(pair);
  return {
    originFirst: columns.first,
    originLast: columns.last,
    originSource: columns.source,
    originCampaign: columns.campaign,
  };
}

/** A origem guardada num cadastro incompleto, relida pelo mesmo crivo. */
export function originOfVerification(
  verification: { originFirst?: unknown; originLast?: unknown } | null,
): SignupOriginPair | null {
  if (!verification) return null;
  return sanitizeOriginPair({
    first: verification.originFirst,
    last: verification.originLast,
  });
}

/** Grava a origem na empresa que acabou de nascer. Sem origem, não faz nada. */
export async function saveCompanyOrigin(
  prisma: {
    company: {
      update(args: Prisma.CompanyUpdateArgs): Promise<unknown>;
    };
  },
  companyId: string,
  pair: SignupOriginPair | null,
): Promise<void> {
  if (!pair) return;
  const columns = originColumns(pair);
  await prisma.company.update({
    where: { id: companyId },
    data: {
      signupOriginFirst: columns.first,
      signupOriginLast: columns.last,
      signupOriginSource: columns.source,
      signupOriginCampaign: columns.campaign,
    },
  });
}
