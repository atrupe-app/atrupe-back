/**
 * Os sinais de acesso automatizado (seguranca.md, SEG-4, decisão de
 * 26/10/2026): robô, script ou agente de IA tirando dados mais rápido do que
 * uma pessoa na tela. Ao primeiro sinal que estiver em "bloquear", a empresa
 * inteira é bloqueada na hora (12/12/2026). Não existe bloqueio definitivo
 * (14/12/2026): o Super Admin libera, e quem não deve voltar vai para a
 * lista negra.
 *
 * Cada sinal tem um modo, que o Super Admin troca sem publicar versão:
 * - `block`: bloqueia;
 * - `observe`: só registra, para calibrar o número antes de bloquear;
 * - `off`: nem registra.
 *
 * A armadilha e o navegador controlado por programa bloqueiam desde
 * 12/12/2026: uma pessoa na tela não dispara nenhum dos dois.
 *
 * Os de volume (páginas rápidas, requisições por minuto, vários módulos e
 * exportações) bloqueiam desde 14/12/2026, decisão do Maicol para a abertura
 * ao uso geral. Os números saíram do que a homologação registrou com eles em
 * "observar" (10 e 11/12/2026): com os números de antes, o uso normal
 * bloquearia qualquer empresa no primeiro minuto. Uma tela só já lista 3
 * módulos; o próprio sistema busca até 50 páginas em sequência ao carregar
 * materiais, papéis e processos; e uma passagem rápida pelas telas chega a
 * 300 requisições por minuto. Os de agora ficam acima do que a tela faz.
 *
 * "Registros por página" continua só observando: o próprio sistema pede
 * 9999 e 999999 registros em várias telas, e bloquearia todo mundo.
 *
 * A armadilha na tela (14/12/2026) é para o assistente de IA que roda no
 * navegador da própria pessoa (extensão), que não se declara automatizado e
 * só usa as telas: um link que a pessoa não vê nem alcança pelo teclado, com
 * nome de coisa valiosa, leva a uma tela que não existe no menu. Nasce
 * observando, até se ver no uso real que ninguém cai nela sem querer.
 *
 * Sem banco e sem relógio: a conta é feita aqui, e o serviço guarda o estado.
 */

export const SIGNALS = [
  'AUTOMATED_BROWSER',
  'TRAP',
  'SCREEN_TRAP',
  'NO_CLIENT_SIGNATURE',
  'FAST_PAGING',
  'VOLUME',
  'PAGE_ABOVE_LIMIT',
  'MANY_MODULES',
  'MANY_EXPORTS',
] as const;
export type Signal = (typeof SIGNALS)[number];

export const MODES = ['block', 'observe', 'off'] as const;
export type Mode = (typeof MODES)[number];

/** O que cada sinal quer dizer, para a tela e para o e-mail. */
export const SIGNAL_LABEL: Record<Signal, string> = {
  AUTOMATED_BROWSER:
    'Navegador controlado por programa (robô ou agente de IA abrindo as telas)',
  TRAP: 'Chamou uma rota que nenhuma tela do sistema usa',
  SCREEN_TRAP:
    'Abriu uma tela-armadilha, que só aparece para quem lê a página por programa',
  NO_CLIENT_SIGNATURE: 'Chamou a API sem passar pelo sistema',
  FAST_PAGING: 'Páginas de listagem em sequência, mais rápido do que se lê',
  VOLUME: 'Requisições demais em um minuto',
  PAGE_ABOVE_LIMIT: 'Pediu mais registros por página do que o sistema mostra',
  MANY_MODULES: 'Listagens de vários módulos em pouco tempo',
  MANY_EXPORTS: 'Exportações demais em pouco tempo',
};

export type GuardConfig = {
  modes: Record<Signal, Mode>;
  /** FAST_PAGING: páginas 2 em diante, quantas e em quantos segundos. */
  pagingCount: number;
  pagingSeconds: number;
  /** VOLUME: requisições por minuto. */
  perMinute: number;
  /** PAGE_ABOVE_LIMIT: o maior número de registros por página. */
  pageLimit: number;
  /** MANY_MODULES: módulos diferentes listados em quantos segundos. */
  modulesCount: number;
  modulesSeconds: number;
  /** MANY_EXPORTS: exportações em quantos minutos. */
  exportsCount: number;
  exportsMinutes: number;
};

