import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsNumber,
  IsOptional,
  IsUUID,
  Matches,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

/** Teto de complementos por produto. */
export const MAX_COMPLEMENTS = 50;

/** PUT /product/:id/complement: os complementos que o produto oferece. */
export class SaveProductComplementsDto {
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(MAX_COMPLEMENTS, {
    message: 'Um produto oferece até 50 complementos',
  })
  @IsUUID(undefined, { each: true, message: 'Complemento inválido' })
  @ApiProperty({ type: [String], description: 'Na ordem em que aparecem' })
  complementIds: string[];
}

/** Teto de tamanhos de folha na tabela de um complemento. */
export const MAX_FORMATS = 40;

/** O preço de um tamanho de folha: "A4", "A3_PLUS" ou a medida ("330x480"). */
export class FormatPriceDto {
  @Matches(/^(A4|A3|SRA3|A3_PLUS|\d{2,4}x\d{2,4})$/, {
    message: 'Tamanho de folha inválido',
  })
  @ApiProperty({ example: 'A4' })
  format: string;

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
    description: 'Centavos por unidade comercial. Nulo: vale o do cadastro',
  })
  unitPrice?: number | null;
}

/** PUT /product-complement/:id/format-price: a tabela por tamanho, inteira. */
export class SaveFormatPricesDto {
  @IsArray()
  @ArrayMaxSize(MAX_FORMATS)
  @ValidateNested({ each: true })
  @Type(() => FormatPriceDto)
  @ApiProperty({ type: [FormatPriceDto] })
  rows: FormatPriceDto[];
}
