import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'nestjs-prisma';
import {
  parseProjectDayBoundary,
  toProjectDateKey,
} from '../../core/fiscal/utils/project-date.util';
import { DEFAULT_CALENDAR } from '../report/sales-goal';
import {
  Installment,
  agendaOf,
  debtorsOf,
  financeCardsOf,
  nextWorkDays,
  openOf,
  overdueDaysOf,
} from './dashboard-math';

const OPEN_STATUS: Prisma.EnumPaymentStatusFilter = {
  in: ['PENDING', 'OVERDUE'],
};
// A entrega que ainda está para acontecer
const PENDING_DELIVERY: Prisma.DeliveryScheduleWhereInput = {
  isActive: true,
  status: { in: ['IN_PRODUCTION', 'DELIVERING'] },
};

const dayKey = (date: Date | null | undefined) =>
  date ? date.toISOString().slice(0, 10) : null;
const dayStart = (key: string) => new Date(`${key}T00:00:00.000Z`);
const dayEnd = (key: string) => new Date(`${key}T23:59:59.999Z`);
const shiftDay = (key: string, delta: number) => {
  const date = dayStart(key);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
};
const monthBounds = (key: string) => {
  const [year, month] = key.split('-').map(Number);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    start: `${key.slice(0, 7)}-01`,
    end: `${key.slice(0, 7)}-${String(last).padStart(2, '0')}`,
  };
};

export type Period = { startDate?: string; endDate?: string };

/**
 * Os blocos do painel inicial que os relatórios não tinham (Maicol,
 * 01/12/2026): os cartões do financeiro, os maiores devedores, as contas da
 * semana, as entregas e o quadro "Pede atenção". Tudo do plano START em
 * diante; cada rota diz quem pode ver.
 */
