import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/config/prisma/prisma.service';
import { BetaChannelService } from '../auth/beta-channel.service';
import { domainIn, emailDomain } from './email-domains';
import { looksAutomated, normalizeScreenPath, phoneDigits } from './automation';
import { SignupProtectionService } from './signup-protection.service';
import { SignupProtectionSettings } from './signup-protection.settings';

/** Por quanto tempo a lista de empresas bloqueadas dispensa nova consulta. */
const BLOCKED_TTL_MS = 15_000;
/** Por quanto tempo vale a conferência "esta empresa está em teste". */
const TRIAL_TTL_MS = 5 * 60_000;
/** Teto do cache por empresa: passando dele, recomeça vazio. */
const MAX_ENTRIES = 10_000;
/**
 * Só empresas criadas há até tantos dias são analisadas: o teste dura 7, e o
 * Super Admin pode estender. Conta antiga (migrada do legado, por exemplo)
 * nunca entra na análise, mesmo sem assinatura paga.
 */
const MAX_ACCOUNT_AGE_DAYS = 30;

/** Chamadas que não contam como "salvar algo" no passeio. */
const NOT_A_WRITE = [
  '/signup-protection',
  '/activity-monitor',
  '/auth',
  '/notifications',
  '/release-notes',
  '/ai',
  '/atendimento',
  '/academy',
];

export type ReviewReasonCode =
  | 'AUTOMATION'
  | 'DUPLICATE_PHONE'
  | 'SHARED_IP'
  | 'BLOCKED_DOMAIN'
  | 'TOUR'
  | 'MANUAL';

export type ReviewStage = 'SIGNUP' | 'LOGIN' | 'NAVIGATION' | 'MANUAL';

export interface ReviewReason {
  code: ReviewReasonCode;
  stage: ReviewStage;
  detail: string;
  at: string;
}

export interface RequestMeta {
  ip?: string | null;
  /** O user agent do navegador, repassado pelo front (`x-user-agent`). */
  userAgent?: string | null;
  /** `navigator.webdriver` informado pelo navegador. */
  automation?: boolean | null;
}

export interface SignupRecordInput extends RequestMeta {
  userId: string;
  companyId: string;
  email: string;
  phone?: string | null;
  termsVersion: number;
  termsSha256: string;
}

export interface Actor {
  userId: string;
  name: string;
}

export const ACCOUNT_UNDER_REVIEW = 'ACCOUNT_UNDER_REVIEW';

export function underReviewError() {
  return new ForbiddenException({
    code: ACCOUNT_UNDER_REVIEW,
    message:
      'O acesso desta conta de teste está suspenso enquanto a Atrupe analisa o uso. Fale com o suporte para liberar.',
  });
}

/**
 * A análise das contas de teste (09/12/2026): na primeira suspeita de que a
 * conta existe só para copiar o sistema, ela é bloqueada, e a tela de
 * bloqueio leva ao suporte. Só contas em teste entram: quem contratou já é
 * uma empresa identificada, com contrato.
 *
 * Os sinais:
 * - navegador automatizado, no cadastro, no login ou nas telas;
 * - celular que já está em outra conta;
 * - IP do cadastro que já abriu outro teste há pouco;
 * - domínio do e-mail na lista de concorrentes;
 * - o passeio: muitas telas diferentes em pouco tempo e quase nada salvo.
 *
 * Liberada pelo suporte, a conta não é mais analisada.
 */
