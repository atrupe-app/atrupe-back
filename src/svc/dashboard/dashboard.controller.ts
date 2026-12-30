import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { IsDateString, IsIn, IsOptional, IsString } from 'class-validator';
import { Request } from 'express';
import { JwtAuthGuard } from '../../core/auth/guards/jwt.guard';
import { PermissionsGuard } from '../../core/auth/abac/permissions.guard';
import { BlockLevelGuard } from '../../core/auth/guards/block-level.guard';
import { HasAnyPermission } from '../../core/auth/abac/has-any-permission.decorator';
import {
  MoneyFields,
  ValuesOnly,
} from '../../core/auth/abac/money-fields.decorator';
import { AbacService } from '../../core/auth/abac/abac.service';
import { DashboardService } from './dashboard.service';
import { SuspiciousService, VERDICTS, Verdict } from './suspicious.service';

export class DashboardPeriodDto {
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @IsOptional()
  @IsDateString()
  endDate?: string;
}

export class SuspiciousReviewDto {
  @IsString()
  key: string;

  @IsIn(VERDICTS)
  verdict: Verdict;
}

/**
 * O painel inicial (Maicol, 01/12/2026). Cada bloco é de uma caixinha do
 * grupo Dashboard na tela de cargos; o que é dinheiro pede também "Valores".
 */
@UseGuards(JwtAuthGuard, PermissionsGuard, BlockLevelGuard)
@Controller('dashboard')
export class DashboardController {
  constructor(
    private readonly dashboard: DashboardService,
    private readonly abac: AbacService,
    private readonly suspiciousService: SuspiciousService,
  ) {}

  // As ações a conferir: só o administrador vê e responde (24/12/2026)
  private adminOf(req: Request) {
    const user = (req as any).user;
    if (!user?.isAdmin) {
      throw new ForbiddenException(
        'Só o administrador vê as ações a conferir.',
      );
    }
    return user;
  }

  @Get('suspicious')
  @MoneyFields('amount')
  suspicious(@Req() req: Request) {
    return this.suspiciousService.list(this.adminOf(req).companyId);
  }

  @Post('suspicious/review')
  reviewSuspicious(@Req() req: Request, @Body() dto: SuspiciousReviewDto) {
    const user = this.adminOf(req);
    return this.suspiciousService.review(
      user.companyId,
      { id: user.userId, name: user.name },
      dto.key,
      dto.verdict,
    );
  }

  @Get('finance')
  @ValuesOnly()
  @HasAnyPermission({ action: 'view', resource: 'dashboard:financial' })
  finance(@Query() filter: DashboardPeriodDto, @Req() req: Request) {
    return this.dashboard.finance((req as any).user?.companyId, filter);
  }

  @Get('finance-week')
  @ValuesOnly()
  @HasAnyPermission(
    { action: 'view', resource: 'dashboard:financial_tasks' },
    { action: 'view', resource: 'dashboard:financial' },
  )
  financeWeek(@Req() req: Request) {
    return this.dashboard.financeWeek((req as any).user?.companyId);
  }

  // Sem dinheiro: quantidades, datas e nomes
  @Get('deliveries')
  @HasAnyPermission({ action: 'view', resource: 'dashboard:production' })
  deliveries(@Req() req: Request) {
    return this.dashboard.deliveries((req as any).user?.companyId);
  }

  // Sem dinheiro: só as quantidades
  @Get('attention')
  @HasAnyPermission({ action: 'view', resource: 'dashboard:attention' })
  async attention(@Req() req: Request) {
    const user = (req as any).user;
    const has = (resource: string) =>
      user?.isAdmin ? true : this.abac.hasPermission(user, 'view', resource);
    const [financial, tasks, sales, quotations, production, others] =
      await Promise.all([
        has('dashboard:financial'),
        has('dashboard:financial_tasks'),
        has('dashboard:sales'),
        has('dashboard:quotations'),
        has('dashboard:production'),
        user?.isAdmin ? true : this.abac.canAccessOtherSellers(user),
      ]);
    return this.dashboard.attention(
      user?.companyId,
      {
        finance: !!(financial || tasks),
        sales: !!(sales || quotations),
        production: !!production,
      },
      others ? undefined : (user?.employeeId ?? 'sem-vendedor'),
    );
  }

  @Get('open-quotations')
  @MoneyFields('value')
  @HasAnyPermission(
    { action: 'view', resource: 'dashboard:sales' },
    { action: 'view', resource: 'dashboard:quotations' },
  )
  async openQuotations(@Req() req: Request) {
    const user = (req as any).user;
    const others =
      user?.isAdmin || (await this.abac.canAccessOtherSellers(user));
    return this.dashboard.openQuotations(
      user?.companyId,
      others ? undefined : (user?.employeeId ?? 'sem-vendedor'),
    );
  }
}
