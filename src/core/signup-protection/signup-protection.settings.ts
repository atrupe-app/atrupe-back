/** Chave em `system_settings` com as regras da proteção do cadastro. */
export const SIGNUP_PROTECTION_SETTING_KEY = 'signup_protection';

export interface SignupProtectionSettings {
  /**
   * Barra os e-mails temporários no cadastro. O nome é o antigo: até
   * 12/12/2026 barrava também o e-mail pessoal (Gmail, Hotmail...), que agora
   * passa sempre.
   */
  corporateEmailRequired: boolean;
  /**
   * E-mails liberados pelo suporte: entram mesmo sendo temporários.
   *
   * A análise automática das contas em teste (passeio, celular repetido,
   * mesma conexão, domínio de concorrente) saiu em 12/12/2026, com as regras
   * dela; o que fica gravado delas é ignorado. A leitura automatizada é da
   * SEG-4 (AccessGuard), para todas as contas.
   */
  allowedEmails: string[];
  /**
   * Domínios que não passam pela regra do e-mail: as contas da própria
   * Atrupe e as do teste automático das telas.
   */
  exemptEmailDomains: string[];
}

export const DEFAULT_SIGNUP_PROTECTION: SignupProtectionSettings = {
  corporateEmailRequired: true,
  allowedEmails: [],
  exemptEmailDomains: [
    'atrupe.com.br',
    'teste.atrupe.com.br',
    'atrupe-test.com',
  ],
};

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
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
  return {
    corporateEmailRequired: bool(
      value.corporateEmailRequired,
      d.corporateEmailRequired,
    ),
    allowedEmails: list(value.allowedEmails, d.allowedEmails),
    exemptEmailDomains: list(value.exemptEmailDomains, d.exemptEmailDomains),
  };
}
