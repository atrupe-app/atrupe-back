import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import axios from 'axios';
import { createPublicKey } from 'crypto';

export type ProviderName = 'GOOGLE' | 'MICROSOFT';

/** Quem o provedor diz que a pessoa é, depois de conferido. */
export interface ProviderIdentity {
  provider: ProviderName;
  /** O identificador da pessoa no provedor: não muda se ela trocar de e-mail. */
  subject: string;
  /** Em minúsculas, sem espaços nas pontas. */
  email: string;
  name: string;
}

interface Jwk {
  kid?: string;
  kty?: string;
  [key: string]: unknown;
}

const GOOGLE_KEYS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

const MICROSOFT_KEYS_URL =
  'https://login.microsoftonline.com/common/discovery/v2.0/keys';
/** O diretório das contas pessoais da Microsoft (Outlook, Hotmail, Live). */
const MICROSOFT_PERSONAL_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Por quanto tempo as chaves públicas do provedor dispensam nova busca. */
const KEYS_TTL_MS = 60 * 60 * 1000;
/** Intervalo mínimo entre duas buscas forçadas (chave desconhecida). */
const KEYS_REFETCH_MIN_MS = 60 * 1000;
/**
 * O comprovante sai do provedor e chega aqui em segundos, pelo servidor do
 * front. Um mais velho que isto é recusado: quem copiasse um não o usa depois.
 */
const MAX_TOKEN_AGE_SECONDS = 10 * 60;

const refused = () => new UnauthorizedException();

/** O e-mail que o provedor não garante: a tela oferece o e-mail e a senha. */
export const emailNotVerified = () =>
  new UnauthorizedException({
    code: 'PROVIDER_EMAIL_NOT_VERIFIED',
    message:
      'Não foi possível confirmar o seu e-mail com o provedor. Cadastre-se com e-mail e senha.',
  });

