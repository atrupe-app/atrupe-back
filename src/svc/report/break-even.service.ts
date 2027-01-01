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
   * empresa, mas contra o que o setor cobrou pelo próprio trabalho (máquina
   * e mão de obra): o material e o terceirizado são custo variável da venda
   * e saem à parte, como no legado ("os equipamentos e custos do setor nem
   * sempre se pagam", Maicol, 01/01/2027). O setor administrativo não tem ponto: o custo dele é o que os
   * produtivos recebem no rateio. Só entra o setor com custo ou com venda.
   */
  async bySector(companyId: string, filters: SalesReportFilterDto) {
    const { startDate, endDate } = this.periodDates(filters);
    const [snapshot, charges, results] = await Promise.all([
      this.snapshots.load(companyId),
      this.pricing.chargesOf(companyId),
      this.reports.getSectorResults(
        companyId,
        { startDate, endDate },
        { withCost: true },
      ),
    ]);
    const salesBySector = new Map(
      results.sectors.map((sector) => [sector.id, sector]),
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
      // A empresa inteira, para o par de barras "despesas e receitas" no
      // formato do legado (Vendas × Empresa, legado-vivasign-relatorios.md
      // §2; Maicol, 01/01/2027): o custo do mês da Base de custos (produtivo
      // + administrativo, o mesmo do ponto da empresa), tudo o que foi
      // vendido no período e o custo do material e do terceirizado gravado
      // nessas vendas. Inclui a venda sem setor, que não está nas linhas
      company: {
        fixedCost: summaryOf(snapshot.costs).total,
        sold: Math.round(results.generalTotal),
        materialCost: Math.round(results.generalMaterial?.cost ?? 0),
        outsourcedCost: Math.round(results.generalOutsourced?.cost ?? 0),
      },
      sectors: snapshot.costs.sectors
        .map((sector) => {
          const sales = salesBySector.get(sector.id);
          const none = { value: 0, cost: 0 };
          const work = sales?.work ?? none;
          // O que o setor cobrou pelo próprio trabalho: é o que paga o
          // equipamento e o custo do setor. O material e o terceirizado
          // são custo variável da venda e ficam à parte
          const sold = work.value;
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
            work,
            material: sales?.material ?? none,
            outsourced: sales?.outsourced ?? none,
            soldTotal: Math.round(sales?.value ?? 0),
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
        .filter(
          (sector) => (sector.totalCost ?? 0) > 0 || sector.soldTotal > 0,
        ),
    };
  }
}
