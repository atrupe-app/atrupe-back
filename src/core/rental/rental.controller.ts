import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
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
import { FeatureGuard } from '../plan/guards/feature.guard';
import { RequiresFeature } from '../plan/decorators/requires-feature.decorator';
import { RentalAvailabilityDto, SaveRentalSettingsDto } from './rental.dto';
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

  @Post(':id/rental-availability')
  @HttpCode(200)
  @HasAnyPermission(...READERS)
  @ApiOperation({ summary: 'O período do item e o que já segura o bem' })
  availability(
    @Req() req,
    @Param('id', ProductId) id: string,
    @Body() dto: RentalAvailabilityDto,
  ) {
    return this.service.availability(req.user.companyId, id, dto);
  }
}

const QuotationId = new ParseUUIDPipe({
  exceptionFactory: () => new NotFoundException('Orçamento não encontrado'),
});

const SELLERS = [
  { action: 'create', resource: 'sale:quotation' },
  { action: 'edit', resource: 'sale:quotation' },
];

/** A cobrança mensal da locação no orçamento (LC-12). */
@ApiTags('Orçamento: cobrança mensal da locação')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, FeatureGuard)
@RequiresFeature('rental')
@Controller('rental/quotation')
export class RentalBillingController {
  constructor(private readonly service: RentalService) {}

  @Get(':id/plan')
  @HasAnyPermission(...SELLERS)
  @ApiOperation({ summary: 'A entrada e as parcelas mensais da locação' })
  plan(@Req() req, @Param('id', QuotationId) id: string) {
    return this.service.plan(req.user.companyId, id);
  }

  @Post(':id/plan')
  @HttpCode(200)
  @HasAnyPermission(...SELLERS)
  @ApiOperation({
    summary: 'Grava o plano na condição de pagamento do orçamento',
  })
  apply(@Req() req, @Param('id', QuotationId) id: string) {
    return this.service.applyPlan(req.user.companyId, id);
  }
}
