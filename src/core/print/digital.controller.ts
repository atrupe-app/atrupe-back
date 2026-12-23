import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt.guard';
import { HasAnyPermission } from '../auth/abac/has-any-permission.decorator';
import { HasPermission } from '../auth/abac/has-permission.decorator';
import { PermissionsGuard } from '../auth/abac/permissions.guard';
import { FeatureGuard } from '../plan/guards/feature.guard';
import { RequiresFeature } from '../plan/decorators/requires-feature.decorator';
import { DigitalMachineDto, PieceSizeDto } from './digital.dto';
import { DigitalPrintService } from './digital.service';

const Id = new ParseUUIDPipe();
const ASSETS = 'cost:base';
const PRODUCTS = 'product_settings:products';

/**
 * A impressora digital da gráfica rápida no PRO (18/12/2026): a configuração
 * fica no patrimônio, e o produto lê dela as cores e os papéis.
 */
@ApiTags('Gráfica rápida: impressora digital')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, FeatureGuard)
@RequiresFeature('cost_base')
@Controller()
export class DigitalPrintController {
  constructor(private readonly service: DigitalPrintService) {}

  @Get('digital/machines')
  @HasAnyPermission(
    { action: 'view', resource: ASSETS },
    { action: 'view', resource: PRODUCTS },
  )
  @ApiOperation({ summary: 'As máquinas e a impressora digital de cada uma' })
  machines(@Req() req) {
    return this.service.machines(req.user.companyId);
  }

  @Put('digital/machines/:assetId')
  @HasPermission('edit', ASSETS)
  @ApiOperation({ summary: 'Grava a impressora digital do patrimônio' })
  save(
    @Req() req,
    @Param('assetId', Id) assetId: string,
    @Body() dto: DigitalMachineDto,
  ) {
    return this.service.saveMachine(req.user.companyId, assetId, dto);
  }

  @Delete('digital/machines/:assetId')
  @HasPermission('edit', ASSETS)
  @ApiOperation({ summary: 'O patrimônio deixa de ser impressora digital' })
  clear(@Req() req, @Param('assetId', Id) assetId: string) {
    return this.service.saveMachine(req.user.companyId, assetId, null);
  }

  @Get('product/:id/digital-print')
  @HasPermission('view', PRODUCTS)
  @ApiOperation({
    summary: 'As cores e os papéis que a impressora do produto oferece',
  })
  forProduct(@Req() req, @Param('id', Id) id: string) {
    return this.service.forProduct(req.user.companyId, id);
  }

  @Patch('product/:id/digital-print/size')
  @HasPermission('edit', PRODUCTS)
  @ApiOperation({ summary: 'Grava o tamanho final da peça do impresso' })
  savePieceSize(
    @Req() req,
    @Param('id', Id) id: string,
    @Body() dto: PieceSizeDto,
  ) {
    return this.service.savePieceSize(req.user.companyId, id, dto);
  }
}
