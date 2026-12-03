import {
  Body,
  Controller,
  Get,
  Param,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';
import { JwtAuthGuard } from './guards/jwt.guard';
import { SystemAdminGuard } from './guards/system-admin.guard';
import { BetaChannelService } from './beta-channel.service';

export class SetBetaCompanyDto {
  @ApiProperty({ description: 'true põe a empresa no beta; false a tira' })
  @IsBoolean()
  enabled: boolean;
}

/**
 * A chave da versão beta por empresa, em Super Admin › Gerenciar contas.
 * Só o administrador do sistema, que não tem empresa no token e por isso
 * entra nas duas versões.
 */
@ApiTags('Admin — Versão beta')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, SystemAdminGuard)
@Controller('admin/beta')
export class BetaChannelController {
  constructor(private readonly service: BetaChannelService) {}

  @Get()
  @ApiOperation({ summary: 'As empresas que usam a versão beta' })
  list() {
    return this.service.list();
  }

  @Get('companies/:companyId')
  @ApiOperation({ summary: 'Se a empresa usa a versão beta' })
  status(@Param('companyId') companyId: string) {
    return this.service.status(companyId);
  }

  @Put('companies/:companyId')
  @ApiOperation({ summary: 'Põe ou tira a empresa da versão beta' })
  setCompany(
    @Param('companyId') companyId: string,
    @Body() dto: SetBetaCompanyDto,
    @Req() req,
  ) {
    return this.service.setCompany(
      companyId,
      dto.enabled,
      req.user?.userId ?? null,
    );
  }
}
