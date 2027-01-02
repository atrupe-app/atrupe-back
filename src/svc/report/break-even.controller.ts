import {
  Controller,
  ForbiddenException,
  Get,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../../core/auth/guards/jwt.guard';
import { PermissionsGuard } from '../../core/auth/abac/permissions.guard';
import { BlockLevelGuard } from '../../core/auth/guards/block-level.guard';
import { HasAnyPermission } from '../../core/auth/abac/has-any-permission.decorator';
import { ValuesOnly } from '../../core/auth/abac/money-fields.decorator';
import { FeatureGuard } from '../../core/plan/guards/feature.guard';
import { RequiresFeature } from '../../core/plan/decorators/requires-feature.decorator';
import { AbacService } from '../../core/auth/abac/abac.service';
import { BreakEvenService } from './break-even.service';
import { RentalResultService } from './rental-result.service';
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
  constructor(
    private readonly breakEven: BreakEvenService,
    private readonly abac: AbacService,
  ) {}

  // O ponto é da empresa inteira e mostra o custo da Base de custos: o
  // vendedor que só vê as próprias vendas, ou quem não vê a Base de custos,
  // não o recebe
  private async assertAllowed(user: any) {
    const allowed =
      user?.isAdmin ||
      ((await this.abac.canAccessOtherSellers(user)) &&
        (await this.abac.hasPermission(user, 'view', 'cost:base')));
    if (!allowed) {
      throw new ForbiddenException(
        'O ponto de equilíbrio é de quem vê as vendas de todos e a Base de custos',
      );
    }
  }

  @Get()
  @HasAnyPermission({ action: 'view', resource: 'reports:sales' })
  async ofCompany(@Query() filters: SalesReportFilterDto, @Req() req: Request) {
    const user = (req as any).user;
    await this.assertAllowed(user);
    return this.breakEven.ofCompany(user?.companyId, filters);
  }

  /** O custo e o ponto de equilíbrio de cada setor, no Resultado por setor. */
  @Get('sectors')
  @HasAnyPermission({ action: 'view', resource: 'reports:sector_result' })
  async bySector(@Query() filters: SalesReportFilterDto, @Req() req: Request) {
    const user = (req as any).user;
    await this.assertAllowed(user);
    return this.breakEven.bySector(user?.companyId, filters);
  }
}

/**
 * O resultado da locação por painel (PRO, 01/01/2027): segue a permissão do
 * Resultado por setor e mostra o custo do patrimônio, da Base de custos.
 */
@UseGuards(JwtAuthGuard, PermissionsGuard, BlockLevelGuard, FeatureGuard)
@ValuesOnly()
@RequiresFeature('cost_base')
@Controller('report/rental-results')
export class RentalResultController {
  constructor(
    private readonly results: RentalResultService,
    private readonly abac: AbacService,
  ) {}

  @Get()
  @HasAnyPermission({ action: 'view', resource: 'reports:sector_result' })
  async byAsset(@Query() filters: SalesReportFilterDto, @Req() req: Request) {
    const user = (req as any).user;
    const allowed =
      user?.isAdmin ||
      ((await this.abac.canAccessOtherSellers(user)) &&
        (await this.abac.hasPermission(user, 'view', 'cost:base')));
    if (!allowed) {
      throw new ForbiddenException(
        'O resultado da locação é de quem vê as vendas de todos e a Base de custos',
      );
    }
    return this.results.byAsset(user?.companyId, filters);
  }
}
