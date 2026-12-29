import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

/**
 * Inativar o setor escolhendo o destino de cada material e produto dele
 * (Maicol, 29/12/2026): sem `sectorId` o item é inativado junto; com
 * `sectorId` ele muda para esse setor e continua ativo.
 */
export class InactivateSectorMaterialDto {
  @IsString()
  @MaxLength(64)
  id: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  @ApiProperty({
    description: 'O setor que recebe o material',
    required: false,
  })
  sectorId?: string;
}

export class InactivateSectorProductDto {
  @IsString()
  @MaxLength(64)
  id: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  @ApiProperty({ description: 'O setor que recebe o produto', required: false })
  sectorId?: string;

  // O produto que muda de setor entra num grupo do setor novo: um que já
  // existe (`categoryId`) ou um criado na hora (`newGroup`)
  @IsOptional()
  @IsString()
  @MaxLength(64)
  categoryId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  newGroup?: string;
}

export class InactivateSectorDto {
  @IsArray()
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => InactivateSectorMaterialDto)
  @ApiProperty({ type: [InactivateSectorMaterialDto] })
  materials: InactivateSectorMaterialDto[];

  @IsArray()
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => InactivateSectorProductDto)
  @ApiProperty({ type: [InactivateSectorProductDto] })
  products: InactivateSectorProductDto[];
}
