import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHmac } from 'crypto';
import { PrismaService } from 'src/config/prisma/prisma.service';
import { blockedError } from '../../access-guard/blocked-error';
import {
  AccountReviewService,
  RequestMeta,
} from '../../signup-protection/account-review.service';
import { SignupProtectionService } from '../../signup-protection/signup-protection.service';
import { UserService } from '../../user/user.service';
import { AuthService } from '../auth.service';
import { BetaChannelService } from '../beta-channel.service';
import { BetaHandoffService } from '../beta-handoff.service';
import { AuthUser, LoginResponse } from '../interfaces/auth.interfaces';
import { SessionAccessService } from '../session-access.service';
import {
  ProviderIdentity,
  ProviderName,
  ProviderTokenService,
} from './provider-token.service';
import { ProviderSignupDto } from './provider.dto';

/** Do clique no botão do provedor até o fim da etapa "Dados da sua empresa". */
export const SIGNUP_VOUCHER_EXPIRES_IN = '30m';

const SIGNUP_VOUCHER_AUDIENCE = 'provider-signup';

/** O e-mail do provedor ainda não tem conta: a tela abre o cadastro. */
export interface ProviderSignupOffer {
  signup: string;
  name: string;
  email: string;
}

export type ProviderEntry =
  | { entered: true; login: LoginResponse }
  | ({ entered: false } & ProviderSignupOffer);

/**
 * A chave do vale de cadastro sai do segredo da sessão, mas não é ele, como a
 * do ingresso do beta: um vale nunca vale como token de acesso.
 */
function voucherSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET environment variable must be defined');
  }
  return createHmac('sha256', secret)
    .update(SIGNUP_VOUCHER_AUDIENCE)
    .digest('hex');
}

const voucherRefused = () =>
  new UnauthorizedException({
    code: 'PROVIDER_SIGNUP_EXPIRED',
    message:
      'O cadastro expirou. Clique de novo no botão do Google ou da Microsoft.',
  });

/** Só o titular da conta entra pelo provedor (Maicol, 17/12/2026). */
const onlyOwner = () =>
  new ForbiddenException({
    code: 'PROVIDER_ONLY_OWNER',
    message:
      'Entre com o e-mail e a senha que o administrador da sua empresa cadastrou.',
  });

/**
 * Cadastro e entrada com Google e Microsoft (17/12/2026).
 *
 * O provedor substitui a senha, e nada mais: a entrada passa pelas mesmas
 * travas do login com senha (usuário inativo, acesso transferido, bloqueio
 * por atividade suspeita, endereço do beta, conta em análise) e devolve a
 * mesma sessão. Só entra por aqui o titular da conta; o colaborador continua
 * com o e-mail e a senha que o administrador cadastrou, e o Super Admin, só
 * com a senha.
 */
