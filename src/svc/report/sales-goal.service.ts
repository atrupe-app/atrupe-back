import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from 'nestjs-prisma';
import {
  parseProjectDayBoundary,
  toProjectDateKey,
} from '../../core/fiscal/utils/project-date.util';
import { UpdateSalesGoalsDto } from './dto/sales-goal.dto';
import { ReportService } from './report.service';
import {
  DEFAULT_CALENDAR,
  MonthResult,
  businessDaysOf,
  goalBaseOf,
  goalProgressOf,
  paceOf,
} from './sales-goal';

// O melhor mês sai dos últimos dois anos
const HISTORY_MONTHS = 24;

const shiftMonth = (month: string, delta: number) => {
  const [year, number] = month.split('-').map(Number);
  const index = year * 12 + (number - 1) + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
};

const lastDayOf = (month: string) => {
  const [year, number] = month.split('-').map(Number);
  const day = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return `${month}-${String(day).padStart(2, '0')}`;
};

/**
 * A meta de vendas do mês (Maicol, 01/12/2026): a de cada vendedor e a da
 * empresa, que é a soma. Os dias úteis seguem o expediente da empresa
 * (o calendário da produção); sem ele, segunda a sexta.
 */
@Injectable()
export class SalesGoalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reports: ReportService,
  ) {}

  /**
   * `sellerId` fixa um vendedor: é o que recebe quem não vê as vendas dos
   * outros. Sem ele, a equipe toda e o total da empresa.
   */
  async ofMonth(
    companyId: string,
    filter: { month?: string; sellerId?: string },
  ) {
    const today = toProjectDateKey(new Date());
    const month = filter.month ?? today.slice(0, 7);
    const firstMonth = shiftMonth(month, -HISTORY_MONTHS);
    const start = parseProjectDayBoundary(`${firstMonth}-01`, 'start')!;
    const end = parseProjectDayBoundary(lastDayOf(month), 'end')!;

    const [sales, sellers, goals, calendar, daily] = await Promise.all([
      this.reports.getMonthlySalesBySeller(companyId, {
        start,
        end,
        sellerId: filter.sellerId,
      }),
      // Quem vende: o colaborador ativo com perfil de vendedor
      this.prisma.employee.findMany({
        where: {
          companyId,
          ...(filter.sellerId
            ? { id: filter.sellerId }
            : { isActive: true, sellerProfileId: { not: null } }),
        },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.salesGoal.findMany({
        where: {
          companyId,
          ...(filter.sellerId && { employeeId: filter.sellerId }),
        },
        select: { employeeId: true, value: true },
      }),
      this.prisma.productionCalendar.findUnique({
        where: { companyId },
        select: { workDays: true, holidays: true },
      }),
      this.reports.getDailySales(companyId, {
        start: parseProjectDayBoundary(`${month}-01`, 'start')!,
        end,
        sellerId: filter.sellerId,
      }),
    ]);

    const days = businessDaysOf(month, today, calendar ?? DEFAULT_CALENDAR);
    const defined = new Map(goals.map((goal) => [goal.employeeId, goal.value]));
    const soldNow = new Map<string, number>();
    const history = new Map<string, MonthResult[]>();
    for (const row of sales) {
      if (row.month === month) {
        soldNow.set(row.sellerId, row.sold);
      } else if (row.month < month) {
        history.set(row.sellerId, [
          ...(history.get(row.sellerId) ?? []),
          { month: row.month, sold: row.sold },
        ]);
      }
    }

    // Quem vendeu no mês sem ser mais vendedor (inativo, perfil tirado)
    // continua na lista: a venda dele é da empresa
    const listed = new Set(sellers.map((seller) => seller.id));
    const extraIds = [...soldNow.keys()].filter((id) => !listed.has(id));
    const extras = extraIds.length
      ? await this.prisma.employee.findMany({
          where: { companyId, id: { in: extraIds } },
          select: { id: true, name: true },
        })
      : [];

    const rows = [...sellers, ...extras].map((seller) => ({
      employeeId: seller.id,
      name: seller.name,
      definedGoal: defined.get(seller.id) ?? null,
      ...goalProgressOf(
        goalBaseOf(defined.get(seller.id), history.get(seller.id) ?? []),
        soldNow.get(seller.id) ?? 0,
        days,
      ),
    }));

    // A meta da empresa é a soma das metas dos vendedores
    const withGoal = rows.filter((row) => row.goal != null);
    const goalTotal = withGoal.reduce((sum, row) => sum + row.goal!, 0);
    const soldTotal = rows.reduce((sum, row) => sum + row.sold, 0);
    const company = {
      ...goalProgressOf(
        withGoal.length
          ? {
              source: withGoal.every((row) => row.source === 'DEFINED')
                ? ('DEFINED' as const)
                : ('BEST_MONTH' as const),
              goal: goalTotal,
              baseMonth: null,
            }
          : { source: 'NONE' as const, goal: null, baseMonth: null },
        soldTotal,
        days,
      ),
      // Quantos vendedores ainda estão na base pelo resultado, ou sem base
      sellersByResult: rows.filter(
        (row) => row.source === 'LAST_RESULT' || row.source === 'BEST_MONTH',
      ).length,
      sellersWithoutGoal: rows.filter((row) => row.source === 'NONE').length,
    };

    let accumulated = 0;
    return {
      month,
      today,
      businessDays: days,
      // O ritmo da meta em cada dia do mês, para o gráfico
      // O ritmo da meta e o vendido acumulado em cada dia do mês (o vendido
      // só até hoje), para o gráfico
      pace: paceOf(month, calendar ?? DEFAULT_CALENDAR).map((point) => {
        accumulated += daily.get(point.date) ?? 0;
        return {
          ...point,
          sold:
            point.date <= today ? Math.round(accumulated * 100) / 100 : null,
        };
      }),
      // De um vendedor só, ou da equipe com o total da empresa
      scope: filter.sellerId ? ('SELLER' as const) : ('COMPANY' as const),
      company,
      sellers: rows,
    };
  }

  /** Define (ou tira, com nulo ou zero) a meta mensal de cada vendedor. */
  async update(companyId: string, userId: string, dto: UpdateSalesGoalsDto) {
    const ids = [...new Set(dto.goals.map((goal) => goal.employeeId))];
    if (ids.length !== dto.goals.length) {
      throw new BadRequestException('Vendedor repetido na lista de metas');
    }
    const found = await this.prisma.employee.count({
      where: { companyId, id: { in: ids } },
    });
    if (found !== ids.length) {
      throw new BadRequestException('Vendedor não encontrado na empresa');
    }

    await this.prisma.$transaction(
      dto.goals.map((goal) =>
        goal.value && goal.value > 0
          ? this.prisma.salesGoal.upsert({
              where: { employeeId: goal.employeeId },
              create: {
                companyId,
                employeeId: goal.employeeId,
                value: goal.value,
                updatedById: userId ?? null,
              },
              update: { value: goal.value, updatedById: userId ?? null },
            })
          : this.prisma.salesGoal.deleteMany({
              where: { companyId, employeeId: goal.employeeId },
            }),
      ),
    );
    return { updated: dto.goals.length };
  }
}