export const DEFAULT_CONFIG: GuardConfig = {
  modes: {
    AUTOMATED_BROWSER: 'block',
    TRAP: 'block',
    SCREEN_TRAP: 'observe',
    NO_CLIENT_SIGNATURE: 'observe',
    FAST_PAGING: 'block',
    VOLUME: 'block',
    PAGE_ABOVE_LIMIT: 'observe',
    MANY_MODULES: 'block',
    MANY_EXPORTS: 'block',
  },
  pagingCount: 100,
  pagingSeconds: 30,
  perMinute: 600,
  pageLimit: 100,
  modulesCount: 20,
  modulesSeconds: 60,
  exportsCount: 10,
  exportsMinutes: 10,
};

const whole = (value: unknown, fallback: number, min: number, max: number) => {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max
    ? number
    : fallback;
};

/** A configuração salva, com o padrão no que faltar ou estiver fora do formato. */
export const configOf = (raw: unknown): GuardConfig => {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Record<
    string,
    unknown
  >;
  const savedModes = (
    value.modes && typeof value.modes === 'object' ? value.modes : {}
  ) as Record<string, unknown>;
  const modes = { ...DEFAULT_CONFIG.modes };
  for (const signal of SIGNALS) {
    const mode = savedModes[signal];
    if (MODES.includes(mode as Mode)) modes[signal] = mode as Mode;
  }
  const d = DEFAULT_CONFIG;
  return {
    modes,
    pagingCount: whole(value.pagingCount, d.pagingCount, 2, 1000),
    pagingSeconds: whole(value.pagingSeconds, d.pagingSeconds, 1, 600),
    perMinute: whole(value.perMinute, d.perMinute, 30, 100000),
    pageLimit: whole(value.pageLimit, d.pageLimit, 10, 100000),
    modulesCount: whole(value.modulesCount, d.modulesCount, 2, 100),
    modulesSeconds: whole(value.modulesSeconds, d.modulesSeconds, 5, 3600),
    exportsCount: whole(value.exportsCount, d.exportsCount, 1, 1000),
    exportsMinutes: whole(value.exportsMinutes, d.exportsMinutes, 1, 1440),
  };
};

/* --------------------------------------------------------------- a rota */

/**
 * As rotas que nenhuma tela chama. Têm nome de coisa valiosa para quem
 * procura o que copiar; quem chama com um login válido é automação.
 */
export const TRAP_PATHS = [
  '/export/all',
  '/backup/download',
  '/composition/formulas/all',
  '/pricing/method/export',
  '/internal/dump',
];

/**
 * As rotas que o navegador chama direto, com o token da sessão, sem passar
 * pelo servidor do site: o envio de anexos grandes (até 20 MB), que não cabe
 * na server action. Ficam fora da assinatura do front.
 */
const BROWSER_DIRECT = [
  /^\/production\/task\/storage$/,
  /^\/production\/task\/[^/]+\/attachment(\/|$)/,
  /^\/sale\/order-file\/[^/]+(\/|$)/,
  /^\/financial\/file\/[^/]+\/[^/]+$/,
];

/**
 * As telas-armadilha do site (14/12/2026): nenhum menu leva a elas. O link
 * fica escondido de quem olha a tela e de quem usa leitor de tela; quem chega
 * é o programa que lê o texto da página. O site avisa a tela aberta pelo
 * `page-view`, como avisa as outras.
 */
export const SCREEN_TRAP_PAGES = [
  '/exportacao-completa',
  '/documentacao-interna/regras-de-calculo',
];

export const isScreenTrap = (page: unknown) =>
  typeof page === 'string' &&
  SCREEN_TRAP_PAGES.some(
    (trap) => page === trap || page.startsWith(`${trap}/`),
  );

