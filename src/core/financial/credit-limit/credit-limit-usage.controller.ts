import { Body, Controller, Get, Patch, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/guards/jwt.guard';
import { PermissionsGuard } from '../../auth/abac/permissions.guard';
import { HasPermission } from '../../auth/abac/has-permission.decorator';
import { CreditLimitUsageService } from './credit-limit-usage.service';

export class CreditLimitUsageDto {
  @IsBoolean()
  @ApiProperty({ example: true })
  enabled: boolean;
}

/** A chave "Usar limite de crédito" (22/12/2026), como a da frente de caixa. */
@ApiTags('Limite de Credito')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ApiBearerAuth()
@Controller('financial/credit-limit-usage')
export class CreditLimitUsageController {
  constructor(private readonly usage: CreditLimitUsageService) {}

  @Get()
  @ApiOperation({
    summary: 'Se o plano tem o limite de crédito e se está ligado',
  })
  get(@Req() req) {
    return this.usage.get(req.user.companyId);
  }

  @Patch()
  @HasPermission('edit', 'financial_settings:credit_limits')
  @ApiOperation({ summary: 'Liga ou desliga o limite de crédito na empresa' })
  set(@Req() req, @Body() dto: CreditLimitUsageDto) {
    return this.usage.set(req.user.companyId, dto.enabled);
  }
}