@Injectable()
export class ProviderAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly tokens: ProviderTokenService,
    private readonly users: UserService,
    private readonly auth: AuthService,
    private readonly sessionAccess: SessionAccessService,
    private readonly betaChannel: BetaChannelService,
    private readonly betaHandoff: BetaHandoffService,
    private readonly accountReview: AccountReviewService,
    private readonly protection: SignupProtectionService,
  ) {}

  /**
   * O clique em "Continuar com…": entra na conta que o comprovante prova ser
   * da pessoa, ou devolve o vale para ela abrir uma.
   */
  async enter(
    provider: ProviderName,
    idToken: unknown,
    meta: RequestMeta,
  ): Promise<ProviderEntry> {
    const identity = await this.tokens.verify(provider, idToken);

    // Primeiro pelo identificador no provedor, que não muda; depois pelo
    // e-mail, que o provedor garantiu ser da pessoa
    const link = await this.prisma.userIdentity.findUnique({
      where: {
        provider_subject: {
          provider: identity.provider,
          subject: identity.subject,
        },
      },
      select: { userId: true },
    });
    const user = (link
      ? await this.users.findActiveById(link.userId)
      : await this.users.findByEmail(
          identity.email,
        )) as unknown as AuthUser | null;

    if (!user) {
      await this.refuseWithoutAccount(identity, link?.userId ?? null);
      return { entered: false, ...this.offerSignup(identity) };
    }

    const isSystemAdmin =
      user.userRole?.some((role) => role.isSystemAdmin === true) ?? false;
    // O Super Admin entra só com a senha. A recusa é a de dados inválidos
    if (isSystemAdmin) throw new UnauthorizedException();

    const employee = user.employee?.[0];
    const company = employee?.company as
      | { id: string; ownerUserId?: string | null }
      | undefined;
    // O titular; na empresa antiga, sem titular gravado, o cargo de
    // administrador
    const isOwner = company?.ownerUserId
      ? company.ownerUserId === user.id
      : employee?.role?.isAdmin === true;
    if (!company || !isOwner) throw onlyOwner();

    if (await this.sessionAccess.automationBlockOf(user.id)) {
      throw blockedError();
    }
    try {
      await this.betaChannel.assertChannel(company.id);
    } catch (error) {
      throw this.betaHandoff.withTicket(error, user.id, false);
    }
    await this.accountReview.checkLogin(
      { email: user.email, companyId: company.id, isSystemAdmin: false },
      meta,
    );

    await this.prisma.userIdentity.upsert({
      where: {
        provider_subject: {
          provider: identity.provider,
          subject: identity.subject,
        },
      },
      create: {
        userId: user.id,
        provider: identity.provider,
        subject: identity.subject,
        email: identity.email,
        lastLoginAt: new Date(),
      },
      update: { lastLoginAt: new Date() },
    });

    return { entered: true, login: await this.auth.login(user) };
  }

  /**
   * O fim da etapa "Dados da sua empresa": cria a conta com o vale e os dados
   * que a pessoa informou. O e-mail é o do vale, e não um que venha na
   * chamada.
   */
  async signup(dto: ProviderSignupDto, meta: RequestMeta) {
    const identity = this.readVoucher(dto.voucher);
    const name = dto.name?.trim() || identity.name;
    return this.users.createFromProvider(
      {
        email: identity.email,
        name,
        company: dto.company,
        mobile: dto.mobile,
        oppref: dto.oppref,
        utm: dto.utm,
        gclid: dto.gclid,
        origin: dto.origin,
        termsAccepted: dto.termsAccepted,
        termsVersion: dto.termsVersion,
        automation: dto.automation,
      },
      {
        provider: identity.provider,
        subject: identity.subject,
        email: identity.email,
      },
      meta,
    );
  }

  /**
   * Sem usuário ativo para o comprovante. Quem transferiu o ambiente é
   * informado do motivo, como no login com a senha certa; o usuário inativo
   * e o e-mail que já é de um cliente não abrem outro cadastro.
   */
  private async refuseWithoutAccount(
    identity: ProviderIdentity,
    linkedUserId: string | null,
  ): Promise<void> {
    const inactive = await this.prisma.user.findFirst({
      where: linkedUserId
        ? { id: linkedUserId }
        : { email: { equals: identity.email, mode: 'insensitive' } },
      select: { id: true },
    });
    if (inactive) {
      const transfer = await this.prisma.ownershipTransfer.findFirst({
        where: { fromUserId: inactive.id, status: 'ACCEPTED' },
        orderBy: { acceptedAt: 'desc' },
        select: { companyName: true, acceptedAt: true },
      });
      if (transfer?.acceptedAt) {
        const date = transfer.acceptedAt.toLocaleDateString('pt-BR', {
          timeZone: 'America/Sao_Paulo',
        });
        throw new UnauthorizedException({
          code: 'ACCESS_TRANSFERRED',
          message: `O ambiente ${transfer.companyName} foi transferido em ${date}, e esta conta não tem mais acesso a ele.`,
        });
      }
      throw new UnauthorizedException();
    }
    const customer = await this.prisma.customer.findFirst({
      where: { email: { equals: identity.email, mode: 'insensitive' } },
      select: { id: true },
    });
    if (customer) throw new ConflictException('E-mail já cadastrado.');
    // As regras do e-mail do teste, antes de oferecer o cadastro
    await this.protection.assertEmailAllowed(identity.email);
    await this.protection.assertNotBlacklisted(identity.email);
  }

  private offerSignup(identity: ProviderIdentity): ProviderSignupOffer {
    const signup = this.jwt.sign(
      {
        provider: identity.provider,
        sub: identity.subject,
        email: identity.email,
        name: identity.name,
      },
      {
        secret: voucherSecret(),
        audience: SIGNUP_VOUCHER_AUDIENCE,
        expiresIn: SIGNUP_VOUCHER_EXPIRES_IN,
      },
    );
    return { signup, name: identity.name, email: identity.email };
  }

  private readVoucher(voucher: unknown): ProviderIdentity {
    if (typeof voucher !== 'string' || !voucher) throw voucherRefused();
    let claims: Record<string, unknown>;
    try {
      claims = this.jwt.verify(voucher, {
        secret: voucherSecret(),
        audience: SIGNUP_VOUCHER_AUDIENCE,
        algorithms: ['HS256'],
      });
    } catch {
      throw voucherRefused();
    }
    const provider = claims.provider;
    if (
      (provider !== 'GOOGLE' && provider !== 'MICROSOFT') ||
      typeof claims.sub !== 'string' ||
      typeof claims.email !== 'string' ||
      !claims.sub ||
      !claims.email
    ) {
      throw new BadRequestException('Cadastro inválido.');
    }
    return {
      provider,
      subject: claims.sub,
      email: claims.email,
      name: typeof claims.name === 'string' ? claims.name : claims.email,
    };
  }
}
