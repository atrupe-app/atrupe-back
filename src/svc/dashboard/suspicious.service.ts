import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'nestjs-prisma';
import {
  SuspiciousAlert,
  TitleEvent,
  suspiciousOf,
  transferReversalAlert,
} from './suspicious';

/** Até onde o quadro olha para trás */
const WINDOW_DAYS = 60;
const LIST_LIMIT = 100;
const ACTIONS = [
  'CREATE',
  'PAY_INSTALLMENT',
  'PAID_WITH_DIFFERENCE',
  'UNDO_PAYMENT',
  'CANCEL',
];
export const VERDICTS = ['NORMAL', 'NOT_NORMAL'] as const;
export type Verdict = (typeof VERDICTS)[number];

const HISTORY_SELECT = {
  action: true,
  createdBy: true,
  createdAt: true,
} as const;
const FIRST_INSTALLMENTS = {
  orderBy: { dueDate: 'asc' },
  select: {
    dueDate: true,
    status: true,
    paidAmount: true,
    amount: true,
    paymentConditionId: true,
  },
} as const;

/**
 * As ações a conferir do painel do administrador (Maicol, 24/12/2026): os
 * avisos saem do histórico dos títulos dos últimos 60 dias; a resposta ("é
 * normal" ou "não é normal") fica gravada com a cópia do aviso.
 */
@Injectable()
export class SuspiciousService {
  constructor(private readonly prisma: PrismaService) {}

  private async alertsOf(companyId: string, today = new Date()) {
    const since = new Date(today.getTime() - WINDOW_DAYS * 86400000);
    const [payable, receivable, cash, reversals] = await Promise.all([
      this.prisma.payableHistory.findMany({
        where: {
          createdAt: { gte: since },
          action: { in: ACTIONS },
          payable: { companyId, isImported: false },
        },
        orderBy: { createdAt: 'desc' },
        take: 2000,
        select: {
          id: true,
          action: true,
          createdAt: true,
          createdBy: true,
          createdByName: true,
          user: { select: { name: true } },
          metadata: true,
          payable: {
            select: {
              id: true,
              description: true,
              referenceDate: true,
              totalAmount: true,
              installmentQty: true,
              supplier: {
                select: { name: true, createdAt: true, isImported: true },
              },
              employee: { select: { name: true } },
              client: { select: { name: true } },
              installments: FIRST_INSTALLMENTS,
              history: {
                orderBy: { createdAt: 'asc' },
                select: HISTORY_SELECT,
              },
            },
          },
        },
      }),
      this.prisma.receivableHistory.findMany({
        where: {
          createdAt: { gte: since },
          action: { in: ACTIONS },
          receivable: { companyId, isImported: false },
        },
        orderBy: { createdAt: 'desc' },
        take: 2000,
        select: {
          id: true,
          action: true,
          createdAt: true,
          createdBy: true,
          createdByName: true,
          user: { select: { name: true } },
          metadata: true,
          receivable: {
            select: {
              id: true,
              description: true,
              referenceDate: true,
              totalAmount: true,
              installmentQty: true,
              quotationId: true,
              client: { select: { name: true } },
              supplier: { select: { name: true } },
              installments: FIRST_INSTALLMENTS,
              history: {
                orderBy: { createdAt: 'asc' },
                select: HISTORY_SELECT,
              },
            },
          },
        },
      }),
      // Dinheiro: a forma de pagamento do meio "DIN"
      this.prisma.paymentCondition.findMany({
        where: { companyId, paymentMethod: { code: 'DIN' } },
        select: { id: true },
      }),
      // Os estornos de transferência entre contas (30/12/2026). Um aviso por
      // transferência: o estorno da saída, que devolve o valor à origem
      this.prisma.transaction.findMany({
        where: {
          kind: 'REVERSAL',
          type: 'TRANSFER_INCOME',
          createdAt: { gte: since },
          bankAccount: { companyId },
        },
        orderBy: { createdAt: 'desc' },
        take: 500,
        select: {
          id: true,
          createdAt: true,
          amount: true,
          description: true,
          reason: true,
          responsibleId: true,
          responsibleName: true,
          bankAccount: { select: { name: true } },
        },
      }),
    ]);

    const historyOf = (
      rows: { action: string; createdBy: string; createdAt: Date }[],
    ) =>
      rows.map((row) => ({
        action: row.action,
        userId: row.createdBy,
        at: row.createdAt,
      }));
    const base = (row: {
      id: string;
      action: string;
      createdAt: Date;
      createdBy: string;
      createdByName: string | null;
      user: { name: string | null } | null;
      metadata: Prisma.JsonValue;
    }) => ({
      id: row.id,
      action: row.action,
      at: row.createdAt,
      userId: row.createdBy,
      userName: row.createdByName || row.user?.name || null,
      metadata:
        row.metadata && typeof row.metadata === 'object'
          ? (row.metadata as Record<string, unknown>)
          : null,
    });

    const events: TitleEvent[] = [
      ...payable.map(({ payable: title, ...row }) => {
        const history = historyOf(title.history);
        const paid = title.installments.find((item) => item.status === 'PAID');
        const paidLater = history.some((item) =>
          ['PAY_INSTALLMENT', 'PAID_WITH_DIFFERENCE'].includes(item.action),
        );
        return {
          ...base(row),
          side: 'payable' as const,
          title: {
            id: title.id,
            description: title.description,
            referenceDate: title.referenceDate,
            firstDueDate: title.installments[0]?.dueDate ?? null,
            totalAmount: title.totalAmount,
            installmentQty: title.installmentQty,
            manual: true,
            partyName:
              title.supplier?.name ??
              title.employee?.name ??
              title.client?.name ??
              null,
            supplierCreatedAt:
              title.supplier && !title.supplier.isImported
                ? title.supplier.createdAt
                : null,
            paidOnCreate:
              paid && !paidLater
                ? {
                    paymentConditionId: paid.paymentConditionId,
                    amount: paid.paidAmount ?? paid.amount,
                  }
                : null,
            history,
          },
        };
      }),
      ...receivable.map(({ receivable: title, ...row }) => ({
        ...base(row),
        side: 'receivable' as const,
        title: {
          id: title.id,
          description: title.description,
          referenceDate: title.referenceDate,
          firstDueDate: title.installments[0]?.dueDate ?? null,
          totalAmount: title.totalAmount,
          installmentQty: title.installmentQty,
          manual: !title.quotationId,
          partyName: title.client?.name ?? title.supplier?.name ?? null,
          supplierCreatedAt: null,
          paidOnCreate: null,
          history: historyOf(title.history),
        },
      })),
    ];
    // Os avisos dos títulos e os dos estornos de transferência, do mais novo
    // ao mais antigo
    return [
      ...suspiciousOf(events, new Set(cash.map((row) => row.id))),
      ...reversals.map(({ bankAccount, ...row }) =>
        transferReversalAlert({
          ...row,
          accountName: bankAccount?.name ?? null,
        }),
      ),
    ].sort((a, b) => b.at.localeCompare(a.at));
  }

