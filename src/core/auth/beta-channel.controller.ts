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
 * A chave do beta por empresa, em Super Admin › Gerenciar contas.
 * Só o administrador do sistema, que não tem empresa no token e por isso
 * entra pelos dois endereços.
 */
@ApiTags('Admin — Beta')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, SystemAdminGuard)
@Controller('admin/beta')
export class BetaChannelController {
  constructor(private readonly service: BetaChannelService) {}

  @Get()
  @ApiOperation({ summary: 'As empresas que estão no beta' })
  list() {
    return this.service.list();
  }

  @Get('companies/:companyId')
  @ApiOperation({ summary: 'Se a empresa está no beta' })
  status(@Param('companyId') companyId: string) {
    return this.service.status(companyId);
  }

  @Put('companies/:companyId')
  @ApiOperation({ summary: 'Liga ou desliga o beta de uma empresa' })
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
