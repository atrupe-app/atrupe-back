import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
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
import { SaveRentalSettingsDto } from './rental.dto';
import { RentalService } from './rental.service';

const PRODUCTS = 'product_settings:products';

const ProductId = new ParseUUIDPipe({
  exceptionFactory: () => new NotFoundException('Produto não encontrado'),
});

// Quem lê: o cadastro e o orçamento, que mostra o período e o ponto no item
const READERS = [
  { action: 'view', resource: PRODUCTS },
  { action: 'create', resource: 'sale:quotation' },
  { action: 'edit', resource: 'sale:quotation' },
];

/**
 * A locação do LITE em diante (área 14, 28/11/2026), com o recurso `rental`:
 * o plano libera e a empresa liga em O que a empresa faz.
 */
@ApiTags('Produtos: locação')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, FeatureGuard)
@RequiresFeature('rental')
@Controller('product')
export class RentalController {
  constructor(private readonly service: RentalService) {}

  @Get(':id/rental-settings')
  @HasAnyPermission(...READERS)
  @ApiOperation({ summary: 'A locação do produto: período, bem único, ponto' })
  settings(@Req() req, @Param('id', ProductId) id: string) {
    return this.service.settings(req.user.companyId, id);
  }

  @Put(':id/rental-settings')
  @HasPermission('edit', PRODUCTS)
  @ApiOperation({ summary: 'Grava a locação do produto' })
  save(
    @Req() req,
    @Param('id', ProductId) id: string,
    @Body() dto: SaveRentalSettingsDto,
  ) {
    return this.service.save(req.user.companyId, id, dto);
  }
}
