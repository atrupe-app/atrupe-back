import { RequestMeta } from './account-review.service';

function header(req: any, name: string): string | null {
  const value = req?.headers?.[name];
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' && first.trim() ? first.trim() : null;
}

/**
 * O IP e o navegador de quem está na tela, como o servidor do front repassa
 * (`x-user-ip`, `x-user-agent`, `x-automation`).
 *
 * Só os cabeçalhos repassados contam. As chamadas saem do servidor do front,
 * e o IP e o user agent da própria requisição são os dele: usá-los faria todo
 * cadastro "repetir o IP" dos outros e toda chamada parecer de robô.
 */
export function browserMetaOf(req: any): RequestMeta {
  const automation = header(req, 'x-automation');
  return {
    ip: header(req, 'x-user-ip'),
    userAgent: header(req, 'x-user-agent'),
    automation: automation === '1' || automation === 'true',
  };
}
