import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/config/prisma/prisma.service';
import { BetaChannelService } from '../auth/beta-channel.service';
import { emailDomain } from './email-domains';
import { phoneDigits } from './automation';
import { SignupProtectionService } from './signup-protection.service';

/** Por quanto tempo a lista de empresas bloqueadas dispensa nova consulta. */
const BLOCKED_TTL_MS = 15_000;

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
 * As contas em análise: o registro do cadastro do teste (com o aceite dos
 * Termos) e o bloqueio à mão pelo Super Admin, com a liberação.
 *
 * A análise automática das contas em teste (09/12/2026: passeio, celular
 * repetido, mesma conexão, domínio de concorrente, navegador automatizado)
 * saiu em 12/12/2026: bloqueava pessoa conhecendo o sistema. A leitura
 * automatizada é da SEG-4 (AccessGuard), para todas as contas, e os dados do
 * cadastro viram indícios para o Super Admin (`access-guard/signup-hints`).
 */
@Injectable()
export class AccountReviewService {
  private readonly logger = new Logger(AccountReviewService.name);
  private blockedCache: { ids: Set<string>; at: number } | null = null;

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

    // A análise automática saiu (12/12/2026): o cadastro só fica registrado,
    // com o aceite dos Termos
    return { underReview: false, reasons: [] };
  }

  // ── login ───────────────────────────────────────────────────────────────

  /**
   * No login, depois da senha certa: recusa a empresa que o Super Admin
   * bloqueou à mão. A análise automática saiu (12/12/2026).
   */
  async checkLogin(
    user: { email: string; companyId?: string | null; isSystemAdmin: boolean },
    _meta: RequestMeta,
  ) {
    if (user.isSystemAdmin || !user.companyId) return;
    await this.assertNotUnderReview(user.companyId);
  }

  // ── navegação ───────────────────────────────────────────────────────────

  /**
   * Cada tela aberta: só recusa a empresa que o Super Admin bloqueou à mão.
   * A análise das telas (o "passeio") saiu em 12/12/2026: bloqueava pessoa
   * conhecendo o sistema. A leitura automatizada é da SEG-4 (AccessGuard).
   */
  async recordPageView(
    user: {
      userId: string;
      email?: string | null;
      companyId?: string | null;
      isSystemAdmin?: boolean;
    },
    _path: string,
    _meta: RequestMeta,
  ): Promise<{ tracked: boolean }> {
    if (user.isSystemAdmin || !user.companyId) return { tracked: false };
    await this.assertNotUnderReview(user.companyId);
    return { tracked: false };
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
