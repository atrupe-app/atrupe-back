import {
  Body,
  Controller,
  Delete,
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
import { AbacService } from '../auth/abac/abac.service';
import { SaveContractModelDto } from './contract-model.dto';
import { ContractModelService } from './contract-model.service';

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

/** Os patrimônios para ligar ao produto de locação (PRO, 01/01/2027). */
@ApiTags('Locação: patrimônios')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, FeatureGuard)
@RequiresFeature('cost_base')
@Controller('rental/assets')
export class RentalAssetController {
  constructor(private readonly service: RentalService) {}

  @Get()
  @HasAnyPermission(
    { action: 'view', resource: PRODUCTS },
    { action: 'create', resource: PRODUCTS },
    { action: 'edit', resource: PRODUCTS },
  )
  @ApiOperation({ summary: 'Os patrimônios ativos, só com o nome' })
  list(@Req() req) {
    return this.service.assets(req.user.companyId);
  }
}

/** As locações em andamento (área 14): quem vê as ordens de serviço. */
@ApiTags('Locação: em andamento')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, FeatureGuard)
@RequiresFeature('rental')
@Controller('rental/ongoing')
export class RentalOngoingController {
  constructor(
    private readonly service: RentalService,
    private readonly abac: AbacService,
  ) {}

  @Get()
  @HasPermission('view', 'sale:order')
  @ApiOperation({ summary: 'As locações aprovadas que ainda não terminaram' })
  async list(@Req() req) {
    // O vendedor que não vê as vendas dos outros vê só as dele
    const seesOthers = await this.abac.canAccessOtherSellers(req.user);
    const sellerId =
      !seesOthers && !req.user.isAdmin && req.user.employeeId
        ? req.user.employeeId
        : undefined;
    return this.service.ongoing(req.user.companyId, sellerId);
  }
}

const ModelId = new ParseUUIDPipe({
  exceptionFactory: () =>
    new NotFoundException('Modelo de contrato não encontrado'),
});

const COMPANY = 'company_settings:company';

/** Os modelos do contrato de locação (LC-15): as cláusulas da empresa. */
@ApiTags('Locação: modelos do contrato')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, FeatureGuard)
@RequiresFeature('rental')
@Controller('rental/contract-model')
export class RentalContractModelController {
  constructor(private readonly service: ContractModelService) {}

  // Quem imprime o contrato lê os modelos
  @Get()
  @HasAnyPermission(
    { action: 'view', resource: 'sale:quotation' },
    { action: 'edit', resource: 'sale:quotation' },
    { action: 'edit', resource: COMPANY },
  )
  @ApiOperation({ summary: 'Os modelos de contrato da empresa' })
  list(@Req() req) {
    return this.service.list(req.user.companyId);
  }

  @Post()
  @HasPermission('edit', COMPANY)
  @ApiOperation({ summary: 'Novo modelo de contrato' })
  create(@Req() req, @Body() dto: SaveContractModelDto) {
    return this.service.create(req.user.companyId, dto);
  }

  @Put(':id')
  @HasPermission('edit', COMPANY)
  @ApiOperation({ summary: 'Muda o nome e as cláusulas do modelo' })
  update(
    @Req() req,
    @Param('id', ModelId) id: string,
    @Body() dto: SaveContractModelDto,
  ) {
    return this.service.update(req.user.companyId, id, dto);
  }

  @Delete(':id')
  @HasPermission('edit', COMPANY)
  @ApiOperation({
    summary: 'Exclui o modelo (a empresa fica com pelo menos um)',
  })
  remove(@Req() req, @Param('id', ModelId) id: string) {
    return this.service.remove(req.user.companyId, id);
  }
}
