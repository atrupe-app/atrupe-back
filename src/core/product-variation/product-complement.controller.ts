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
import {
  PermissionsGuard,
  permissionDenied,
} from '../auth/abac/permissions.guard';
import { FeatureGuard } from '../plan/guards/feature.guard';
import { RequiresFeature } from '../plan/decorators/requires-feature.decorator';
import { MoneyFields } from '../auth/abac/money-fields.decorator';
import { AbacService } from '../auth/abac/abac.service';
import {
  VALUES_PERMISSION,
  canViewValues,
} from '../auth/abac/values-visibility.interceptor';
import {
  SaveFormatPricesDto,
  SaveProductComplementsDto,
} from './dto/product-complement.dto';
import {
  PRODUCT_NOT_FOUND,
  ProductComplementService,
} from './product-complement.service';

const PRODUCTS = 'product_settings:products';

// O id que não é UUID responde como o que não existe
const ProductId = new ParseUUIDPipe({
  exceptionFactory: () => new NotFoundException(PRODUCT_NOT_FOUND),
});

// Quem lê: o cadastro, e o orçamento, que oferece os complementos do item
const READERS = [
  { action: 'view', resource: PRODUCTS },
  { action: 'create', resource: 'sale:quotation' },
  { action: 'edit', resource: 'sale:quotation' },
];

/**
 * Complementos do produto (20/12/2026), do LITE em diante (recurso
 * `product_composition`).
 */
@ApiTags('Produtos: complementos')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, FeatureGuard)
@RequiresFeature('product_composition')
@Controller()
export class ProductComplementController {
  constructor(
    private readonly service: ProductComplementService,
    private readonly abacService: AbacService,
  ) {}

  @Get('product-complement')
  @HasAnyPermission(...READERS)
  @ApiOperation({ summary: 'Todos os complementos da empresa' })
  all(@Req() req) {
    return this.service.all(req.user.companyId);
  }

  @Get('product/:id/complement')
  @HasAnyPermission(...READERS)
  @ApiOperation({ summary: 'Os complementos que o produto oferece' })
  list(@Req() req, @Param('id', ProductId) id: string) {
    return this.service.list(req.user.companyId, id);
  }

  @Put('product/:id/complement')
  @HasPermission('edit', PRODUCTS)
  @ApiOperation({ summary: 'Grava os complementos que o produto oferece' })
  replace(
    @Req() req,
    @Param('id', ProductId) id: string,
    @Body() dto: SaveProductComplementsDto,
  ) {
    return this.service.replace(req.user.companyId, id, dto.complementIds);
  }

  // O preço do complemento por tamanho da folha (Maicol, 23/12/2026)
  @Get('product-complement/:id/format-price')
  @HasPermission('view', PRODUCTS)
  @MoneyFields('unitPrice')
  @ApiOperation({ summary: 'Lê o preço do complemento por tamanho da folha' })
  formatPrices(@Req() req, @Param('id', ProductId) id: string) {
    return this.service.formatPrices(req.user.companyId, id);
  }

  @Put('product-complement/:id/format-price')
  @HasPermission('edit', PRODUCTS)
  @ApiOperation({ summary: 'Grava o preço do complemento por tamanho' })
  async saveFormatPrices(
    @Req() req,
    @Param('id', ProductId) id: string,
    @Body() dto: SaveFormatPricesDto,
  ) {
    // A tabela é preço: quem não vê valores não a grava
    if (!(await canViewValues(req, this.abacService))) {
      throw permissionDenied([VALUES_PERMISSION]);
    }
    return this.service.saveFormatPrices(req.user.companyId, id, dto.rows);
  }
}
