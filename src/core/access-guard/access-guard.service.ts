import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'src/config/prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { SessionAccessService } from '../auth/session-access.service';
import {
  GuardConfig,
  SIGNAL_LABEL,
  Signal,
  Trail,
  configOf,
  emptyTrail,
} from './access-signals';

export const GUARD_CONFIG_KEY = 'access_guard_config';

export { blockedError } from './blocked-error';

/** O mesmo sinal da mesma pessoa é gravado no máximo uma vez nesta janela. */
const RECORD_WINDOW_MS = 10 * 60 * 1000;
/** Quanto tempo uma conferência de bloqueio vale sem consultar o banco. */
const BLOCK_CACHE_MS = 10_000;
const CONFIG_CACHE_MS = 60_000;
const MAX_KEYS = 20_000;

export type Who = { userId: string; companyId: string | null };

/**
 * Bloqueio por acesso automatizado (seguranca.md, SEG-4, 26/10/2026).
 *
 * - `report` recebe um sinal: grava, e, se o sinal estiver em "bloquear",
 *   bloqueia o usuário na hora (a sessão cai na requisição seguinte) e avisa
 *   por e-mail os administradores da empresa e os Super Admins. Se outro
 *   usuário da mesma empresa já estiver bloqueado, bloqueia a empresa.
 * - `isBlocked` diz se o usuário ou a empresa estão bloqueados.
 * - `release` é do Super Admin.
 *
 * O histórico de cada pessoa (`trails`) fica na memória desta instância da
 * API: um robô que se espalha por várias instâncias soma menos sinais, mas
 * qualquer sinal que bloqueie vale para todas, porque o bloqueio é gravado.
 */
