import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHmac, randomUUID } from 'crypto';
import { blockedError } from '../access-guard/blocked-error';
import {
  AccountReviewService,
  RequestMeta,
} from '../signup-protection/account-review.service';
import { UserService } from '../user/user.service';
import { BetaChannelService } from './beta-channel.service';
import { AuthUser } from './interfaces/auth.interfaces';
import { SessionAccessService } from './session-access.service';

/** Do aviso "Sua empresa está no beta" até o clique em "Entrar no beta". */
export const HANDOFF_EXPIRES_IN = '10m';

const HANDOFF_AUDIENCE = 'beta-handoff';

/** O que o ingresso leva: quem entra, e nada mais. */
export interface HandoffClaims {
  sub: string;
  jti: string;
  /** "Continuar conectado", marcado no login do endereço de sempre. */
  remember?: boolean;
  /** Fim da sessão de origem (epoch, em segundos): a do beta não passa dele. */
  until?: number;
}

/** Quem entrou pelo ingresso, e por quanto tempo a sessão vale. */
export interface HandoffEntry {
  user: AuthUser;
  remember: boolean;
  /** Segundos até o fim da sessão de origem; sem ela, o prazo do login. */
  expiresInSeconds?: number;
}

const ticketRefused = () =>
  new UnauthorizedException({
    code: 'HANDOFF_EXPIRED',
    message: 'O acesso direto expirou. Entre com seu e-mail e senha.',
  });

/**
 * A chave do ingresso sai do segredo da sessão, mas não é ele: assim um
 * ingresso nunca vale como token de acesso, nem o contrário. O segredo é lido
 * aqui, e não pelo import de constants.ts, que recusa carregar sem ele.
 */
export function handoffSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET environment variable must be defined');
  }
  return createHmac('sha256', secret).update(HANDOFF_AUDIENCE).digest('hex');
}

/**
 * Do endereço de sempre ao beta sem digitar a senha de novo (11/12/2026).
 *
 * Quem entra pelo endereço de sempre e já está no beta recebe um ingresso: um
 * token curto, de uso único, que o beta troca por uma sessão. Ele só sai para
 * quem acabou de provar quem é, com a senha certa no login ou com a sessão
 * ainda válida (a empresa que entrou no beta no meio do uso, e o
 * administrador que acabou de aceitar a atualização).
 */
@Injectable()
export class BetaHandoffService {
  /**
   * Os ingressos já usados, até vencerem. Na memória basta: a API do beta roda
   * numa cópia só, e o ingresso vence em minutos.
   */
  private readonly used = new Map<string, number>();

  constructor(
    private readonly jwt: JwtService,
    private readonly betaChannel: BetaChannelService,
    private readonly sessionAccess: SessionAccessService,
    private readonly accountReview: AccountReviewService,
    private readonly users: UserService,
  ) {}

  private issue(
    userId: string,
    claims: Pick<HandoffClaims, 'remember' | 'until'>,
  ): string {
    return this.jwt.sign(
      { sub: userId, jti: randomUUID(), ...claims },
      {
        secret: handoffSecret(),
        audience: HANDOFF_AUDIENCE,
        expiresIn: HANDOFF_EXPIRES_IN,
      },
    );
  }

  /**
   * A recusa do login de quem está no beta, com o ingresso junto. Só se chama
   * depois da senha certa. As outras recusas seguem como vieram.
   */
  withTicket(error: unknown, userId: string, remember: boolean): unknown {
    if (!(error instanceof ConflictException)) return error;
    const body = error.getResponse();
    if (
      typeof body !== 'object' ||
      (body as { code?: string }).code !== 'WRONG_CHANNEL_BETA'
    ) {
      return error;
    }
    return new ConflictException({
      ...body,
      ticket: this.issue(userId, { remember }),
    });
  }

  /**
   * O ingresso de quem já estava logado no endereço de sempre quando a empresa
   * entrou no beta. O token da sessão é conferido como em qualquer rota, menos
   * o endereço, que é o motivo do pedido. A sessão do beta acaba quando esta
   * acabaria: o ingresso muda de endereço, não renova.
   */
  async issueFromSession(authorization: unknown): Promise<{ ticket: string }> {
    const token =
      typeof authorization === 'string' && authorization.startsWith('Bearer ')
        ? authorization.slice('Bearer '.length).trim()
        : '';
    let claims: Record<string, any>;
    try {
      claims = this.jwt.verify(token);
    } catch {
      throw new UnauthorizedException();
    }
    if (!claims?.sub || !claims.companyId || !claims.exp) {
      throw new UnauthorizedException();
    }
    await this.sessionAccess.assertLinked(claims);
    await this.accountReview.assertNotUnderReview(claims.companyId);

    const { enabled } = await this.betaChannel.status(claims.companyId);
    if (this.betaChannel.isBetaApi() || !enabled) {
      throw new ConflictException({
        code: 'NOT_IN_BETA',
        message: 'Sua empresa não está no beta.',
      });
    }
    return { ticket: this.issue(claims.sub, { until: claims.exp }) };
  }

  /**
   * A troca do ingresso pela entrada, na API do beta. A senha já foi
   * conferida no endereço de sempre; tudo o mais que o login confere, confere
   * aqui também.
   */
  async redeem(ticket: unknown, meta: RequestMeta): Promise<HandoffEntry> {
    if (!this.betaChannel.isBetaApi() || typeof ticket !== 'string') {
      throw ticketRefused();
    }
    let claims: HandoffClaims & { exp: number };
    try {
      claims = this.jwt.verify(ticket, {
        secret: handoffSecret(),
        audience: HANDOFF_AUDIENCE,
      });
    } catch {
      throw ticketRefused();
    }
    if (!claims.sub || !claims.jti || !this.consume(claims)) {
      throw ticketRefused();
    }

    const { remember = false, until } = claims;
    const expiresInSeconds =
      until === undefined ? undefined : until - Math.floor(Date.now() / 1000);
    if (expiresInSeconds !== undefined && expiresInSeconds <= 0) {
      throw ticketRefused();
    }

    const user = (await this.users.findActiveById(
      claims.sub,
    )) as unknown as AuthUser | null;
    if (!user) throw ticketRefused();
    const automationBlock = await this.sessionAccess.automationBlockOf(user.id);
    if (automationBlock) {
      throw blockedError(automationBlock.definitive);
    }
    const companyId = user.employee?.[0]?.company?.id ?? null;
    await this.betaChannel.assertChannel(companyId);
    await this.accountReview.checkLogin(
      {
        email: user.email,
        companyId,
        isSystemAdmin:
          user.userRole?.some((role) => role.isSystemAdmin === true) ?? false,
      },
      meta,
    );
    return { user, remember, expiresInSeconds };
  }

  /** Marca o ingresso como usado; falso se já tinha sido. */
  private consume({ jti, exp }: { jti: string; exp: number }): boolean {
    const now = Date.now() / 1000;
    for (const [id, until] of this.used) {
      if (until <= now) this.used.delete(id);
    }
    if (this.used.has(jti)) return false;
    this.used.set(jti, exp);
    return true;
  }
}
