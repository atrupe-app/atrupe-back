import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt.guard';
import { AbacService } from '../auth/abac/abac.service';
import { HasPermission } from '../auth/abac/has-permission.decorator';
import { PermissionsGuard } from '../auth/abac/permissions.guard';
import { canViewValues } from '../auth/abac/values-visibility.interceptor';
import { FeatureGuard } from '../plan/guards/feature.guard';
import { RequiresFeature } from '../plan/decorators/requires-feature.decorator';
import {
  FromProductFilterDto,
  FromProductIdsDto,
  MoveToMaterialsDto,
} from './dto/from-product.dto';
import { MaterialFromProductService } from './from-product.service';

const PRODUCTS = 'product_settings:products';

/**
 * Separar materiais: o cadastro que a migração trouxe como produto e é
 * material. Inativar produto e cadastrar material pedem a mesma permissão, a
 * de editar produtos; o plano é o da base de custos, como em Materiais.
 */
@ApiTags('Materiais')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, FeatureGuard)
@RequiresFeature('cost_base')
@Controller('material/from-product')
export class MaterialFromProductController {
  constructor(
    private readonly fromProduct: MaterialFromProductService,
    private readonly abacService: AbacService,
  ) {}

  @Get()
  @HasPermission('edit', PRODUCTS)
  @ApiOperation({
    summary: 'Os produtos que podem passar para Materiais, ou os que já foram',
  })
  async list(@Req() req, @Query() filter: FromProductFilterDto) {
    return this.fromProduct.list(req.user.companyId, filter, {
      values: await canViewValues(req, this.abacService),
    });
  }

  @Post()
  @HasPermission('edit', PRODUCTS)
  @ApiOperation({ summary: 'Passa os produtos marcados para Materiais' })
  move(@Req() req, @Body() dto: MoveToMaterialsDto) {
    return this.fromProduct.move(req.user.companyId, dto);
  }

  @Post('undo')
  @HasPermission('edit', PRODUCTS)
  @ApiOperation({ summary: 'Volta os marcados de Materiais para Produtos' })
  undo(@Req() req, @Body() dto: FromProductIdsDto) {
    return this.fromProduct.undo(req.user.companyId, dto.productIds);
  }
}