@Injectable()
export class AccountReviewService {
  private readonly logger = new Logger(AccountReviewService.name);
  private blockedCache: { ids: Set<string>; at: number } | null = null;
  private readonly trialCache = new Map<
    string,
    { analyzed: boolean; at: number }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly protection: SignupProtectionService,
    private readonly betaChannel: BetaChannelService,
  ) {}

  // ── bloqueio ────────────────────────────────────────────────────────────

  private async blockedIds(): Promise<Set<string>> {
    if (
      this.blockedCache &&
      Date.now() - this.blockedCache.at < BLOCKED_TTL_MS
    ) {
      return this.blockedCache.ids;
    }
    const rows = await this.prisma.accountReview.findMany({
      where: { status: 'BLOCKED' },
      select: { companyId: true },
    });
    const ids = new Set(rows.map((row) => row.companyId));
    this.blockedCache = { ids, at: Date.now() };
    return ids;
  }

  async isBlocked(companyId: string | null | undefined): Promise<boolean> {
    if (!companyId) return false;
    return (await this.blockedIds()).has(companyId);
  }

  /**
   * Recusa a requisição de quem é de uma empresa bloqueada. Sem empresa
   * (administrador do sistema) não há o que conferir.
   */
  async assertNotUnderReview(companyId: string | null | undefined) {
    if (await this.isBlocked(companyId)) throw underReviewError();
  }

  /**
   * A empresa está em análise: está em teste (nunca contratou), foi criada há
   * pouco e o suporte não a liberou.
   */
  private async isAnalyzed(companyId: string): Promise<boolean> {
    const cached = this.trialCache.get(companyId);
    if (cached && Date.now() - cached.at < TRIAL_TTL_MS) return cached.analyzed;

    const since = new Date(Date.now() - MAX_ACCOUNT_AGE_DAYS * 86_400_000);
    const [company, paid, trial, review] = await Promise.all([
      this.prisma.company.findUnique({
        where: { id: companyId },
        select: { createdAt: true },
      }),
      this.prisma.subscription.findFirst({
        where: { companyId, plan: { planType: { not: 'TRIAL' } } },
        select: { id: true },
      }),
      this.prisma.subscription.findFirst({
        where: { companyId, plan: { planType: 'TRIAL' } },
        select: { id: true },
      }),
      this.prisma.accountReview.findUnique({
        where: { companyId },
        select: { status: true },
      }),
    ]);
    const analyzed =
      !!company &&
      company.createdAt >= since &&
      !paid &&
      !!trial &&
      review?.status !== 'RELEASED';

    if (this.trialCache.size >= MAX_ENTRIES) this.trialCache.clear();
    this.trialCache.set(companyId, { analyzed, at: Date.now() });
    return analyzed;
  }

  /**
   * Bloqueia a empresa com os motivos. Não bloqueia de novo a que o suporte
   * liberou: a decisão dele vale sobre a análise automática.
   */
  private async block(companyId: string, reasons: ReviewReason[]) {
    const existing = await this.prisma.accountReview.findUnique({
      where: { companyId },
    });
    if (existing?.status === 'RELEASED') return false;

    const previous = Array.isArray(existing?.reasons)
      ? (existing!.reasons as unknown as ReviewReason[])
      : [];
    const all = [...previous, ...reasons] as unknown as Prisma.InputJsonValue;
    await this.prisma.accountReview.upsert({
      where: { companyId },
      update: { status: 'BLOCKED', reasons: all, blockedAt: new Date() },
      create: {
        companyId,
        status: 'BLOCKED',
        reasons: all,
        blockedAt: new Date(),
      },
    });
    this.markBlocked(companyId);
    await this.leaveBeta(companyId, null);
    this.logger.warn(
      `Conta de teste ${companyId} bloqueada para análise: ${reasons
        .map((r) => `${r.code} (${r.detail})`)
        .join('; ')}`,
    );
    return true;
  }

  private markBlocked(companyId: string) {
    if (this.blockedCache) this.blockedCache.ids.add(companyId);
  }

  /**
   * A empresa bloqueada sai do beta (09/12/2026). A API do beta roda o código
   * do dev, que ainda não tem esta análise: fora da lista, ela recusa a
   * empresa com WRONG_CHANNEL_STABLE, e a API de sempre aplica o bloqueio. A
   * liberação não a devolve: a caixa da novidade, no endereço de sempre, a
   * devolve no aceite. Uma falha aqui não desfaz o bloqueio, já gravado.
   */
  private async leaveBeta(companyId: string, byUserId: string | null) {
    try {
      const { enabled } = await this.betaChannel.status(companyId);
      if (enabled)
        await this.betaChannel.setCompany(companyId, false, byUserId);
    } catch (error) {
      this.logger.error(
        `RECONCILIAR: a conta ${companyId} foi bloqueada, mas segue no beta, onde o bloqueio não vale. Tire-a pelo Super Admin: ${(error as Error)?.message}`,
      );
    }
  }

  private markReleased(companyId: string) {
    this.blockedCache?.ids.delete(companyId);
    this.trialCache.delete(companyId);
  }

  private reason(
    code: ReviewReasonCode,
    stage: ReviewStage,
    detail: string,
  ): ReviewReason {
    return { code, stage, detail, at: new Date().toISOString() };
  }

  // ── cadastro ────────────────────────────────────────────────────────────

  /**
   * Registra o cadastro do teste (com o aceite dos Termos) e confere os
   * sinais do cadastro. Devolve se a conta nasceu bloqueada.
   */
  async recordSignup(
    input: SignupRecordInput,
  ): Promise<{ underReview: boolean; reasons: ReviewReason[] }> {
    const email = input.email.trim().toLowerCase();
    const domain = emailDomain(email);
    const digits = phoneDigits(input.phone);
    const ip = input.ip?.trim() || null;

    await this.prisma.trialSignup.create({
      data: {
        userId: input.userId,
        companyId: input.companyId,
        email,
        emailDomain: domain,
        phoneDigits: digits,
        ipAddress: ip,
        userAgent: input.userAgent?.slice(0, 500) || null,
        automation: input.automation === true,
        termsVersion: input.termsVersion,
        termsSha256: input.termsSha256,
      },
    });

    const settings = await this.protection.settings();
    if (!settings.blockOnSuspicion || this.protection.isExempt(email, settings))
      return { underReview: false, reasons: [] };

    const reasons = await this.signupSignals(
      { ...input, email, ip },
      domain,
      digits,
      settings,
    );
    if (!reasons.length) return { underReview: false, reasons };

    const blocked = await this.block(input.companyId, reasons);
    return { underReview: blocked, reasons };
  }

  private async signupSignals(
    input: SignupRecordInput,
    domain: string,
    digits: string | null,
    settings: SignupProtectionSettings,
  ): Promise<ReviewReason[]> {
    const reasons: ReviewReason[] = [];
    const { rules } = settings;

    if (rules.automation && looksAutomated(input.userAgent, input.automation)) {
      reasons.push(
        this.reason(
          'AUTOMATION',
          'SIGNUP',
          input.automation
            ? 'O navegador do cadastro se declarou automatizado.'
            : `Navegador do cadastro: ${input.userAgent?.slice(0, 160)}`,
        ),
      );
    }

    if (
      rules.blockedDomain &&
      domain &&
      !this.protection.isAllowedEmail(input.email, settings) &&
      domainIn(domain, settings.blockedEmailDomains)
    ) {
      reasons.push(
        this.reason(
          'BLOCKED_DOMAIN',
          'SIGNUP',
          `O domínio ${domain} está na lista de bloqueio.`,
        ),
      );
    }

    if (rules.duplicatePhone && digits) {
      const others = await this.prisma.$queryRaw<
        { email: string }[]
      >(Prisma.sql`
        SELECT "email" FROM "users"
        WHERE "id" <> ${input.userId}
          AND regexp_replace(coalesce("phone", ''), '[^0-9]', '', 'g') IN (${digits}, ${`55${digits}`})
        LIMIT 3`);
      if (others.length) {
        reasons.push(
          this.reason(
            'DUPLICATE_PHONE',
            'SIGNUP',
            `O celular já está na conta de ${others.map((o) => o.email).join(', ')}.`,
          ),
        );
      }
    }

    if (rules.sharedIp && input.ip) {
      const since = new Date(Date.now() - settings.sharedIpDays * 86_400_000);
      const others = await this.prisma.trialSignup.findMany({
        where: {
          ipAddress: input.ip,
          companyId: { not: input.companyId },
          createdAt: { gte: since },
        },
        select: { email: true, emailDomain: true },
        take: 10,
      });
      const relevant = others.filter(
        (o) => !domainIn(o.emailDomain, settings.exemptEmailDomains),
      );
      if (relevant.length) {
        reasons.push(
          this.reason(
            'SHARED_IP',
            'SIGNUP',
            `O IP ${input.ip} abriu outro teste nos últimos ${settings.sharedIpDays} dias (${relevant
              .slice(0, 3)
              .map((o) => o.email)
              .join(', ')}).`,
          ),
        );
      }
    }

    return reasons;
  }

  // ── login ───────────────────────────────────────────────────────────────

  /**
   * No login, depois da senha certa: recusa a empresa bloqueada e bloqueia a
   * conta de teste que entra por navegador automatizado.
   */
  async checkLogin(
    user: { email: string; companyId?: string | null; isSystemAdmin: boolean },
    meta: RequestMeta,
  ) {
    const companyId = user.companyId;
    if (user.isSystemAdmin || !companyId) return;
    await this.assertNotUnderReview(companyId);

    const settings = await this.protection.settings();
    if (!settings.blockOnSuspicion || !settings.rules.automation) return;
    if (!looksAutomated(meta.userAgent, meta.automation)) return;
    if (this.protection.isExempt(user.email, settings)) return;
    if (!(await this.isAnalyzed(companyId))) return;

    const blocked = await this.block(companyId, [
      this.reason(
        'AUTOMATION',
        'LOGIN',
        meta.automation
          ? 'O navegador do login se declarou automatizado.'
          : `Navegador do login: ${meta.userAgent?.slice(0, 160)}`,
      ),
    ]);
    if (blocked) throw underReviewError();
  }

  // ── navegação ───────────────────────────────────────────────────────────

  /**
   * Cada tela aberta por uma conta em teste. Confere o navegador e o
   * passeio; na suspeita, bloqueia e recusa, e o front leva à tela de
   * bloqueio.
   */
  async recordPageView(
    user: {
      userId: string;
      email?: string | null;
      companyId?: string | null;
      isSystemAdmin?: boolean;
    },
    path: string,
    meta: RequestMeta,
  ): Promise<{ tracked: boolean }> {
    const companyId = user.companyId;
    if (user.isSystemAdmin || !companyId) return { tracked: false };
    await this.assertNotUnderReview(companyId);
    if (!(await this.isAnalyzed(companyId))) return { tracked: false };

    const settings = await this.protection.settings();
    if (user.email && this.protection.isExempt(user.email, settings)) {
      return { tracked: false };
    }

    const screen = normalizeScreenPath(path);
    await this.prisma.trialPageView.create({
      data: { companyId, userId: user.userId, path: screen },
    });
    if (!settings.blockOnSuspicion) return { tracked: true };

    const reasons: ReviewReason[] = [];
    if (
      settings.rules.automation &&
      looksAutomated(meta.userAgent, meta.automation)
    ) {
      reasons.push(
        this.reason(
          'AUTOMATION',
          'NAVIGATION',
          meta.automation
            ? `O navegador se declarou automatizado na tela ${screen}.`
            : `Navegador na tela ${screen}: ${meta.userAgent?.slice(0, 160)}`,
        ),
      );
    }

    if (settings.rules.tour) {
      const tour = await this.tourSignal(companyId, settings);
      if (tour) reasons.push(tour);
    }

    if (!reasons.length) return { tracked: true };
    const blocked = await this.block(companyId, reasons);
    if (blocked) throw underReviewError();
    return { tracked: true };
  }

  private async tourSignal(
    companyId: string,
    settings: SignupProtectionSettings,
  ): Promise<ReviewReason | null> {
    const { windowMinutes, minScreens, maxWrites } = settings.tour;
    const since = new Date(Date.now() - windowMinutes * 60_000);

    const screens = await this.prisma.trialPageView.findMany({
      where: { companyId, createdAt: { gte: since } },
      distinct: ['path'],
      select: { path: true },
      take: minScreens,
    });
    if (screens.length < minScreens) return null;

    const writes = await this.prisma.userActivityEvent.count({
      where: {
        companyId,
        createdAt: { gte: since },
        method: { in: ['POST', 'PUT', 'PATCH', 'DELETE'] },
        NOT: NOT_A_WRITE.map((prefix) => ({
          endpoint: { startsWith: prefix },
        })),
      },
    });
    if (writes > maxWrites) return null;

    return this.reason(
      'TOUR',
      'NAVIGATION',
      `${screens.length} telas diferentes em ${windowMinutes} min, com ${writes} ${
        writes === 1 ? 'registro salvo' : 'registros salvos'
      }.`,
    );
  }

  // ── Super Admin ─────────────────────────────────────────────────────────

  /** Libera a conta: o bloqueio sai e a análise automática não volta. */
  async release(companyId: string, actor: Actor, note?: string | null) {
    const existing = await this.prisma.accountReview.findUnique({
      where: { companyId },
    });
    if (!existing)
      throw new NotFoundException('Esta conta não está em análise.');
    const review = await this.prisma.accountReview.update({
      where: { companyId },
      data: {
        status: 'RELEASED',
        releasedAt: new Date(),
        decidedByUserId: actor.userId,
        decidedByName: actor.name,
        note: note?.trim() || existing.note,
      },
    });
    this.markReleased(companyId);
    this.logger.log(`Conta ${companyId} liberada por ${actor.name}.`);
    return review;
  }

  /** Bloqueia à mão, pelo Super Admin, mesmo uma conta já liberada. */
  async blockManually(companyId: string, actor: Actor, note?: string | null) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { id: true },
    });
    if (!company) throw new NotFoundException('Empresa não encontrada.');

    const existing = await this.prisma.accountReview.findUnique({
      where: { companyId },
    });
    const previous = Array.isArray(existing?.reasons)
      ? (existing!.reasons as unknown as ReviewReason[])
      : [];
    const reasons = [
      ...previous,
      this.reason(
        'MANUAL',
        'MANUAL',
        note?.trim() || `Bloqueada por ${actor.name}.`,
      ),
    ] as unknown as Prisma.InputJsonValue;
    const review = await this.prisma.accountReview.upsert({
      where: { companyId },
      update: {
        status: 'BLOCKED',
        reasons,
        blockedAt: new Date(),
        decidedByUserId: actor.userId,
        decidedByName: actor.name,
        note: note?.trim() || existing?.note || null,
      },
      create: {
        companyId,
        status: 'BLOCKED',
        reasons,
        blockedAt: new Date(),
        decidedByUserId: actor.userId,
        decidedByName: actor.name,
        note: note?.trim() || null,
      },
    });
    this.markBlocked(companyId);
    this.trialCache.delete(companyId);
    await this.leaveBeta(companyId, actor.userId);
    return review;
  }

  /** As contas em análise, com o cadastro e as telas abertas, para o Super Admin. */
  async list(status?: 'BLOCKED' | 'RELEASED') {
    const reviews = await this.prisma.accountReview.findMany({
      where: status ? { status } : undefined,
      orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }],
      take: 200,
    });
    const ids = reviews.map((r) => r.companyId);
    if (!ids.length) return [];

    const [companies, signups, views] = await Promise.all([
      this.prisma.company.findMany({
        where: { id: { in: ids } },
        select: { id: true, name: true, createdAt: true },
      }),
      this.prisma.trialSignup.findMany({
        where: { companyId: { in: ids } },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.trialPageView.groupBy({
        by: ['companyId'],
        where: { companyId: { in: ids } },
        _count: { _all: true },
      }),
    ]);
    const companyOf = new Map(companies.map((c) => [c.id, c]));
    const signupOf = new Map<string, (typeof signups)[number]>();
    for (const s of signups)
      if (!signupOf.has(s.companyId)) signupOf.set(s.companyId, s);
    const viewsOf = new Map(views.map((v) => [v.companyId, v._count._all]));

    return reviews.map((review) => {
      const company = companyOf.get(review.companyId);
      const signup = signupOf.get(review.companyId);
      return {
        companyId: review.companyId,
        companyName: company?.name ?? '(empresa apagada)',
        companyCreatedAt: company?.createdAt ?? null,
        status: review.status,
        reasons: (Array.isArray(review.reasons)
          ? review.reasons
          : []) as unknown as ReviewReason[],
        blockedAt: review.blockedAt,
        releasedAt: review.releasedAt,
        decidedByName: review.decidedByName,
        note: review.note,
        signup: signup
          ? {
              email: signup.email,
              phoneDigits: signup.phoneDigits,
              ipAddress: signup.ipAddress,
              userAgent: signup.userAgent,
              termsVersion: signup.termsVersion,
              acceptedAt: signup.createdAt,
            }
          : null,
        screensOpened: viewsOf.get(review.companyId) ?? 0,
      };
    });
  }

  /** As telas que a conta abriu, da mais recente para a mais antiga. */
  async screens(companyId: string) {
    const rows = await this.prisma.trialPageView.findMany({
      where: { companyId },
      orderBy: { createdAt: 'desc' },
      take: 300,
      select: { path: true, createdAt: true },
    });
    return rows;
  }
}
