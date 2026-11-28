import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt.guard';
import { HasAnyPermission } from '../auth/abac/has-any-permission.decorator';
import { HasPermission } from '../auth/abac/has-permission.decorator';
import { PermissionsGuard } from '../auth/abac/permissions.guard';
import { MoneyFields } from '../auth/abac/money-fields.decorator';
import { FeatureGuard } from '../plan/guards/feature.guard';
import { RequiresFeature } from '../plan/decorators/requires-feature.decorator';
import { OffsetMachineDto, OffsetPlanDto } from './offset.dto';
import { OffsetService } from './offset.service';

const Id = new ParseUUIDPipe();
const ASSETS = 'cost:base';
const MONEY = [
  'plateCents',
  'engravingCents',
  'hourCents',
  'paperCents',
  'platesCents',
  'setupCents',
  'runCents',
  'totalCents',
  'suggestedCents',
  'costBaseHourCents',
] as const;

/**
 * A gráfica offset no PRO (área 8 §3.11.1 e §3.11.2): com a Base de custos
 * no plano e o Offset ligado em O que a empresa faz.
 */
@ApiTags('Gráfica offset')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, FeatureGuard)
@RequiresFeature('cost_base')
@Controller()
export class OffsetController {
  constructor(private readonly service: OffsetService) {}

  @Get('offset/machines')
  @MoneyFields(...MONEY)
  @HasAnyPermission(
    { action: 'view', resource: ASSETS },
    { action: 'view', resource: 'product_settings:products' },
  )
  @ApiOperation({ summary: 'As máquinas e a configuração offset de cada uma' })
  machines(@Req() req) {
    return this.service.machines(req.user.companyId);
  }

  @Put('offset/machines/:assetId')
  @MoneyFields(...MONEY)
  @HasPermission('edit', ASSETS)
  @ApiOperation({ summary: 'Grava a máquina offset do patrimônio (OF-7)' })
  save(
    @Req() req,
    @Param('assetId', Id) assetId: string,
    @Body() dto: OffsetMachineDto,
  ) {
    return this.service.saveMachine(req.user.companyId, assetId, dto);
  }

  @Delete('offset/machines/:assetId')
  @MoneyFields(...MONEY)
  @HasPermission('edit', ASSETS)
  @ApiOperation({ summary: 'O patrimônio deixa de ser máquina offset' })
  clear(@Req() req, @Param('assetId', Id) assetId: string) {
    return this.service.saveMachine(req.user.companyId, assetId, null);
  }

  @Post('product/:id/offset-plan')
  @HttpCode(200)
  @MoneyFields(...MONEY)
  @HasAnyPermission(
    { action: 'view', resource: 'product_settings:products' },
    { action: 'create', resource: 'sale:quotation' },
    { action: 'edit', resource: 'sale:quotation' },
  )
  @ApiOperation({
    summary: 'O plano do trabalho offset, com a máquina de menor custo',
  })
  plan(@Req() req, @Param('id', Id) id: string, @Body() dto: OffsetPlanDto) {
    return this.service.plan(req.user.companyId, id, dto);
  }
}