  /** Os avisos sem resposta e, à parte, os já respondidos (os mais novos antes). */
  async list(companyId: string) {
    const [alerts, reviews] = await Promise.all([
      this.alertsOf(companyId),
      this.prisma.suspiciousActionReview.findMany({
        where: { companyId },
        orderBy: { reviewedAt: 'desc' },
        take: LIST_LIMIT,
      }),
    ]);
    const answeredKeys = new Set(
      (
        await this.prisma.suspiciousActionReview.findMany({
          where: { companyId, alertKey: { in: alerts.map((a) => a.key) } },
          select: { alertKey: true },
        })
      ).map((row) => row.alertKey),
    );
    const open = alerts.filter((alert) => !answeredKeys.has(alert.key));
    return {
      openCount: open.length,
      open: open.slice(0, LIST_LIMIT),
      answered: reviews.map((review) => ({
        ...(review.snapshot as unknown as SuspiciousAlert),
        verdict: review.verdict as Verdict,
        reviewedByName: review.reviewedByName,
        reviewedAt: review.reviewedAt.toISOString(),
      })),
    };
  }

  async review(
    companyId: string,
    user: { id?: string; name?: string | null },
    key: string,
    verdict: Verdict,
  ) {
    const alert = (await this.alertsOf(companyId)).find(
      (item) => item.key === key,
    );
    if (!alert) {
      throw new BadRequestException(
        'Este aviso não está mais na lista. Atualize a página e tente de novo.',
      );
    }
    // O nome de quem respondeu: o da sessão ou, sem ele, o do cadastro
    const reviewer =
      user.name ||
      (user.id
        ? (
            await this.prisma.user.findUnique({
              where: { id: user.id },
              select: { name: true },
            })
          )?.name
        : null);
    const data = {
      verdict,
      snapshot: alert as unknown as Prisma.InputJsonValue,
      reviewedById: user.id ?? null,
      reviewedByName: reviewer ?? null,
      reviewedAt: new Date(),
    };
    await this.prisma.suspiciousActionReview.upsert({
      where: { companyId_alertKey: { companyId, alertKey: key } },
      create: { companyId, alertKey: key, ...data },
      update: data,
    });
    return { ok: true };
  }
}
