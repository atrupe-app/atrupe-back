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

  async ofCompany(companyId: string, filters: SalesReportFilterDto) {
    const today = new Date();
    const startDate =
      filters.startDate ?? format(startOfMonth(today), 'yyyy-MM-dd');
    const endDate = filters.endDate ?? format(endOfMonth(today), 'yyyy-MM-dd');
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
}
