/**
 * Domínios de e-mail que não identificam uma empresa: os provedores gratuitos
 * e os de caixa temporária. O teste gratuito pede o e-mail da empresa
 * (decisão de 09/12/2026); quem não tem um fala com o suporte, que libera o
 * endereço em Super Admin › Contas em análise.
 */

/** Provedores gratuitos de uso pessoal, no Brasil e fora. */
export const FREE_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com',
  'googlemail.com',
  'hotmail.com',
  'hotmail.com.br',
  'outlook.com',
  'outlook.com.br',
  'live.com',
  'live.com.br',
  'msn.com',
  'yahoo.com',
  'yahoo.com.br',
  'ymail.com',
  'rocketmail.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'bol.com.br',
  'uol.com.br',
  'terra.com.br',
  'ig.com.br',
  'globo.com',
  'globomail.com',
  'zipmail.com.br',
  'r7.com',
  'oi.com.br',
  'protonmail.com',
  'proton.me',
  'pm.me',
  'gmx.com',
  'gmx.net',
  'mail.com',
  'zoho.com',
  'zohomail.com',
  'yandex.com',
  'yandex.ru',
  'tutanota.com',
  'tuta.io',
  'qq.com',
  '163.com',
  'aim.com',
  'inbox.com',
]);

/** Caixas temporárias: o endereço some depois de alguns minutos. */
export const DISPOSABLE_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  'mailinator.com',
  'mailinator.net',
  'yopmail.com',
  'yopmail.net',
  'guerrillamail.com',
  'guerrillamail.net',
  'guerrillamail.org',
  'guerrillamailblock.com',
  'sharklasers.com',
  'grr.la',
  'pokemail.net',
  'spam4.me',
  '10minutemail.com',
  '10minutemail.net',
  '10minemail.com',
  'temp-mail.org',
  'temp-mail.io',
  'tempmail.com',
  'tempmail.net',
  'tempmailo.com',
  'tempr.email',
  'tmpmail.org',
  'tmpmail.net',
  'throwawaymail.com',
  'trashmail.com',
  'trashmail.de',
  'getnada.com',
  'nada.email',
  'dispostable.com',
  'maildrop.cc',
  'mohmal.com',
  'emailondeck.com',
  'fakeinbox.com',
  'mintemail.com',
  'mailnesia.com',
  '1secmail.com',
  '1secmail.net',
  '1secmail.org',
  'moakt.com',
  'mytemp.email',
  'burnermail.io',
  'inboxkitten.com',
  'mailpoof.com',
  'spambox.us',
  'emailfake.com',
  'fakemail.net',
  'mail.tm',
  'mail.gw',
  'linshiyouxiang.net',
  'tempinbox.com',
  'discard.email',
  'harakirimail.com',
  'mailcatch.com',
  'jetable.org',
  'spamgourmet.com',
  'mvrht.net',
]);

/** O domínio do e-mail, em minúsculas; vazio quando o endereço não tem um. */
export function emailDomain(email: string | null | undefined): string {
  const value = (email ?? '').trim().toLowerCase();
  const at = value.lastIndexOf('@');
  return at > 0 ? value.slice(at + 1) : '';
}

/**
 * O domínio ou um domínio acima dele está na lista. Assim
 * `mail.yahoo.com.br` cai junto de `yahoo.com.br`.
 */
export function domainIn(
  domain: string,
  list: ReadonlySet<string> | readonly string[],
): boolean {
  const set = list instanceof Set ? list : new Set(list as readonly string[]);
  const parts = domain.toLowerCase().split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    if (set.has(parts.slice(i).join('.'))) return true;
  }
  return false;
}

export type EmailKind = 'CORPORATE' | 'FREE' | 'DISPOSABLE' | 'INVALID';

/** Classifica o endereço pelo domínio. */
export function classifyEmail(email: string | null | undefined): EmailKind {
  const domain = emailDomain(email);
  if (!domain || !domain.includes('.')) return 'INVALID';
  if (domainIn(domain, DISPOSABLE_EMAIL_DOMAINS)) return 'DISPOSABLE';
  if (domainIn(domain, FREE_EMAIL_DOMAINS)) return 'FREE';
  return 'CORPORATE';
}
