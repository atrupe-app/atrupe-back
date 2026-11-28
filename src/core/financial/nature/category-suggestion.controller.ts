import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { JwtAuthGuard } from 'src/core/auth/guards/jwt.guard';
import { PermissionsGuard } from 'src/core/auth/abac/permissions.guard';
import { HasAnyPermission } from 'src/core/auth/abac/has-any-permission.decorator';
import { CategorySuggestionService } from './category-suggestion.service';

export class CategorySuggestionDto {
  @IsIn(['payable', 'receivable'])
  type: 'payable' | 'receivable';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string;

  @ApiPropertyOptional({ description: 'O fornecedor (a pagar) ou o cliente' })
  @IsOptional()
  @IsUUID('all')
  partyId?: string;
}

/**
 * A categoria sugerida do lançamento (AF-1, AF-2). Fica antes das rotas com
 * :id do plano de contas. Quem lança ou edita a pagar ou a receber pode ler.
 */
@ApiTags('Plano de contas')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ApiBearerAuth()
@Controller('financial/nature/suggestion')
export class CategorySuggestionController {
  constructor(private readonly service: CategorySuggestionService) {}

  @Get()
  @HasAnyPermission(
    { action: 'create', resource: 'financial:payable' },
    { action: 'edit', resource: 'financial:payable' },
    { action: 'create', resource: 'financial:receivable' },
    { action: 'edit', resource: 'financial:receivable' },
    { action: 'create', resource: 'financial:flow' },
    { action: 'edit', resource: 'financial:flow' },
  )
  @ApiOperation({
    summary: 'A natureza e a categoria sugeridas pelo histórico da empresa',
  })
  suggest(@Req() req, @Query() dto: CategorySuggestionDto) {
    return this.service.suggest(req.user.companyId, dto);
  }
}
