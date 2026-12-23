import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsUUID,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import { MATERIAL_PAGE_LIMIT, toBoolean } from './material-filter.dto';

/** Quantos produtos vão de uma vez; a tela divide a seleção maior. */
export const FROM_PRODUCT_BATCH = 500;

export class FromProductFilterDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @ApiProperty({ required: false, default: 1 })
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @ApiProperty({
    required: false,
    default: MATERIAL_PAGE_LIMIT,
    description: `Acima de ${MATERIAL_PAGE_LIMIT} vale ${MATERIAL_PAGE_LIMIT}`,
  })
  limit?: number;

  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  @ApiProperty({
    required: false,
    default: false,
    description:
      'Os que já passaram: produto inativo com material ativo de mesmo nome e unidade',
  })
  separated?: boolean;
}

export class FromProductIdsDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Marque pelo menos um produto' })
  @ArrayMaxSize(FROM_PRODUCT_BATCH)
  @IsUUID('all', { each: true })
  @ApiProperty({ type: [String] })
  productIds: string[];
}

export class MoveToMaterialsDto extends FromProductIdsDto {
  @IsOptional()
  @IsBoolean()
  @ApiProperty({
    required: false,
    default: false,
    description: 'O material também é vendido direto, na busca do orçamento',
  })
  directSale?: boolean;
}