export const pathOf = (url: string) => (url || '').split('?')[0] || '/';

export const isTrap = (path: string) =>
  TRAP_PATHS.some((trap) => path === trap || path.startsWith(`${trap}/`));

export const isBrowserDirect = (path: string) =>
  BROWSER_DIRECT.some((pattern) => pattern.test(path));

/** O módulo de uma rota: o primeiro trecho (`/client/list` → `client`). */
export const moduleOf = (path: string) => path.split('/').filter(Boolean)[0];

export const isExport = (path: string) => /(^|\/)export(\/|$|-)/.test(path);

const LIMIT_PARAMS = ['limit', 'pageSize', 'perPage'];

export type RequestFacts = {
  method: string;
  path: string;
  query: Record<string, unknown>;
};

export const pageOf = (query: Record<string, unknown>) => {
  const page = Number(query.page);
  return Number.isFinite(page) ? page : null;
};

export const perPageOf = (query: Record<string, unknown>) => {
  for (const param of LIMIT_PARAMS) {
    const value = Number(query[param]);
    if (Number.isFinite(value)) return value;
  }
  return null;
};

/* ------------------------------------------------- o histórico da pessoa */

/** Os últimos pedidos de uma pessoa, em milissegundos. */
export type Trail = {
  all: number[];
  paging: number[];
  lists: { at: number; module: string }[];
  exports: number[];
};

export const emptyTrail = (): Trail => ({
  all: [],
  paging: [],
  lists: [],
  exports: [],
});

const since = (list: number[], from: number) => list.filter((at) => at >= from);

/**
 * Soma o pedido ao histórico e devolve os sinais que ele acende, com o que
 * foi visto ("12 páginas em 6 segundos"). O histórico guarda só a janela
 * maior, para não crescer.
 */
export const signalsOf = (
  trail: Trail,
  request: RequestFacts,
  now: number,
  config: GuardConfig,
): { trail: Trail; found: { signal: Signal; detail: string }[] } => {
  const found: { signal: Signal; detail: string }[] = [];
  const isGet = request.method === 'GET';
  const page = pageOf(request.query);
  const perPage = perPageOf(request.query);
  const isList = isGet && (page !== null || perPage !== null);

  const all = [...since(trail.all, now - 60_000), now];
  if (all.length > config.perMinute) {
    found.push({
      signal: 'VOLUME',
      detail: `${all.length} requisições em 1 minuto`,
    });
  }

  let paging = since(trail.paging, now - config.pagingSeconds * 1000);
  if (isGet && page !== null && page >= 2) {
    paging = [...paging, now];
    if (paging.length >= config.pagingCount) {
      const seconds = Math.max(1, Math.round((now - paging[0]) / 1000));
      found.push({
        signal: 'FAST_PAGING',
        detail: `${paging.length} páginas de listagem em ${seconds} segundos (${request.path})`,
      });
    }
  }

  if (perPage !== null && perPage > config.pageLimit) {
    found.push({
      signal: 'PAGE_ABOVE_LIMIT',
      detail: `${perPage} registros por página em ${request.path}`,
    });
  }

  let lists = trail.lists.filter(
    (item) => item.at >= now - config.modulesSeconds * 1000,
  );
  if (isList) {
    lists = [...lists, { at: now, module: moduleOf(request.path) }];
    const modules = Array.from(new Set(lists.map((item) => item.module)));
    if (modules.length >= config.modulesCount) {
      found.push({
        signal: 'MANY_MODULES',
        detail: `listagens de ${modules.length} módulos em ${config.modulesSeconds} segundos (${modules.join(', ')})`,
      });
    }
  }

  let exportTimes = since(trail.exports, now - config.exportsMinutes * 60_000);
  if (isExport(request.path)) {
    exportTimes = [...exportTimes, now];
    if (exportTimes.length > config.exportsCount) {
      found.push({
        signal: 'MANY_EXPORTS',
        detail: `${exportTimes.length} exportações em ${config.exportsMinutes} minutos`,
      });
    }
  }

  return { trail: { all, paging, lists, exports: exportTimes }, found };
};
