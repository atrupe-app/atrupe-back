/**
 * O quadro ao lado do formulário de entrada (login, cadastro, senha, convite),
 * trocado pelo Super Admin sem publicar versão nova (Maicol, 02/12/2026).
 *
 * - `image`: a imagem do quadro; null volta à imagem padrão da marca, que
 *   fica no front.
 * - `notices`: os avisos de época (Natal, Ano-Novo, manutenção). No período
 *   de um aviso, ele entra no lugar da imagem; fora do período some sozinho.
 *
 * Guardado em `system_settings` (chave `login_panel`), como as outras
 * configurações do Super Admin. A leitura limpa o que estiver fora do
 * formato, para a tela de login nunca quebrar por um valor salvo errado.
 */

export const LOGIN_PANEL_KEY = 'login_panel';

export const IMAGE_POSITIONS = ['top', 'center', 'bottom'] as const;
export type ImagePosition = (typeof IMAGE_POSITIONS)[number];

export type LoginPanelImage = {
  url: string;
  /** Que parte da imagem aparece quando ela não é quadrada. */
  position: ImagePosition;
  /** O texto para quem não vê a imagem. */
  alt: string | null;
};

export type LoginPanelNotice = {
  /** Linha curta acima do título, ex.: "Boas festas". */
  eyebrow: string | null;
  title: string;
  text: string;
  /** Um emoji, opcional. */
  icon: string | null;
  /** Uma imagem pequena, opcional; com ícone e imagem, vale a imagem. */
  image: string | null;
  link: { label: string; href: string } | null;
  /** AAAA-MM-DD, inclusive. */
  from: string;
  until: string;
};

export type LoginPanel = {
  image: LoginPanelImage | null;
  notices: LoginPanelNotice[];
};

export const EMPTY_LOGIN_PANEL: LoginPanel = { image: null, notices: [] };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const text = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
};

const httpsUrl = (value: unknown): string | null => {
  const url = text(value, 2000);
  return url && /^https:\/\//i.test(url) ? url : null;
};

const imageOf = (raw: unknown): LoginPanelImage | null => {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const url = httpsUrl(value.url);
  if (!url) return null;
  const position = IMAGE_POSITIONS.includes(value.position as ImagePosition)
    ? (value.position as ImagePosition)
    : 'center';
  return { url, position, alt: text(value.alt, 200) };
};

const noticeOf = (raw: unknown): LoginPanelNotice | null => {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const title = text(value.title, 120);
  const from = typeof value.from === 'string' ? value.from : '';
  const until = typeof value.until === 'string' ? value.until : '';
  if (!title || !DAY.test(from) || !DAY.test(until) || from > until) {
    return null;
  }
  const rawLink = value.link as Record<string, unknown> | null | undefined;
  const linkHref = rawLink ? httpsUrl(rawLink.href) : null;
  const linkLabel = rawLink ? text(rawLink.label, 60) : null;
  return {
    eyebrow: text(value.eyebrow, 60),
    title,
    text: text(value.text, 400) ?? '',
    icon: text(value.icon, 16),
    image: httpsUrl(value.image),
    link: linkHref && linkLabel ? { label: linkLabel, href: linkHref } : null,
    from,
    until,
  };
};

/** O quadro como foi salvo, sem o que estiver fora do formato. */
export const loginPanelOf = (raw: unknown): LoginPanel => {
  if (!raw || typeof raw !== 'object') return EMPTY_LOGIN_PANEL;
  const value = raw as Record<string, unknown>;
  const notices = Array.isArray(value.notices)
    ? value.notices
        .map(noticeOf)
        .filter((notice): notice is LoginPanelNotice => notice !== null)
    : [];
  return { image: imageOf(value.image), notices };
};
