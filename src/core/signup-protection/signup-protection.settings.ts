/** Chave em `system_settings` com as regras da proteção do cadastro. */
export const SIGNUP_PROTECTION_SETTING_KEY = 'signup_protection';

export type SuspicionRule =
  | 'automation'
  | 'duplicatePhone'
  | 'sharedIp'
  | 'blockedDomain'
  | 'tour';

export interface SignupProtectionSettings {
  /**
   * Barra os e-mails temporários no cadastro. O nome é o antigo: até
   * 12/12/2026 barrava também o e-mail pessoal (Gmail, Hotmail...), que agora
   * passa sempre.
   */
  corporateEmailRequired: boolean;
  /** Bloqueia a conta de teste no primeiro sinal de suspeita. */
  blockOnSuspicion: boolean;
  /** Cada sinal pode ser desligado sem desligar os outros. */
  rules: Record<SuspicionRule, boolean>;
  /**
   * O "passeio": muitas telas diferentes em pouco tempo e quase nada salvo.
   * Bloqueia quando, dentro de `windowMinutes`, a conta abriu ao menos
   * `minScreens` telas diferentes e salvou no máximo `maxWrites` vezes.
   */
  tour: { windowMinutes: number; minScreens: number; maxWrites: number };
  /** O IP do cadastro já abriu outro teste nestes dias. */
  sharedIpDays: number;
  /** Domínios de concorrentes: o cadastro entra bloqueado. */
  blockedEmailDomains: string[];
  /**
   * E-mails liberados pelo suporte: entram mesmo sendo pessoais e não caem
   * na regra do domínio bloqueado.
   */
  allowedEmails: string[];
  /**
   * Domínios que nunca são analisados: as contas da própria Atrupe e as do
   * teste automático das telas.
   */
  exemptEmailDomains: string[];
}

export const DEFAULT_SIGNUP_PROTECTION: SignupProtectionSettings = {
  corporateEmailRequired: true,
  blockOnSuspicion: true,
  rules: {
    automation: true,
    duplicatePhone: true,
    sharedIp: true,
    blockedDomain: true,
    tour: true,
  },
  tour: { windowMinutes: 120, minScreens: 25, maxWrites: 2 },
  sharedIpDays: 30,
  blockedEmailDomains: [],
  allowedEmails: [],
  exemptEmailDomains: [
    'atrupe.com.br',
    'teste.atrupe.com.br',
    'atrupe-test.com',
  ],
};

const RULES: SuspicionRule[] = [
  'automation',
  'duplicatePhone',
  'sharedIp',
  'blockedDomain',
  'tour',
];

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function int(value: unknown, fallback: number, min: number, max: number) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** Lista limpa: minúsculas, sem espaço, sem `@` na frente, sem repetição. */
function list(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return fallback;
  const items = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);
  return Array.from(new Set(items)).slice(0, 500);
}

/**
 * As regras gravadas, completadas pelos padrões: um campo que falte ou venha
 * fora do formato não desliga a proteção.
 */
export function normalizeSettings(raw: unknown): SignupProtectionSettings {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Record<
    string,
    any
  >;
  const d = DEFAULT_SIGNUP_PROTECTION;
  const rules = (value.rules ?? {}) as Record<string, unknown>;
  const tour = (value.tour ?? {}) as Record<string, unknown>;
  return {
    corporateEmailRequired: bool(
      value.corporateEmailRequired,
      d.corporateEmailRequired,
    ),
    blockOnSuspicion: bool(value.blockOnSuspicion, d.blockOnSuspicion),
    rules: Object.fromEntries(
      RULES.map((rule) => [rule, bool(rules[rule], d.rules[rule])]),
    ) as Record<SuspicionRule, boolean>,
    tour: {
      windowMinutes: int(tour.windowMinutes, d.tour.windowMinutes, 10, 1440),
      minScreens: int(tour.minScreens, d.tour.minScreens, 5, 500),
      maxWrites: int(tour.maxWrites, d.tour.maxWrites, 0, 100),
    },
    sharedIpDays: int(value.sharedIpDays, d.sharedIpDays, 1, 365),
    blockedEmailDomains: list(value.blockedEmailDomains, d.blockedEmailDomains),
    allowedEmails: list(value.allowedEmails, d.allowedEmails),
    exemptEmailDomains: list(value.exemptEmailDomains, d.exemptEmailDomains),
  };
}
