import { BadRequestException, Injectable, Logger } from '@nestjs/common';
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
 *   bloqueia na hora a **empresa inteira** (as sessões caem na requisição
 *   seguinte) e avisa por e-mail os administradores da empresa e os Super
 *   Admins. Quem não tem empresa é bloqueado sozinho.
 * - Primeira vez: a pessoa se justifica pelo suporte no WhatsApp, e o Super
 *   Admin pode liberar. Segunda vez da mesma empresa: o bloqueio é marcado
 *   definitivo; a instrução é não liberar, mas o Super Admin ainda pode, com
 *   o motivo por escrito (decisão do Maicol e do Bruno, 12/12/2026).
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
    { block: { definitive: boolean } | null; at: number }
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

  /** O bloqueio em vigor do usuário ou da empresa dele, se houver. */
  async blockOf({
    userId,
    companyId,
  }: Who): Promise<{ definitive: boolean } | null> {
    const key = `${userId}|${companyId ?? ''}`;
    const cached = this.blockedAt.get(key);
    if (cached && Date.now() - cached.at < BLOCK_CACHE_MS) return cached.block;

    const rows = await this.prisma.accessBlock.findMany({
      where: {
        releasedAt: null,
        OR: [{ userId }, ...(companyId ? [{ companyId, userId: null }] : [])],
      },
      select: { definitive: true },
    });
    const block = rows.length
      ? { definitive: rows.some((row) => row.definitive) }
      : null;
    if (this.blockedAt.size >= MAX_KEYS) this.blockedAt.clear();
    this.blockedAt.set(key, { block, at: Date.now() });
    return block;
  }

  async isBlocked(who: Who): Promise<boolean> {
    return !!(await this.blockOf(who));
  }

  /** Bloqueio do usuário em qualquer empresa: confere no login. */
  isUserBlocked(userId: string): Promise<boolean> {
    return this.sessionAccess.isBlockedForAutomation(userId);
  }

  /**
   * Um sinal visto. Devolve o bloqueio quando bloqueou: quem chamou recusa a
   * requisição.
   */
  async report(
    who: Who,
    signal: Signal,
    detail: string,
    path: string,
  ): Promise<{ definitive: boolean } | null> {
    const config = await this.getConfig();
    const mode = config.modes[signal];
    if (mode === 'off') return null;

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
      return null;
    }

    return { definitive: await this.block(who, signal, detail) };
  }

  /** Devolve se o bloqueio é o definitivo (a segunda vez da empresa). */
  private async block(
    who: Who,
    signal: Signal,
    detail: string,
  ): Promise<boolean> {
    // Sem empresa (raro): bloqueia só o usuário, como antes
    if (!who.companyId) {
      if (await this.isUserBlocked(who.userId)) return false;
      await this.prisma.accessBlock.create({
        data: {
          userId: who.userId,
          companyId: null,
          signal,
          detail: detail.slice(0, 500),
        },
      });
      this.afterBlock(who, signal, detail, false);
      return false;
    }

    // A empresa já está bloqueada: nada a fazer
    const current = await this.prisma.accessBlock.findFirst({
      where: { companyId: who.companyId, userId: null, releasedAt: null },
      select: { definitive: true },
    });
    if (current) return current.definitive;

    // Já foi bloqueada e liberada antes: agora é definitivo
    const before = await this.prisma.accessBlock.count({
      where: { companyId: who.companyId, releasedAt: { not: null } },
    });
    const definitive = before > 0;
    await this.prisma.accessBlock.create({
      data: {
        companyId: who.companyId,
        userId: null,
        triggeredByUserId: who.userId,
        signal,
        detail: detail.slice(0, 500),
        definitive,
      },
    });
    this.afterBlock(who, signal, detail, definitive);
    return definitive;
  }

  private afterBlock(
    who: Who,
    signal: Signal,
    detail: string,
    definitive: boolean,
  ) {
    this.blockedAt.clear();
    this.sessionAccess.forgetUser(who.userId);
    this.logger.warn(
      `Bloqueado por ${signal}: usuário ${who.userId}, empresa ${who.companyId ?? '-'}${definitive ? ' (definitivo)' : ''}: ${detail}`,
    );
    this.notify(who, signal, detail, definitive).catch((error) =>
      this.logger.error(`Aviso do bloqueio não enviado: ${error}`),
    );
  }

  async release(id: string, releasedById: string, note: string | null) {
    const block = await this.prisma.accessBlock.findUnique({ where: { id } });
    if (!block || block.releasedAt) return block;
    // A segunda vez: a instrução é não liberar; quem libera assim mesmo
    // deixa o motivo escrito
    if (block.definitive && !note?.trim()) {
      throw new BadRequestException({
        code: 'NOTE_REQUIRED',
        message:
          'Este é o segundo bloqueio da empresa por atividade suspeita. A instrução é não liberar; para liberar assim mesmo, escreva o motivo.',
      });
    }
    const released = await this.prisma.accessBlock.update({
      where: { id },
      data: { releasedAt: new Date(), releasedById, releaseNote: note },
    });
    this.blockedAt.clear();
    if (block.userId) this.trails.delete(block.userId);
    if (block.triggeredByUserId) this.trails.delete(block.triggeredByUserId);
    return released;
  }

  /* --------------------------------------------------------------- aviso */

  private async notify(
    who: Who,
    signal: Signal,
    detail: string,
    definitive: boolean,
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
    const text = who.companyId
      ? `Atividade suspeita na conta ${companyName}: o acesso da empresa foi bloqueado em ${when}, pelo uso do usuário ${userName}. ` +
        `${SIGNAL_LABEL[signal]}: ${detail}.` +
        (definitive
          ? ' É o segundo bloqueio desta empresa: ele é definitivo.'
          : ' Para pedir a liberação, fale com o suporte do Atrupe pelo WhatsApp e explique o que aconteceu; o Super Admin analisa.')
      : `Atividade suspeita: o usuário ${userName} foi bloqueado em ${when}. ` +
        `${SIGNAL_LABEL[signal]}: ${detail}. Só o Super Admin do Atrupe desbloqueia.`;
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
