import {
  Body,
  Controller,
  Get,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { JwtAuthGuard } from '../../core/auth/guards/jwt.guard';
import { PermissionsGuard } from '../../core/auth/abac/permissions.guard';
import { BlockLevelGuard } from '../../core/auth/guards/block-level.guard';
import { HasAnyPermission } from '../../core/auth/abac/has-any-permission.decorator';
import { HasPermission } from '../../core/auth/abac/has-permission.decorator';
import { ValuesOnly } from '../../core/auth/abac/money-fields.decorator';
import { AbacService } from '../../core/auth/abac/abac.service';
import { SalesGoalService } from './sales-goal.service';
import { SalesGoalFilterDto, UpdateSalesGoalsDto } from './dto/sales-goal.dto';

/**
 * A meta de vendas (Maicol, 01/12/2026): do painel inicial e do relatório
 * de vendas, para quem vê valores. Quem não vê as vendas dos outros recebe
 * só a própria meta. Definir a meta é de quem edita o perfil de vendedor.
 */
@UseGuards(JwtAuthGuard, PermissionsGuard, BlockLevelGuard)
@ValuesOnly()
@Controller('report/sales/goal')
export class SalesGoalController {
  constructor(
    private readonly goals: SalesGoalService,
    private readonly abac: AbacService,
  ) {}

  @Get()
  @HasAnyPermission(
    { action: 'view', resource: 'reports:sales' },
    { action: 'view', resource: 'dashboard:sales' },
    { action: 'view', resource: 'dashboard:quotations' },
  )
  async ofMonth(@Query() filter: SalesGoalFilterDto, @Req() req: Request) {
    const user = (req as any).user;
    const canSeeOthers =
      user?.isAdmin || (await this.abac.canAccessOtherSellers(user));
    const canEdit =
      user?.isAdmin ||
      (await this.abac.hasPermission(
        user,
        'edit',
        'sales_settings:seller_profile',
      ));
    // Sem ver os outros: só a própria. Quem não é colaborador (sem
    // vendedor para fixar) e não vê os outros não recebe a equipe
    const sellerId = canSeeOthers
      ? filter.sellerId
      : (user?.employeeId ?? 'sem-vendedor');
    const result = await this.goals.ofMonth(user?.companyId, {
      month: filter.month,
      sellerId,
    });
    return { ...result, canEdit: !!canEdit };
  }

  @Put()
  @HasPermission('edit', 'sales_settings:seller_profile')
  async update(@Body() dto: UpdateSalesGoalsDto, @Req() req: Request) {
    const user = (req as any).user;
    return this.goals.update(user?.companyId, user?.id, dto);
  }
}