@Injectable()
export class AccessGuardService {
  private readonly logger = new Logger('AccessGuard');
  private readonly trails = new Map<string, Trail>();
  private readonly recordedAt = new Map<string, number>();
  private readonly blockedAt = new Map<
    string,
    { blocked: boolean; at: number }
  >();
  private config: { value: GuardConfig; at: number } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly sessionAccess: SessionAccessService,
  ) {}

  /* ------------------------------------------------------- configuração */

  async getConfig(): Promise<GuardConfig> {
    if (this.config && Date.now() - this.config.at < CONFIG_CACHE_MS) {
      return this.config.value;
    }
    const setting = await this.prisma.systemSetting.findUnique({
      where: { key: GUARD_CONFIG_KEY },
    });
    const value = configOf(setting?.value);
    this.config = { value, at: Date.now() };
    return value;
  }

  async saveConfig(raw: unknown): Promise<GuardConfig> {
    const value = configOf(raw);
    const json = value as unknown as object;
    await this.prisma.systemSetting.upsert({
      where: { key: GUARD_CONFIG_KEY },
      update: { value: json },
      create: { key: GUARD_CONFIG_KEY, value: json },
    });
    this.config = { value, at: Date.now() };
    return value;
  }

  /* ----------------------------------------------------------- histórico */

  trailOf(userId: string): Trail {
    return this.trails.get(userId) ?? emptyTrail();
  }

  keepTrail(userId: string, trail: Trail) {
    if (this.trails.size >= MAX_KEYS && !this.trails.has(userId)) {
      this.trails.clear();
    }
    this.trails.set(userId, trail);
  }

  /* ------------------------------------------------------------ bloqueio */

  async isBlocked({ userId, companyId }: Who): Promise<boolean> {
    const key = `${userId}|${companyId ?? ''}`;
    const cached = this.blockedAt.get(key);
    if (cached && Date.now() - cached.at < BLOCK_CACHE_MS)
      return cached.blocked;

    const block = await this.prisma.accessBlock.findFirst({
      where: {
        releasedAt: null,
        OR: [{ userId }, ...(companyId ? [{ companyId, userId: null }] : [])],
      },
      select: { id: true },
    });
    if (this.blockedAt.size >= MAX_KEYS) this.blockedAt.clear();
    this.blockedAt.set(key, { blocked: !!block, at: Date.now() });
    return !!block;
  }

  /** Bloqueio do usuário em qualquer empresa: confere no login. */
  isUserBlocked(userId: string): Promise<boolean> {
    return this.sessionAccess.isBlockedForAutomation(userId);
  }

  /**
   * Um sinal visto. Devolve true quando bloqueou: quem chamou recusa a
   * requisição.
   */
  async report(
    who: Who,
    signal: Signal,
    detail: string,
    path: string,
  ): Promise<boolean> {
    const config = await this.getConfig();
    const mode = config.modes[signal];
    if (mode === 'off') return false;

    const recordKey = `${who.userId}|${signal}|${mode}`;
    const last = this.recordedAt.get(recordKey);
    const fresh = last === undefined || Date.now() - last >= RECORD_WINDOW_MS;
    if (fresh) {
      if (this.recordedAt.size >= MAX_KEYS) this.recordedAt.clear();
      this.recordedAt.set(recordKey, Date.now());
      await this.prisma.accessSignal
        .create({
          data: {
            userId: who.userId,
            companyId: who.companyId,
            signal,
            mode,
            detail: detail.slice(0, 500),
            path: path.slice(0, 300),
          },
        })
        .catch((error) =>
          this.logger.error(`Sinal ${signal} não gravado: ${error}`),
        );
    }

    if (mode !== 'block') {
      if (fresh) {
        this.logger.warn(
          `[observar] ${signal} usuário ${who.userId} empresa ${who.companyId ?? '-'}: ${detail}`,
        );
      }
      return false;
    }

    await this.block(who, signal, detail);
    return true;
  }

  private async block(who: Who, signal: Signal, detail: string) {
    if (await this.isUserBlocked(who.userId)) return;

    await this.prisma.accessBlock.create({
      data: {
        userId: who.userId,
        companyId: who.companyId,
        signal,
        detail: detail.slice(0, 500),
      },
    });

    // Outro usuário da mesma empresa já bloqueado: a empresa inteira
    let wholeCompany = false;
    if (who.companyId) {
      const others = await this.prisma.accessBlock.count({
        where: {
          companyId: who.companyId,
          releasedAt: null,
          userId: { not: who.userId },
        },
      });
      const companyBlocked = await this.prisma.accessBlock.count({
        where: { companyId: who.companyId, userId: null, releasedAt: null },
      });
      if (others > 0 && companyBlocked === 0) {
        await this.prisma.accessBlock.create({
          data: {
            companyId: who.companyId,
            userId: null,
            signal,
            detail: `Segundo usuário da empresa bloqueado: ${detail}`.slice(
              0,
              500,
            ),
          },
        });
        wholeCompany = true;
      }
    }

    this.blockedAt.clear();
    this.sessionAccess.forgetUser(who.userId);
    this.logger.warn(
      `Bloqueado por ${signal}: usuário ${who.userId}, empresa ${who.companyId ?? '-'}${wholeCompany ? ' (empresa inteira)' : ''}: ${detail}`,
    );
    this.notify(who, signal, detail, wholeCompany).catch((error) =>
      this.logger.error(`Aviso do bloqueio não enviado: ${error}`),
    );
  }

  async release(id: string, releasedById: string, note: string | null) {
    const block = await this.prisma.accessBlock.findUnique({ where: { id } });
    if (!block || block.releasedAt) return block;
    const released = await this.prisma.accessBlock.update({
      where: { id },
      data: { releasedAt: new Date(), releasedById, releaseNote: note },
    });
    this.blockedAt.clear();
    if (block.userId) this.trails.delete(block.userId);
    return released;
  }

  /* --------------------------------------------------------------- aviso */

  private async notify(
    who: Who,
    signal: Signal,
    detail: string,
    wholeCompany: boolean,
  ) {
    const [user, company] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: who.userId },
        select: { name: true, email: true },
      }),
      who.companyId
        ? this.prisma.company.findUnique({
            where: { id: who.companyId },
            select: { name: true },
          })
        : null,
    ]);
    const admins = who.companyId
      ? await this.prisma.employee.findMany({
          where: {
            companyId: who.companyId,
            isActive: true,
            role: { isAdmin: true },
            user: { isActive: true },
          },
          select: { user: { select: { name: true, email: true } } },
        })
      : [];
    const superAdmins = await this.prisma.user.findMany({
      where: { isActive: true, userRole: { some: { isSystemAdmin: true } } },
      select: { name: true, email: true },
    });

    const when = new Date().toLocaleString('pt-BR', {
      timeZone: 'America/Sao_Paulo',
    });
    const companyName = company?.name ?? 'sem empresa';
    const userName = user?.name ?? 'usuário';
    const text =
      `Atividade suspeita na conta ${companyName}: o usuário ${userName} foi bloqueado em ${when}. ` +
      `${SIGNAL_LABEL[signal]}: ${detail}.` +
      (wholeCompany
        ? ' Como outro usuário da mesma empresa já estava bloqueado, a empresa inteira foi bloqueada.'
        : '') +
      ' Só o Super Admin do Atrupe desbloqueia.';
    const prefix = process.env.APP_ENV === 'production' ? '' : '[Homolog] ';
    const front = (process.env.FRONTEND_URL || 'https://app.atrupe.com.br')
      .trim()
      .replace(/\/+$/, '');

    const people = new Map<string, string>();
    for (const admin of admins) {
      if (admin.user?.email) people.set(admin.user.email, admin.user.name);
    }
    for (const person of superAdmins) people.set(person.email, person.name);

    await Promise.allSettled(
      Array.from(people, ([email, name]) =>
        this.mail.sendEmail(
          email,
          `${prefix}Acesso bloqueado por atividade suspeita`,
          'access-blocked',
          {
            name,
            title: 'Acesso bloqueado por atividade suspeita',
            text,
            panelUrl: `${front}/login`,
          },
          [],
        ),
      ),
    );
  }
}
