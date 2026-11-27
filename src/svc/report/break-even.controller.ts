import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../../core/auth/guards/jwt.guard';
import { PermissionsGuard } from '../../core/auth/abac/permissions.guard';
import { BlockLevelGuard } from '../../core/auth/guards/block-level.guard';
import { HasAnyPermission } from '../../core/auth/abac/has-any-permission.decorator';
import { ValuesOnly } from '../../core/auth/abac/money-fields.decorator';
import { FeatureGuard } from '../../core/plan/guards/feature.guard';
import { RequiresFeature } from '../../core/plan/decorators/requires-feature.decorator';
import { BreakEvenService } from './break-even.service';
import { SalesReportFilterDto } from './dto/sales-report.dto';

/**
 * O ponto de equilíbrio do relatório de vendas: só no plano com a Base de
 * custos (PRO em diante), para quem vê o relatório de vendas e os valores.
 */
@UseGuards(JwtAuthGuard, PermissionsGuard, BlockLevelGuard, FeatureGuard)
@ValuesOnly()
@RequiresFeature('cost_base')
@Controller('report/sales/break-even')
export class BreakEvenController {
  constructor(private readonly breakEven: BreakEvenService) {}

  @Get()
  @HasAnyPermission({ action: 'view', resource: 'reports:sales' })
  ofCompany(@Query() filters: SalesReportFilterDto, @Req() req: Request) {
    return this.breakEven.ofCompany((req as any).user?.companyId, filters);
  }
}
