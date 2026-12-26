import { HasAnyPermission } from 'src/core/auth/abac/has-any-permission.decorator';
import { HasPermission } from 'src/core/auth/abac/has-permission.decorator';
import { PermissionsGuard } from 'src/core/auth/abac/permissions.guard';
import {
  Controller,
  Get,
  Body,
  Patch,
  Post,
  Put,
  Param,
  Delete,
  UseGuards,
  Req,
  Query,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import {
  ProductionStageService,
  SectorViewer,
  StageActor,
} from './production-stage.service';
import { UpdateProductionStageDto } from './dto/update-production-stage.dto';
import { JwtAuthGuard } from 'src/core/auth/guards/jwt.guard';
import { FeatureGuard } from 'src/core/plan/guards/feature.guard';
import { RequiresFeature } from 'src/core/plan/decorators/requires-feature.decorator';
import {
  UpdateItemStageDto,
  FinishAllStagesDto,
  AddScheduleStageDto,
  WorkListQueryDto,
  SectorAccessDto,
  ProductionManagerDto,
} from './dto/item-stage.dto';

const RESOURCE = 'production-stage';

// Quem concluiu fica gravado na etapa do item (§4.16). O req.user do
// JwtStrategy não traz o nome: o serviço o busca pelo userId ao concluir
const actorOf = (req: any): StageActor => ({
  userId: req.user?.userId ?? null,
});

// Quem pede, para o acesso por setor (26/12/2026)
const viewerOf = (req: any): SectorViewer => ({
  companyId: req.user.companyId,
  userId: req.user?.userId ?? null,
  role: req.user?.role ?? null,
  isAdmin: !!req.user?.isAdmin,
  isSystemAdmin: !!req.user?.isSystemAdmin,
});

@ApiTags('Estágios de produção - Agenda de entrega')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ApiBearerAuth()
@Controller(`sale/${RESOURCE}`)
export class ProductionStageController {
  constructor(
    private readonly productionStageService: ProductionStageService,
  ) {}

  // @Post()
  // @ApiOperation({ summary: 'Criar um estágio de produção' })
  // @ApiResponse({ status: 201, description: 'Estágio criado com sucesso.' })
  // create(@Body() createProductionStageDto: CreateProductionStageDto) {
  //   return this.productionStageService.create(createProductionStageDto);
  // }

  @Get()
  @HasPermission('view', 'production:delivery_schedule')
  @ApiOperation({ summary: 'Listar todos os estágios de produção' })
  findAll(@Req() req) {
    return this.productionStageService.findAll(req.user.companyId);
  }

  // A lista de trabalhos do LITE (área 9 §4.16): antes de ':id'
  @Get('work-list')
  @HasPermission('view', 'production:delivery_schedule')
  @UseGuards(FeatureGuard)
  @RequiresFeature('delivery_production_stages')
  @ApiOperation({ summary: 'Os trabalhos dos setores (lista do LITE)' })
  workList(@Req() req, @Query() query: WorkListQueryDto) {
    return this.productionStageService.workList(
      req.user.companyId,
      query,
      viewerOf(req),
    );
  }

  // O gerenciador simplificado do LITE (26/12/2026): quem acessa cada setor
  // e quem é gerente de produção. Antes de ':id'
  @Get('access')
  @HasPermission('view', 'company_settings:sectors')
  @UseGuards(FeatureGuard)
  @RequiresFeature('delivery_production_stages')
  @ApiOperation({ summary: 'Quem acessa cada setor na lista de trabalhos' })
  accessConfig(@Req() req) {
    return this.productionStageService.accessConfig(req.user.companyId);
  }

  @Put('access/sector/:sectorId')
  @HasPermission('edit', 'company_settings:sectors')
  @UseGuards(FeatureGuard)
  @RequiresFeature('delivery_production_stages')
  @ApiOperation({ summary: 'Grava quem acessa o setor' })
  setSectorAccess(
    @Req() req,
    @Param('sectorId') sectorId: string,
    @Body() dto: SectorAccessDto,
  ) {
    return this.productionStageService.setSectorAccess(
      req.user.companyId,
      sectorId,
      dto.employeeIds,
    );
  }

  @Put('access/manager/:employeeId')
  @HasPermission('edit', 'company_settings:sectors')
  @UseGuards(FeatureGuard)
  @RequiresFeature('delivery_production_stages')
  @ApiOperation({ summary: 'Marca ou desmarca o gerente de produção' })
  setProductionManager(
    @Req() req,
    @Param('employeeId') employeeId: string,
    @Body() dto: ProductionManagerDto,
  ) {
    return this.productionStageService.setProductionManager(
      req.user.companyId,
      employeeId,
      dto.manager,
    );
  }

  @Get('item/:id/history')
  @HasPermission('view', 'production:delivery_schedule')
  @ApiOperation({ summary: 'O histórico das ações na etapa do item' })
  itemHistory(@Req() req, @Param('id') id: string) {
    return this.productionStageService.itemHistory(id, req.user.companyId);
  }

  @Get(':id')
  @HasPermission('view', 'production:delivery_schedule')
  @ApiOperation({ summary: 'Buscar um estágio de produção pelo ID' })
  findOne(@Req() req, @Param('id') id: string) {
    return this.productionStageService.findOne(id, req.user.companyId);
  }

  @Patch(':id')
  @HasPermission('edit', 'production:delivery_schedule')
  // Mudar o status das etapas na agenda é recurso de plano.
  @UseGuards(FeatureGuard)
  @RequiresFeature('delivery_stage_status_change')
  @ApiOperation({ summary: 'Atualizar um estágio de produção' })
  update(
    @Req() req,
    @Param('id') id: string,
    @Body() updateProductionStageDto: UpdateProductionStageDto,
  ) {
    return this.productionStageService.update(
      id,
      updateProductionStageDto,
      req.user.companyId,
      actorOf(req),
    );
  }

  @Patch('item/:id')
  @HasPermission('edit', 'production:delivery_schedule')
  @UseGuards(FeatureGuard)
  @RequiresFeature('delivery_stage_status_change')
  @ApiOperation({
    summary: 'Trocar o estado da etapa de um item na agenda (§4.7)',
  })
  updateItem(
    @Req() req,
    @Param('id') id: string,
    @Body() dto: UpdateItemStageDto,
  ) {
    return this.productionStageService.updateItem(
      id,
      dto,
      req.user.companyId,
      actorOf(req),
      viewerOf(req),
    );
  }

  // Concluir tudo de uma vez (gerencial, §4.7): chave própria no cargo
  @Post('finish-all')
  @HasPermission('edit', 'production:delivery_schedule_finish_all')
  @UseGuards(FeatureGuard)
  @RequiresFeature('delivery_stage_status_change')
  @ApiOperation({
    summary: 'Finalizar todas as etapas das agendas escolhidas',
  })
  finishAll(@Req() req, @Body() dto: FinishAllStagesDto) {
    return this.productionStageService.finishAll(
      dto.scheduleIds,
      req.user.companyId,
      actorOf(req),
    );
  }

  // O ícone livre acrescentado no pedido (área 9 §4.16)
  @Post('schedule/:id/stage')
  @HasPermission('edit', 'production:delivery_schedule')
  @UseGuards(FeatureGuard)
  @RequiresFeature('delivery_stage_status_change')
  @ApiOperation({ summary: 'Acrescentar um setor ao fluxo do pedido' })
  addToSchedule(
    @Req() req,
    @Param('id') id: string,
    @Body() dto: AddScheduleStageDto,
  ) {
    return this.productionStageService.addToSchedule(
      id,
      dto.stageId,
      req.user.companyId,
    );
  }

  @Get('schedule/:id')
  @HasPermission('edit', 'production:delivery_schedule')
  // Mudar o status das etapas na agenda é recurso de plano.
  @UseGuards(FeatureGuard)
  @RequiresFeature('delivery_stage_status_change')
  @ApiOperation({ summary: 'Atualizar um estágio de produção' })
  async updateSchedule(@Req() req, @Param('id') id: string) {
    return await this.productionStageService.updateScheduleOfCompany(
      id,
      req.user.companyId,
    );
  }

  @Delete(':id')
  @HasAnyPermission(
    { action: 'edit', resource: 'production:delivery_schedule' },
    { action: 'delete', resource: 'production:delivery_schedule' },
  )
  // Tirar o ícone do pedido (§4.16): a permissão já recusa, fora do modo
  // observar da classe
  // Mudar o status das etapas na agenda é recurso de plano.
  @UseGuards(FeatureGuard)
  @RequiresFeature('delivery_stage_status_change')
  @ApiOperation({ summary: 'Excluir um estágio de produção' })
  remove(@Req() req, @Param('id') id: string) {
    return this.productionStageService.remove(id, req.user.companyId);
  }
}
