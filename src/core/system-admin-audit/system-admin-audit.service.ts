import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/config/prisma/prisma.service';

/**
 * O registro do Super Admin (super-admin-atendimentos-e-usuarios.md §B,
 * 03/12/2026): toda ação que muda algo (POST, PUT, PATCH, DELETE) feita por
 * um Super Admin, em qualquer rota, com quem, quando, o quê e em qual conta.
 * Só registra, por enquanto: as limitações da Equipe vêm depois.
 */

const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];

/** Campos que nunca entram no registro, pelo nome. */
const HIDDEN_KEY =
  /senha|password|secret|token|chave|key|pfx|certificad|cert\b/i;
const HIDDEN = '[oculto]';
const MAX_DEPTH = 4;
const MAX_TEXT = 500;
const MAX_ITEMS = 50;

type AuditUser = {
  userId: string;
  username?: string;
  name?: string;
  isSystemAdmin?: boolean;
  systemRole?: 'OWNER' | 'STAFF' | null;
  companyId?: string | null;
};

type AuditRequest = {
  method: string;
  url?: string;
  originalUrl?: string;
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
  headers: Record<string, string | string[] | undefined>;
  connection?: { remoteAddress?: string };
  user?: AuditUser;
};

/** Registra? Só um Super Admin, e só o que muda algo. */
export function shouldRecord(
  user: { isSystemAdmin?: boolean } | undefined,
  method: string,
) {
  return !!user?.isSystemAdmin && WRITE_METHODS.includes(method);
}

/** O corpo sem senhas, chaves e tokens, e sem crescer demais. */
export function sanitize(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'string') {
    return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}…` : value;
  }
  if (typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '[…]';
  if (Array.isArray(value)) {
    const items = value
      .slice(0, MAX_ITEMS)
      .map((item) => sanitize(item, depth + 1));
    return value.length > MAX_ITEMS
      ? [...items, `… +${value.length - MAX_ITEMS}`]
      : items;
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[key] = HIDDEN_KEY.test(key) ? HIDDEN : sanitize(item, depth + 1);
  }
  return out;
}

/** A conta sobre a qual se agiu, quando a rota diz. */
export function companyOf(request: {
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
  user?: { companyId?: string | null };
}): string | null {
  const body = (request.body ?? {}) as Record<string, unknown>;
  const candidates = [
    request.params?.companyId,
    body.companyId,
    request.query?.companyId,
    request.user?.companyId,
  ];
  const found = candidates.find((value) => typeof value === 'string' && value);
  return (found as string) ?? null;
}

export interface AuditFilters {
  page?: number;
  limit?: number;
  userId?: string;
  companyId?: string;
  from?: string;
  to?: string;
  q?: string;
}

@Injectable()
export class SystemAdminAuditService {
  private readonly logger = new Logger(SystemAdminAuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Grava sem travar a resposta: um erro aqui só vai para o log. */
  record(
    request: AuditRequest,
    action: string,
    status: number | null,
    startedAt: number,
  ) {
    const user = request.user;
    if (!user) return;
    const forwarded = request.headers['x-forwarded-for'];
    const ip =
      (Array.isArray(forwarded) ? forwarded[0] : forwarded) ||
      request.connection?.remoteAddress ||
      null;
    const userAgent = request.headers['user-agent'];
    const hasParams = request.params && Object.keys(request.params).length > 0;
    const hasQuery = request.query && Object.keys(request.query).length > 0;
    this.prisma.systemAdminAuditLog
      .create({
        data: {
          userId: user.userId,
          userEmail: user.username ?? '',
          userName: user.name ?? null,
          systemRole: user.systemRole ?? null,
          method: request.method,
          // Sem a busca: ela vai em `query`, já sem senhas, chaves e tokens
          path: (request.originalUrl ?? request.url ?? '')
            .split('?')[0]
            .slice(0, 500),
          action,
          companyId: companyOf(request),
          params: hasParams
            ? (sanitize(request.params) as Prisma.InputJsonValue)
            : undefined,
          query: hasQuery
            ? (sanitize(request.query) as Prisma.InputJsonValue)
            : undefined,
          body:
            request.body && typeof request.body === 'object'
              ? (sanitize(request.body) as Prisma.InputJsonValue)
              : undefined,
          status,
          ip: typeof ip === 'string' ? ip.split(',')[0].trim() : null,
          userAgent:
            typeof userAgent === 'string' ? userAgent.slice(0, 300) : null,
          durationMs: Date.now() - startedAt,
        },
      })
      .catch((error) =>
        this.logger.error('Erro ao gravar o registro do Super Admin', error),
      );
  }

  /** A lista, dos mais recentes aos mais antigos, com o nome das contas. */
  async list(filters: AuditFilters) {
    const page = Math.max(1, Number(filters.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(filters.limit) || 50));
    const where: Prisma.SystemAdminAuditLogWhereInput = {};
    if (filters.userId) where.userId = filters.userId;
    if (filters.companyId) where.companyId = filters.companyId;
    if (filters.from || filters.to) {
      where.createdAt = {};
      if (filters.from) where.createdAt.gte = new Date(filters.from);
      if (filters.to) where.createdAt.lte = new Date(filters.to);
    }
    if (filters.q) {
      where.OR = [
        { path: { contains: filters.q, mode: 'insensitive' } },
        { action: { contains: filters.q, mode: 'insensitive' } },
        { userEmail: { contains: filters.q, mode: 'insensitive' } },
      ];
    }
    const [total, rows] = await Promise.all([
      this.prisma.systemAdminAuditLog.count({ where }),
      this.prisma.systemAdminAuditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    const companyIds = Array.from(
      new Set(
        rows.map((row) => row.companyId).filter((id): id is string => !!id),
      ),
    );
    const companies = companyIds.length
      ? await this.prisma.company.findMany({
          where: { id: { in: companyIds } },
          select: { id: true, name: true },
        })
      : [];
    const names = new Map(
      companies.map((company) => [company.id, company.name]),
    );
    return {
      data: rows.map((row) => ({
        ...row,
        companyName: row.companyId ? (names.get(row.companyId) ?? null) : null,
      })),
      total,
      page,
      lastPage: Math.max(1, Math.ceil(total / limit)),
    };
  }

  /** Os Super Admins, com o nível, para o filtro e para a conferência. */
  async users() {
    const links = await this.prisma.userRole.findMany({
      where: { isSystemAdmin: true },
      select: {
        systemRole: true,
        user: { select: { id: true, name: true, email: true, isActive: true } },
      },
      orderBy: { user: { name: 'asc' } },
    });
    return links.map((link) => ({
      id: link.user.id,
      name: link.user.name,
      email: link.user.email,
      isActive: link.user.isActive,
      systemRole: link.systemRole ?? 'STAFF',
    }));
  }
}
