import { Body, Controller, Get, Patch, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../auth/guards/jwt.guard';
import { PermissionsGuard } from '../../auth/abac/permissions.guard';
import { HasPermission } from '../../auth/abac/has-permission.decorator';
import { PdvUsageService } from './pdv-usage.service';

export class CashFrontUsageDto {
  @IsBoolean()
  @ApiProperty({ example: true })
  enabled: boolean;
}

/**
 * A chave "Usar frente de caixa" (11/12/2026). Fora do PdvController porque
 * aquele exige o recurso, e o recurso só vale com a chave ligada.
 */
@ApiTags('Frente de caixa')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ApiBearerAuth()
@Controller('financial/pdv-usage')
export class PdvUsageController {
  constructor(private readonly usage: PdvUsageService) {}

  @Get()
  @HasPermission('view', 'financial:pdv_settings')
  @ApiOperation({
    summary: 'Se o plano tem a frente de caixa e se está ligada',
  })
  get(@Req() req) {
    return this.usage.get(req.user.companyId);
  }

  @Patch()
  @HasPermission('edit', 'financial:pdv_settings')
  @ApiOperation({ summary: 'Liga ou desliga a frente de caixa na empresa' })
  set(@Req() req, @Body() dto: CashFrontUsageDto) {
    return this.usage.set(req.user.companyId, dto.enabled);
  }
}