function isTrue(value: unknown): boolean {
  return value === true || value === 'true' || value === 1 || value === '1';
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Confere o comprovante (`id_token`) que o Google ou a Microsoft entregam ao
 * front quando a pessoa clica em "Continuar com…" (17/12/2026).
 *
 * A rota que recebe o comprovante é pública: nada do que vem nela vale sem
 * esta conferência. A assinatura é conferida com as chaves públicas do
 * provedor; o destinatário tem de ser o cadastro do Atrupe naquele provedor
 * (um comprovante emitido para outro site não serve); o emissor e a validade
 * também. Só passa o e-mail que o provedor garante ser da pessoa.
 */
@Injectable()
export class ProviderTokenService {
  private readonly logger = new Logger(ProviderTokenService.name);
  private readonly keys = new Map<string, { keys: Jwk[]; at: number }>();

  constructor(private readonly jwt: JwtService) {}

  /** O provedor está configurado nesta API? */
  isEnabled(provider: ProviderName): boolean {
    return !!this.clientId(provider);
  }

  private clientId(provider: ProviderName): string {
    return (
      (provider === 'GOOGLE'
        ? process.env.GOOGLE_CLIENT_ID
        : process.env.MICROSOFT_CLIENT_ID) ?? ''
    ).trim();
  }

  async verify(
    provider: ProviderName,
    idToken: unknown,
  ): Promise<ProviderIdentity> {
    const audience = this.clientId(provider);
    if (!audience || typeof idToken !== 'string' || !idToken) throw refused();

    const claims = await this.verifySignature(
      idToken,
      provider === 'GOOGLE' ? GOOGLE_KEYS_URL : MICROSOFT_KEYS_URL,
      audience,
    );

    const issuedAt = Number(claims.iat);
    if (
      !Number.isFinite(issuedAt) ||
      Date.now() / 1000 - issuedAt > MAX_TOKEN_AGE_SECONDS
    ) {
      throw refused();
    }

    return provider === 'GOOGLE'
      ? this.googleIdentity(claims)
      : this.microsoftIdentity(claims);
  }

  private googleIdentity(claims: Record<string, unknown>): ProviderIdentity {
    if (!GOOGLE_ISSUERS.includes(text(claims.iss))) throw refused();
    const subject = text(claims.sub);
    const email = text(claims.email).toLowerCase();
    if (!subject) throw refused();
    if (!email || !isTrue(claims.email_verified)) throw emailNotVerified();
    return {
      provider: 'GOOGLE',
      subject,
      email,
      name: text(claims.name) || email,
    };
  }

  /**
   * Na Microsoft, o campo `email` de uma conta de empresa pode trazer um
   * endereço que o dono nunca confirmou (a falha conhecida como "nOAuth"):
   * qualquer um cria um diretório e põe lá o e-mail de outra pessoa. Só vale
   * o e-mail das contas pessoais, que a Microsoft confirma, ou o que vem com
   * a declaração `xms_edov` (o dono do domínio foi verificado), que precisa
   * estar ligada no registro do app.
   */
  private microsoftIdentity(claims: Record<string, unknown>): ProviderIdentity {
    const tenant = text(claims.tid).toLowerCase();
    // O emissor leva o diretório da pessoa: com o endereço "common", cada
    // conta assina pelo seu. O formato é conferido antes de montar o esperado.
    if (
      !GUID.test(tenant) ||
      text(claims.iss) !== `https://login.microsoftonline.com/${tenant}/v2.0`
    ) {
      throw refused();
    }
    const subject = text(claims.sub);
    if (!subject) throw refused();
    const email = text(claims.email).toLowerCase();
    const verified =
      tenant === MICROSOFT_PERSONAL_TENANT || isTrue(claims.xms_edov);
    if (!email || !verified) throw emailNotVerified();
    return {
      provider: 'MICROSOFT',
      // O `sub` é próprio de cada app; com o diretório, não se repete
      subject: `${tenant}:${subject}`,
      email,
      name: text(claims.name) || email,
    };
  }

  private async verifySignature(
    idToken: string,
    keysUrl: string,
    audience: string,
  ): Promise<Record<string, unknown>> {
    let kid = '';
    try {
      const header = JSON.parse(
        Buffer.from(idToken.split('.')[0] ?? '', 'base64url').toString('utf8'),
      );
      // Só assinatura com chave pública: a chave pública é conhecida de
      // todos, e não pode servir de segredo de um algoritmo simétrico
      if (header?.alg !== 'RS256') throw refused();
      kid = text(header.kid);
    } catch {
      throw refused();
    }
    if (!kid) throw refused();

    const jwk = await this.keyOf(keysUrl, kid);
    if (!jwk || jwk.kty !== 'RSA') throw refused();

    try {
      const publicKey = createPublicKey({ key: jwk as any, format: 'jwk' })
        .export({ type: 'spki', format: 'pem' })
        .toString();
      // `secret`, e não `publicKey`: o JwtService prefere o segredo do módulo
      // (o da sessão) a qualquer `publicKey` passado aqui
      return this.jwt.verify(idToken, {
        secret: publicKey,
        algorithms: ['RS256'],
        audience,
      });
    } catch {
      throw refused();
    }
  }

  /** A chave pública pelo `kid`; desconhecido, busca as chaves de novo. */
  private async keyOf(keysUrl: string, kid: string): Promise<Jwk | null> {
    const find = (keys?: Jwk[]) => keys?.find((key) => key.kid === kid) ?? null;
    const cached = this.keys.get(keysUrl);
    const fresh = cached && Date.now() - cached.at < KEYS_TTL_MS;
    const known = fresh ? find(cached.keys) : null;
    if (known) return known;
    // O provedor troca as chaves de tempos em tempos. O intervalo mínimo
    // impede que comprovantes inventados façam uma busca a cada chamada
    if (cached && Date.now() - cached.at < KEYS_REFETCH_MIN_MS) {
      return find(cached.keys);
    }
    try {
      const res = await axios.get<{ keys?: Jwk[] }>(keysUrl, { timeout: 8000 });
      const keys = Array.isArray(res.data?.keys) ? res.data.keys : [];
      this.keys.set(keysUrl, { keys, at: Date.now() });
      return find(keys);
    } catch (error) {
      this.logger.error(
        `Chaves do provedor indisponíveis (${keysUrl}): ${error?.message}`,
      );
      return find(cached?.keys);
    }
  }
}