@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  private periodOf(period: Period, today: string) {
    const month = monthBounds(today);
    return {
      start: period.startDate ?? month.start,
      end: period.endDate ?? month.end,
    };
  }

  /** As parcelas a receber: as pagas no período e todas as em aberto. */
  private async receivablesOf(
    companyId: string,
    period: { start: string; end: string } | null,
  ): Promise<Installment[]> {
    const rows = await this.prisma.receivableInstallment.findMany({
      where: {
        receivable: { companyId, status: { not: 'CANCELED' } },
        OR: [
          { status: OPEN_STATUS },
          ...(period
            ? [
                {
                  paidDate: {
                    gte: dayStart(period.start),
                    lte: dayEnd(period.end),
                  },
                },
              ]
            : []),
        ],
      },
      select: {
        dueDate: true,
        paidDate: true,
        amount: true,
        additionalFee: true,
        paidAmount: true,
        status: true,
        paymentCondition: {
          select: { paymentMethod: { select: { name: true } } },
        },
        receivable: {
          select: {
            description: true,
            clientId: true,
            client: { select: { name: true } },
          },
        },
      },
    });
    return rows.map((row) => ({
      partyId: row.receivable.clientId,
      partyName: row.receivable.client?.name ?? null,
      dueDate: dayKey(row.dueDate)!,
      paidDate: dayKey(row.paidDate),
      amount: row.amount,
      additionalFee: row.additionalFee,
      paidAmount: row.paidAmount,
      status: row.status,
      method: row.paymentCondition?.paymentMethod?.name ?? null,
      description: row.receivable.description,
    }));
  }

  private async payablesOf(
    companyId: string,
    period: { start: string; end: string } | null,
  ): Promise<(Installment & { nature: string | null })[]> {
    const rows = await this.prisma.payableInstallment.findMany({
      where: {
        payable: { companyId, status: { not: 'CANCELED' } },
        OR: [
          { status: OPEN_STATUS },
          ...(period
            ? [
                {
                  paidDate: {
                    gte: dayStart(period.start),
                    lte: dayEnd(period.end),
                  },
                },
              ]
            : []),
        ],
      },
      select: {
        dueDate: true,
        paidDate: true,
        amount: true,
        additionalFee: true,
        paidAmount: true,
        status: true,
        paymentCondition: {
          select: { paymentMethod: { select: { name: true } } },
        },
        payable: {
          select: {
            description: true,
            supplierId: true,
            employeeId: true,
            supplier: { select: { name: true } },
            employee: { select: { name: true } },
            nature: { select: { description: true } },
          },
        },
      },
    });
    return rows.map((row) => ({
      partyId: row.payable.supplierId ?? row.payable.employeeId,
      partyName:
        row.payable.supplier?.name ?? row.payable.employee?.name ?? null,
      dueDate: dayKey(row.dueDate)!,
      paidDate: dayKey(row.paidDate),
      amount: row.amount,
      additionalFee: row.additionalFee,
      paidAmount: row.paidAmount,
      status: row.status,
      method: row.paymentCondition?.paymentMethod?.name ?? null,
      description: row.payable.description,
      nature: row.payable.nature?.description ?? null,
    }));
  }

  /** Os cartões do financeiro, os maiores devedores e a despesa por conta. */
  async finance(companyId: string, filter: Period) {
    const today = toProjectDateKey(new Date());
    const period = this.periodOf(filter, today);
    const [receivables, payables] = await Promise.all([
      this.receivablesOf(companyId, period),
      this.payablesOf(companyId, period),
    ]);

    // A despesa paga no período, pela conta do plano de contas
    const byNature = new Map<string, number>();
    for (const row of payables) {
      if (!row.paidDate || !row.paidAmount) continue;
      if (row.paidDate < period.start || row.paidDate > period.end) continue;
      const label = row.nature || 'Sem conta';
      byNature.set(label, (byNature.get(label) ?? 0) + row.paidAmount);
    }

    return {
      today,
      period,
      receivables: financeCardsOf(receivables, period, today),
      payables: financeCardsOf(payables, period, today),
      debtors: debtorsOf(receivables, today),
      expensesByNature: [...byNature.entries()]
        .map(([name, amount]) => ({
          name,
          amount: Math.round(amount * 100) / 100,
        }))
        .sort((a, b) => b.amount - a.amount)
        .slice(0, 6),
    };
  }

  /** As contas do dia e da semana, sem saldo nem total da empresa. */
  async financeWeek(companyId: string) {
    const today = toProjectDateKey(new Date());
    const [receivables, payables, calendar] = await Promise.all([
      this.receivablesOf(companyId, null),
      this.payablesOf(companyId, null),
      this.prisma.productionCalendar.findUnique({
        where: { companyId },
        select: { workDays: true, holidays: true },
      }),
    ]);
    const days = nextWorkDays(today, 5, calendar ?? DEFAULT_CALENDAR);
    const month = monthBounds(today);
    const listOf = (
      rows: Installment[],
      filter: (inst: Installment) => boolean,
    ) =>
      rows
        .filter((inst) => filter(inst) && openOf(inst) > 0)
        .map((inst) => ({
          description: inst.description ?? null,
          party: inst.partyName,
          dueDate: inst.dueDate,
          overdueDays:
            inst.dueDate < today ? overdueDaysOf(inst.dueDate, today) : 0,
          amount: Math.round(openOf(inst) * 100) / 100,
        }))
        .sort((a, b) => b.overdueDays - a.overdueDays || b.amount - a.amount);

    const payToday = listOf(payables, (inst) => inst.dueDate === today);
    const receiveLate = listOf(receivables, (inst) => inst.dueDate < today);
    return {
      today,
      days,
      payables: {
        cards: financeCardsOf(payables, month, today),
        agenda: agendaOf(payables, days),
        today: { rows: payToday.slice(0, 4), total: payToday.length },
      },
      receivables: {
        cards: financeCardsOf(receivables, month, today),
        agenda: agendaOf(receivables, days),
        overdue: { rows: receiveLate.slice(0, 4), total: receiveLate.length },
      },
    };
  }

  /** As entregas: hoje, na semana, atrasadas e os próximos dias. */
  async deliveries(companyId: string) {
    const today = toProjectDateKey(new Date());
    const calendar =
      (await this.prisma.productionCalendar.findUnique({
        where: { companyId },
        select: { workDays: true, holidays: true },
      })) ?? DEFAULT_CALENDAR;
    const days = nextWorkDays(today, 7, calendar);
    const month = monthBounds(today);
    const previous = monthBounds(shiftDay(month.start, -1));

    const [pending, deliveredMonth, deliveredPrevious] = await Promise.all([
      this.prisma.deliverySchedule.findMany({
        where: {
          companyId,
          ...PENDING_DELIVERY,
          scheduledDate: {
            lte: parseProjectDayBoundary(days[days.length - 1], 'end')!,
          },
          order: { status: { notIn: ['CANCELED'] } },
        },
        orderBy: { scheduledDate: 'asc' },
        select: {
          id: true,
          scheduledDate: true,
          order: {
            select: {
              id: true,
              quotation: {
                select: {
                  description: true,
                  quotationNumber: true,
                  series: { select: { code: true } },
                  client: { select: { name: true } },
                },
              },
            },
          },
        },
      }),
      this.prisma.order.count({
        where: {
          quotation: { companyId },
          deliveredAt: { gte: dayStart(month.start), lte: dayEnd(month.end) },
        },
      }),
      // O mês anterior até o mesmo dia, para a comparação
      this.prisma.order.count({
        where: {
          quotation: { companyId },
          deliveredAt: {
            gte: dayStart(previous.start),
            lte: dayEnd(
              `${previous.start.slice(0, 8)}${
                today.slice(8) > previous.end.slice(8)
                  ? previous.end.slice(8)
                  : today.slice(8)
              }`,
            ),
          },
        },
      }),
    ]);

    const rows = pending.map((row) => ({
      id: row.id,
      orderId: row.order?.id ?? null,
      // O mesmo dia da agenda de entrega: o da data marcada em São Paulo
      date: toProjectDateKey(row.scheduledDate),
      code: [
        row.order?.quotation?.quotationNumber,
        row.order?.quotation?.series?.code,
      ]
        .filter((part) => part != null && part !== '')
        .join('-'),
      description: row.order?.quotation?.description ?? null,
      client: row.order?.quotation?.client?.name ?? null,
    }));
    const late = rows.filter((row) => row.date < today);
    const weekEnd = days[Math.min(4, days.length - 1)];
    return {
      today,
      todayCount: rows.filter((row) => row.date === today).length,
      weekCount: rows.filter((row) => row.date >= today && row.date <= weekEnd)
        .length,
      lateCount: late.length,
      oldestLateDays: late.length ? overdueDaysOf(late[0].date, today) : null,
      deliveredMonth,
      deliveredPreviousMonth: deliveredPrevious,
      days: days.map((date) => ({
        date,
        count: rows.filter((row) => row.date === date).length,
      })),
      // O que pede atenção: as atrasadas e as de hoje
      attention: rows
        .filter((row) => row.date <= today)
        .slice(0, 6)
        .map((row) => ({
          ...row,
          lateDays: row.date < today ? overdueDaysOf(row.date, today) : 0,
        })),
    };
  }

  /**
   * O quadro "Pede atenção": só o que foge do normal, com a quantidade. Cada
   * item sai conforme o que a pessoa pode ver (`can`); o que está zerado não
   * vai. `sellerId` fixa o vendedor de quem não vê as vendas dos outros.
   */
  async attention(
    companyId: string,
    can: { finance: boolean; sales: boolean; production: boolean },
    sellerId?: string,
  ) {
    const today = toProjectDateKey(new Date());
    const recent = dayStart(shiftDay(today, -60));
    const items: {
      key: string;
      count: number;
      detail: string | null;
      severity: 'high' | 'medium' | 'low';
    }[] = [];
    const push = (
      key: string,
      severity: 'high' | 'medium' | 'low',
      count: number,
      detail: string | null = null,
    ) => {
      if (count > 0) items.push({ key, count, detail, severity });
    };

    if (can.finance) {
      const [receivables, payables, canceledPaid, delivered] =
        await Promise.all([
          this.receivablesOf(companyId, null),
          this.payablesOf(companyId, null),
          // Venda cancelada com valor já recebido
          this.prisma.receivableInstallment.findMany({
            where: {
              paidAmount: { gt: 0 },
              paidDate: { gte: recent },
              receivable: {
                companyId,
                quotation: { order: { status: 'CANCELED' } },
              },
            },
            select: { receivable: { select: { quotationId: true } } },
          }),
          // Vendas entregues sem nenhum recebimento
          this.prisma.receivable.findMany({
            where: {
              companyId,
              status: { not: 'CANCELED' },
              quotation: {
                order: {
                  deliveredAt: { gte: recent },
                  status: { not: 'CANCELED' },
                },
              },
            },
            select: {
              quotationId: true,
              installments: { select: { paidAmount: true, status: true } },
            },
          }),
        ]);
      const lateIn = financeCardsOf(
        receivables,
        { start: today, end: today },
        today,
      ).overdue;
      const lateOut = financeCardsOf(
        payables,
        { start: today, end: today },
        today,
      ).overdue;
      push('receivables_overdue', 'high', lateIn.count, String(lateIn.parties));
      push(
        'payables_overdue',
        'high',
        lateOut.count,
        lateOut.oldestDays != null ? String(lateOut.oldestDays) : null,
      );
      push(
        'canceled_sale_received',
        'medium',
        new Set(canceledPaid.map((row) => row.receivable.quotationId)).size,
      );
      const paidByQuotation = new Map<string, number>();
      for (const row of delivered) {
        if (!row.quotationId) continue;
        const paid = row.installments.reduce(
          (sum, inst) =>
            sum + (inst.status === 'PROVISIONED' ? 1 : (inst.paidAmount ?? 0)),
          0,
        );
        paidByQuotation.set(
          row.quotationId,
          (paidByQuotation.get(row.quotationId) ?? 0) + paid,
        );
      }
      push(
        'delivered_unpaid',
        'low',
        [...paidByQuotation.values()].filter((paid) => paid === 0).length,
      );
    }

    if (can.production) {
      const late = await this.prisma.deliverySchedule.count({
        where: {
          companyId,
          ...PENDING_DELIVERY,
          scheduledDate: { lt: parseProjectDayBoundary(today, 'start')! },
          order: { status: { notIn: ['CANCELED'] } },
        },
      });
      push('deliveries_late', 'medium', late);
    }

    if (can.sales) {
      // Orçamento aguardando com a validade da proposta vencida
      const expired = await this.prisma.quotation.count({
        where: {
          companyId,
          ...(sellerId && { sellerId }),
          OR: [
            { status: 'OVERDUE' },
            { status: 'DONE', dueDate: { lt: dayStart(today) } },
          ],
          createdAt: { gte: recent },
        },
      });
      push('quotations_expired', 'medium', expired);
    }

    const order = { high: 0, medium: 1, low: 2 };
    return {
      today,
      items: items.sort((a, b) => order[a.severity] - order[b.severity]),
    };
  }

  /** Os orçamentos em aberto, pela validade: os que vencem antes primeiro. */
  async openQuotations(companyId: string, sellerId?: string) {
    const today = toProjectDateKey(new Date());
    const where: Prisma.QuotationWhereInput = {
      companyId,
      ...(sellerId && { sellerId }),
      status: { in: ['DONE', 'OVERDUE'] },
    };
    const [rows, total] = await Promise.all([
      this.prisma.quotation.findMany({
        where,
        orderBy: [{ dueDate: { sort: 'asc', nulls: 'last' } }],
        take: 5,
        select: {
          id: true,
          dueDate: true,
          totalValue: true,
          client: { select: { name: true } },
        },
      }),
      this.prisma.quotation.count({ where }),
    ]);
    return {
      today,
      total,
      rows: rows.map((row) => ({
        id: row.id,
        client: row.client?.name ?? null,
        dueDate: dayKey(row.dueDate),
        // Negativo: já venceu
        daysLeft: row.dueDate
          ? -overdueDaysOf(dayKey(row.dueDate)!, today)
          : null,
        value: row.totalValue,
      })),
    };
  }
}
