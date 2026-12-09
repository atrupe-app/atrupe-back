/**
 * Sinais de navegador automatizado: o que agentes de IA e robôs de captura
 * usam para abrir as telas sozinhos. Um navegador comum, aberto por uma
 * pessoa, não traz nenhum deles.
 */
const AUTOMATION_USER_AGENT =
  /HeadlessChrome|HeadlessShell|PhantomJS|Puppeteer|Playwright|Selenium|WebDriver|SlimerJS|python-requests|python-urllib|python-httpx|aiohttp|Scrapy|curl\/|Wget\/|Go-http-client|okhttp|libwww-perl|node-fetch|undici|axios\//i;

/**
 * O navegador é automatizado: ele mesmo diz (`navigator.webdriver`, que o
 * front envia) ou o user agent é de navegador sem tela ou de biblioteca.
 *
 * Só o user agent repassado do navegador (`x-user-agent`) conta: o das
 * chamadas que saem do servidor do front é o do próprio servidor.
 */
export function looksAutomated(
  userAgent: string | null | undefined,
  webdriver?: boolean | null,
): boolean {
  if (webdriver === true) return true;
  if (!userAgent) return false;
  return AUTOMATION_USER_AGENT.test(userAgent);
}

/** Só os dígitos do celular, a partir de 10 (DDD + número). */
export function phoneDigits(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  if (digits.length < 10) return null;
  // Com o 55 do país na frente, compara sem ele.
  return digits.length > 11 && digits.startsWith('55')
    ? digits.slice(2)
    : digits;
}

const ID_SEGMENT =
  /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-z]{20,}|(?=[^/]*\d)[0-9A-Za-z_-]{12,})$/i;

/**
 * A tela, sem o que muda de um registro para outro: `/orcamentos/123/editar`
 * e `/orcamentos/456/editar` são a mesma tela.
 */
export function normalizeScreenPath(path: string | null | undefined): string {
  const clean = (path ?? '').split(/[?#]/)[0].trim();
  const segments = clean
    .split('/')
    .filter(Boolean)
    .slice(0, 8)
    .map((segment) => (ID_SEGMENT.test(segment) ? ':id' : segment));
  return `/${segments.join('/')}`.slice(0, 200);
}
