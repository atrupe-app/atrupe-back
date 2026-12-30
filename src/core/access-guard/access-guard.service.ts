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
  numbersOutOfRange,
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
 * - A pessoa se justifica pelo suporte no WhatsApp, e o Super Admin pode
 *   liberar, quantas vezes forem: não existe bloqueio definitivo (decisão do
 *   Maicol, 14/12/2026). Cada bloqueio e cada liberação ficam registrados.
 * - Lista negra (14/12/2026): a empresa que o Super Admin decide que não
 *   volta. Enquanto estiver na lista, a empresa não acessa, mesmo sem
 *   bloqueio em vigor, e um cadastro novo com o mesmo e-mail ou o mesmo
 *   celular é recusado (`SignupProtectionService.assertNotBlacklisted`).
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
    const wrong = numbersOutOfRange(raw);
    if (wrong.length) {
      throw new BadRequestException(
        `Não salvou: ${wrong.length === 1 ? 'este número está fora do limite' : 'estes números estão fora do limite'}. ${wrong.join('; ')}.`,
      );
    }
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

  /** Se o usuário ou a empresa dele estão bloqueados ou na lista negra. */
  async blockOf({ userId, companyId }: Who): Promise<boolean> {
    const key = `${userId}|${companyId ?? ''}`;
    const cached = this.blockedAt.get(key);
    if (cached && Date.now() - cached.at < BLOCK_CACHE_MS) {
      return cached.blocked;
    }

    const [block, listed] = await Promise.all([
      this.prisma.accessBlock.findFirst({
        where: {
          releasedAt: null,
          OR: [{ userId }, ...(companyId ? [{ companyId, userId: null }] : [])],
        },
        select: { id: true },
      }),
      companyId
        ? this.prisma.accessBlacklist.findFirst({
            where: { companyId, removedAt: null },
            select: { id: true },
          })
        : null,
    ]);
    const blocked = !!block || !!listed;
    if (this.blockedAt.size >= MAX_KEYS) this.blockedAt.clear();
    this.blockedAt.set(key, { blocked, at: Date.now() });
    return blocked;
  }

  isBlocked(who: Who): Promise<boolean> {
    return this.blockOf(who);
  }

  /** Bloqueio do usuário em qualquer empresa: confere no login. */
  isUserBlocked(userId: string): Promise<boolean> {
    return this.sessionAccess.isBlockedForAutomation(userId);
  }

  /**
   * Um sinal visto. Devolve se bloqueou: quem chamou recusa a requisição.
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
    // Sem empresa (raro): bloqueia só o usuário
    if (!who.companyId && (await this.isUserBlocked(who.userId))) return;
    const target = who.companyId
      ? { companyId: who.companyId, userId: null }
      : { companyId: null, userId: who.userId };
    // Já bloqueado: nada a fazer, e nem espera a trava
    if (await this.openBlockOf(this.prisma, target)) return;

    // Requisições no mesmo instante passam juntas pela conferência acima. A
    // trava põe uma de cada vez, e a segunda já encontra o bloqueio da
    // primeira (30/12/2026: uma empresa ficou com dois, a 2 ms um do outro)
    const created = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`access-block:${who.companyId ?? who.userId}`}))`;
      if (await this.openBlockOf(tx, target)) return false;
      await tx.accessBlock.create({
        data: {
          ...target,
          triggeredByUserId: who.companyId ? who.userId : null,
          signal,
          detail: detail.slice(0, 500),
        },
      });
      return true;
    });
    if (created) this.afterBlock(who, signal, detail);
  }

  private openBlockOf(
    db: Pick<PrismaService, 'accessBlock'>,
    target: { companyId: string | null; userId: string | null },
  ) {
    return db.accessBlock.findFirst({
      where: { ...target, releasedAt: null },
      select: { id: true },
    });
  }

  private afterBlock(who: Who, signal: Signal, detail: string) {
    this.blockedAt.clear();
    this.sessionAccess.forgetUser(who.userId);
    this.logger.warn(
      `Bloqueado por ${signal}: usuário ${who.userId}, empresa ${who.companyId ?? '-'}: ${detail}`,
    );
    this.notify(who, signal, detail).catch((error) =>
      this.logger.error(`Aviso do bloqueio não enviado: ${error}`),
    );
  }

  /**
   * Libera o bloqueio e os outros em aberto do mesmo alvo (a empresa ou o
   * usuário): com um deles em vigor, quem foi liberado seguiria de fora.
   */
  async release(id: string, releasedById: string, note: string | null) {
    const block = await this.prisma.accessBlock.findUnique({ where: { id } });
    if (!block || block.releasedAt) return block;
    const open = {
      companyId: block.companyId,
      userId: block.userId,
      releasedAt: null,
    };
    const rows = await this.prisma.accessBlock.findMany({
      where: open,
      select: { userId: true, triggeredByUserId: true },
    });
    await this.prisma.accessBlock.updateMany({
      where: open,
      data: { releasedAt: new Date(), releasedById, releaseNote: note },
    });
    this.blockedAt.clear();
    for (const row of rows) {
      if (row.userId) this.trails.delete(row.userId);
      if (row.triggeredByUserId) this.trails.delete(row.triggeredByUserId);
    }
    return this.prisma.accessBlock.findUnique({ where: { id } });
  }

  /* --------------------------------------------------------- lista negra */

  /** As empresas na lista negra agora, da mais recente para a mais antiga. */
  blacklist() {
    return this.prisma.accessBlacklist.findMany({
      where: { removedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }

  /** Põe a empresa na lista negra. Quem já está, continua como está. */
  async addToBlacklist(
    companyId: string,
    createdById: string,
    note: string | null,
  ) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { id: true },
    });
    if (!company) {
      throw new BadRequestException({
        code: 'COMPANY_NOT_FOUND',
        message: 'Empresa não encontrada.',
      });
    }
    const current = await this.prisma.accessBlacklist.findFirst({
      where: { companyId, removedAt: null },
    });
    if (current) return current;
    const entry = await this.prisma.accessBlacklist.create({
      data: { companyId, createdById, note },
    });
    this.blockedAt.clear();
    this.logger.warn(`Lista negra: empresa ${companyId}, por ${createdById}`);
    return entry;
  }

  async removeFromBlacklist(id: string, removedById: string) {
    const entry = await this.prisma.accessBlacklist.findUnique({
      where: { id },
    });
    if (!entry || entry.removedAt) return entry;
    const removed = await this.prisma.accessBlacklist.update({
      where: { id },
      data: { removedAt: new Date(), removedById },
    });
    this.blockedAt.clear();
    this.logger.warn(
      `Lista negra: empresa ${entry.companyId} saiu, por ${removedById}`,
    );
    return removed;
  }

  /* --------------------------------------------------------------- aviso */

  private async notify(who: Who, signal: Signal, detail: string) {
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
        ' Para pedir a liberação, fale com o suporte do Atrupe pelo WhatsApp e explique o que aconteceu; o Super Admin analisa.'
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
