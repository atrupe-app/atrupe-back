import {
  ArrayMaxSize,
  IsArray,
  IsNumber,
  IsOptional,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import { MAX_TIERS, PriceTierDto } from './price-tier.dto';
import { MAX_VARIATIONS } from './product-variation.dto';

/** Uma linha da tabela: a variação (ou o produto, sem variação). */
export class PriceTableRowDto {
  @IsOptional()
  @IsUUID('all', { message: 'Variação não encontrada' })
  @ApiProperty({
    required: false,
    nullable: true,
    description: 'Sem ela, é a linha do produto sem variações',
  })
  variationId?: string | null;

  @IsOptional()
  @IsNumber(
    { maxDecimalPlaces: 2 },
    {
      message:
        'O preço vai em centavos, com até duas casas de fração de centavo.',
    },
  )
  @Min(0)
  @ApiProperty({
    required: false,
    nullable: true,
    description:
      'O preço da variação, em centavos por unidade comercial. Nulo: vale o do produto. Ausente: não mexe',
  })
  unitPrice?: number | null;

  @IsArray()
  @ArrayMaxSize(MAX_TIERS)
  @ValidateNested({ each: true })
  @Type(() => PriceTierDto)
  @ApiProperty({ type: [PriceTierDto] })
  tiers: PriceTierDto[];
}

/**
 * A tabela de preço por quantidade do produto, inteira (Maicol, 15/12/2026):
 * uma linha por variação, com o preço dela e as faixas. Grava tudo de uma
 * vez, junto com a quantidade mínima.
 */
export class SavePriceTableDto {
  @IsOptional()
  @IsNumber({}, { message: 'Informe a quantidade mínima em número' })
  @Min(0)
  @ApiProperty({
    required: false,
    nullable: true,
    description: 'Na unidade comercial. Nulo ou zero tira. Ausente: não mexe',
  })
  minQuantity?: number | null;

  @IsArray()
  @ArrayMaxSize(MAX_VARIATIONS)
  @ValidateNested({ each: true })
  @Type(() => PriceTableRowDto)
  @ApiProperty({ type: [PriceTableRowDto] })
  rows: PriceTableRowDto[];
}
