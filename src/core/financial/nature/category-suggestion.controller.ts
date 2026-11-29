import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { JwtAuthGuard } from 'src/core/auth/guards/jwt.guard';
import { PermissionsGuard } from 'src/core/auth/abac/permissions.guard';
import { HasAnyPermission } from 'src/core/auth/abac/has-any-permission.decorator';
import { AbacService } from 'src/core/auth/abac/abac.service';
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

export class ApplyCategoryItemDto {
  @IsIn(['payable', 'receivable'])
  type: 'payable' | 'receivable';

  @IsUUID('all')
  id: string;

  @IsUUID('all')
  natureId: string;

  @IsOptional()
  @IsUUID('all')
  subCategoryId?: string | null;
}

export class ApplyCategoriesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ApplyCategoryItemDto)
  items: ApplyCategoryItemDto[];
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
  constructor(
    private readonly service: CategorySuggestionService,
    private readonly abac: AbacService,
  ) {}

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

  // Os lançamentos sem categoria, com a sugestão de cada um (AF-4)
  @Get('uncategorized')
  @HasAnyPermission(
    { action: 'edit', resource: 'financial:payable' },
    { action: 'edit', resource: 'financial:receivable' },
    { action: 'edit', resource: 'financial:flow' },
  )
  @ApiOperation({ summary: 'Os lançamentos sem natureza, com a sugestão' })
  uncategorized(@Req() req) {
    return this.service.uncategorized(req.user.companyId);
  }

  @Post('apply')
  @HasAnyPermission(
    { action: 'edit', resource: 'financial:payable' },
    { action: 'edit', resource: 'financial:receivable' },
    { action: 'edit', resource: 'financial:flow' },
  )
  @ApiOperation({ summary: 'Grava a categoria de vários lançamentos' })
  async apply(@Req() req, @Body() dto: ApplyCategoriesDto) {
    // Cada lançamento pela permissão do tipo dele: quem só edita as contas a
    // pagar não grava a categoria de uma conta a receber
    const canFlow = await this.abac.hasPermission(
      req.user,
      'edit',
      'financial:flow',
    );
    const can = {
      payable:
        canFlow ||
        (await this.abac.hasPermission(req.user, 'edit', 'financial:payable')),
      receivable:
        canFlow ||
        (await this.abac.hasPermission(
          req.user,
          'edit',
          'financial:receivable',
        )),
    };
    return this.service.applyMany(
      req.user.companyId,
      dto.items.filter((item) => can[item.type]),
    );
  }
}
