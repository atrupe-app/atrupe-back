import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'nestjs-prisma';
import { aiQuotaRenewsAt, aiUsageMonth } from './ai-usage-month';
import { AiRequestUser } from './ai.types';

export type AiFeedbackValue = 'up' | 'down';

/** O que o painel de qualidade marca em cada resposta (ver gapsOf). */
export const AI_GAP_KINDS = [
  'help_not_found',
  'tool_denied',
  'tool_error',
  'no_answer',
] as const;

const QUALITY_LIMIT = 100;
const SNIPPET = 600;

/** A meia-noite do dia 1 em São Paulo (o mês da cota). */
const monthStart = (month: string) => new Date(`${month}-01T00:00:00-03:00`);

const snippet = (text: string | null | undefined) => {
  const compact = String(text ?? '').trim();
  return compact.length > SNIPPET ? `${compact.slice(0, SNIPPET)}…` : compact;
};

type Metadata = Record<string, unknown> & {
  feedback?: { value?: string; comment?: string };
  blocked?: boolean;
  gaps?: string[];
  safety?: { categories?: string[] };
};

/**
 * A qualidade e o valor do assistente (15/12/2026):
 * - a avaliação de cada resposta (joinha), guardada na própria mensagem;
 * - o painel do Super Admin com o que não resolveu (avaliação negativa,
 *   pergunta barrada, ajuda sem artigo, consulta negada ou com erro), de onde
 *   saem os artigos novos e os ajustes da proteção;
 * - o resumo do mês da empresa: o que o assistente fez por ela.
 */
@Injectable()
export class AiQualityService {
  constructor(private readonly prisma: PrismaService) {}

  /** A pessoa avalia uma resposta da própria conversa; nulo apaga. */
  async setFeedback(
    messageId: string,
    user: AiRequestUser,
    value: AiFeedbackValue | null,
    comment?: string,
  ) {
    const message = await this.prisma.aiMessage.findFirst({
      where: {
        id: messageId,
        role: 'assistant',
        conversation: {
          companyId: user.companyId,
          userId: user.userId,
          deletedAt: null,
        },
      },
      select: { id: true, metadata: true },
    });
    if (!message) throw new NotFoundException('Mensagem não encontrada.');

    const metadata: Metadata = { ...((message.metadata as Metadata) ?? {}) };
    if (value) {
      metadata.feedback = {
        value,
        ...(comment?.trim() ? { comment: comment.trim().slice(0, 500) } : {}),
        at: new Date().toISOString(),
      } as Metadata['feedback'];
    } else {
      delete metadata.feedback;
    }
    await this.prisma.aiMessage.update({
      where: { id: message.id },
      data: { metadata: metadata as Prisma.InputJsonValue },
    });
    return { id: message.id, feedback: metadata.feedback ?? null };
  }

  /**
   * O mês da empresa com o assistente: as perguntas que chegaram ao modelo
   * e as propostas aplicadas, por tipo (orçamentos montados, descritivos…).
   */
  async valueSummary(companyId: string, now = new Date()) {
    const month = aiUsageMonth(now);
    const [usage, applied] = await Promise.all([
      this.prisma.aiUsage.findUnique({
        where: { companyId_month: { companyId, month } },
        select: { messages: true },
      }),
      this.prisma.aiAction.groupBy({
        by: ['type'],
        where: {
          companyId,
          status: 'APPLIED',
          appliedAt: { gte: monthStart(month), lt: aiQuotaRenewsAt(month) },
        },
        _count: { _all: true },
      }),
    ]);
    const byType: Record<string, number> = {};
    for (const row of applied) byType[row.type] = row._count._all;
    return {
      month,
      messages: usage?.messages ?? 0,
      applied: byType,
      appliedTotal: Object.values(byType).reduce((sum, n) => sum + n, 0),
    };
  }

  /** O painel de qualidade do mês (Super Admin). */
  async quality(month: string) {
    const inMonth: Prisma.AiMessageWhereInput = {
      role: 'assistant',
      createdAt: { gte: monthStart(month), lt: aiQuotaRenewsAt(month) },
    };
    const feedback = (value: AiFeedbackValue): Prisma.AiMessageWhereInput => ({
      metadata: { path: ['feedback', 'value'], equals: value },
    });
    const blocked: Prisma.AiMessageWhereInput = {
      metadata: { path: ['blocked'], equals: true },
    };
    const gap = (kind: string): Prisma.AiMessageWhereInput => ({
      metadata: { path: ['gaps'], array_contains: [kind] },
    });
    const count = (where: Prisma.AiMessageWhereInput) =>
      this.prisma.aiMessage.count({ where: { AND: [inMonth, where] } });

    const [answers, up, down, blockedCount, ...gapCounts] = await Promise.all([
      this.prisma.aiMessage.count({ where: inMonth }),
      count(feedback('up')),
      count(feedback('down')),
      count(blocked),
      ...AI_GAP_KINDS.map((kind) => count(gap(kind))),
    ]);

    const rows = await this.prisma.aiMessage.findMany({
      where: {
        AND: [
          inMonth,
          { OR: [feedback('down'), blocked, ...AI_GAP_KINDS.map(gap)] },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: QUALITY_LIMIT,
      select: {
        id: true,
        content: true,
        metadata: true,
        createdAt: true,
        conversationId: true,
        conversation: { select: { company: { select: { name: true } } } },
      },
    });

    // A pergunta de cada resposta: a última mensagem da pessoa antes dela
    const questions = rows.length
      ? await this.prisma.aiMessage.findMany({
          where: {
            role: 'user',
            conversationId: {
              in: [...new Set(rows.map((row) => row.conversationId))],
            },
            createdAt: { lt: aiQuotaRenewsAt(month) },
          },
          orderBy: { createdAt: 'asc' },
          select: { conversationId: true, content: true, createdAt: true },
        })
      : [];
    const questionOf = (row: (typeof rows)[number]) => {
      const before = questions.filter(
        (question) =>
          question.conversationId === row.conversationId &&
          question.createdAt <= row.createdAt,
      );
      return before[before.length - 1]?.content;
    };

    return {
      month,
      totals: {
        answers,
        up,
        down,
        blocked: blockedCount,
        gaps: Object.fromEntries(
          AI_GAP_KINDS.map((kind, index) => [kind, gapCounts[index]]),
        ),
      },
      items: rows.map((row) => {
        const metadata = (row.metadata as Metadata) ?? {};
        const reasons = [
          ...(metadata.feedback?.value === 'down' ? ['down'] : []),
          ...(metadata.blocked ? ['blocked'] : []),
          ...(Array.isArray(metadata.gaps) ? metadata.gaps : []),
        ];
        return {
          id: row.id,
          at: row.createdAt,
          company: row.conversation?.company?.name ?? null,
          question: snippet(questionOf(row)),
          answer: snippet(row.content),
          reasons,
          comment: metadata.feedback?.comment ?? null,
          safetyCategories: metadata.blocked
            ? (metadata.safety?.categories ?? [])
            : [],
        };
      }),
    };
  }
}
