import { Injectable } from '@nestjs/common';
import { endOfMonth, format, startOfMonth } from 'date-fns';
import { CostBaseSnapshotService } from '../../core/cost-base/cost-base-snapshot.service';
import { summaryOf } from '../../core/cost-base/engine/sectors';
import { PricingParametersService } from '../../core/pricing/pricing-parameters.service';
import { chargesTotalOf } from '../../core/pricing/pricing-math';
import { breakEvenOf, periodOf } from './break-even';
import { SalesReportFilterDto } from './dto/sales-report.dto';
import { ReportService } from './report.service';

/**
 * O ponto de equilíbrio da empresa no relatório de vendas (PRO). O custo do
 * mês vem da Base de custos, os encargos da Precificação e o vendido é o
 * mesmo total do card "Vendas", da empresa inteira: o filtro de vendedor,
 * origem, cliente e série não vale aqui, só o período.
 */
@Injectable()
export class BreakEvenService {
  constructor(
    private readonly reports: ReportService,
    private readonly snapshots: CostBaseSnapshotService,
    private readonly pricing: PricingParametersService,
  ) {}

  /** O período pedido; sem ele, o mês atual. */
  private periodDates(filters: SalesReportFilterDto) {
    const today = new Date();
    return {
      startDate: filters.startDate ?? format(startOfMonth(today), 'yyyy-MM-dd'),
      endDate: filters.endDate ?? format(endOfMonth(today), 'yyyy-MM-dd'),
    };
  }

  async ofCompany(companyId: string, filters: SalesReportFilterDto) {
    const { startDate, endDate } = this.periodDates(filters);
    const [snapshot, charges, summary] = await Promise.all([
      this.snapshots.load(companyId),
      this.pricing.chargesOf(companyId),
      this.reports.getSalesReportSummary(companyId, { startDate, endDate }),
    ]);
    return {
      referenceMonth: snapshot.referenceMonth,
      startDate,
      endDate,
      ...breakEvenOf({
        fixedCost: summaryOf(snapshot.costs).total,
        charges: chargesTotalOf(charges),
        sold: summary.approvedTotal,
        ...periodOf(startDate, endDate),
      }),
    };
  }

  /**
   * O ponto de equilíbrio de cada setor, no modelo do relatório de custos do
   * legado (legado-vivasign-relatorios.md §1; Maicol, 01/01/2027): o custo
   * do mês do setor na Base de custos, origem por origem, o administrativo
   * recebido com o percentual, o total e quanto o setor precisa vender para
   * pagá-lo, ao lado do que vendeu no período. No PRO o ponto é "pelas
   * vendas" (orientação de 23/09/2026) e a conta é a mesma do ponto da
   * empresa. O setor administrativo não tem ponto: o custo dele é o que os
   * produtivos recebem no rateio. Só entra o setor com custo ou com venda.
   */
  async bySector(companyId: string, filters: SalesReportFilterDto) {
    const { startDate, endDate } = this.periodDates(filters);
    const [snapshot, charges, results] = await Promise.all([
      this.snapshots.load(companyId),
      this.pricing.chargesOf(companyId),
      this.reports.getSectorResults(companyId, { startDate, endDate }),
    ]);
    const soldBySector = new Map(
      results.sectors.map((sector) => [sector.id, sector.value]),
    );
    const period = periodOf(startDate, endDate);
    const chargesTotal = chargesTotalOf(charges);
    return {
      referenceMonth: snapshot.referenceMonth,
      startDate,
      endDate,
      ...period,
      chargesPercent: Math.round(chargesTotal) / 10,
      isDistributing: snapshot.costs.isDistributing,
      sectors: snapshot.costs.sectors
        .map((sector) => {
          const sold = Math.round(soldBySector.get(sector.id) ?? 0);
          return {
            id: sector.id,
            name: sector.name,
            nature: sector.nature,
            labor: sector.labor,
            assets: sector.assets,
            depreciation: sector.depreciation,
            other: sector.other,
            ownCost: sector.ownCost,
            percentage: sector.percentage,
            receivedCost: sector.receivedCost,
            totalCost: sector.totalCost,
            sold,
            breakEven:
              sector.nature === 'PRODUCTIVE'
                ? breakEvenOf({
                    fixedCost: sector.totalCost ?? 0,
                    charges: chargesTotal,
                    sold,
                    ...period,
                  })
                : null,
          };
        })
        .filter((sector) => (sector.totalCost ?? 0) > 0 || sector.sold > 0),
    };
  }
}
