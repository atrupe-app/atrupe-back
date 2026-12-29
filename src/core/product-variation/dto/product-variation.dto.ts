import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/** As cores de impressão da variação: frente x verso (gráfica rápida). */
export const PRINT_COLORS = ['4x0', '4x1', '4x4', '1x0', '1x1'];
const PRINT_COLORS_MESSAGE = 'Escolha as cores: 4x0, 4x1, 4x4, 1x0 ou 1x1';
import { Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';

/** Variações por produto, no máximo. */
export const MAX_VARIATIONS = 100;

const CENTS =
  'O preço vai em centavos, com até duas casas de fração de centavo.';
/** O papel da variação (Papéis no LITE, 13/10/2026). */
export const PAPER_OF_COMPANY = 'Escolha um papel da empresa';
/** Os dias do período da locação (área 14). */
export const RENTAL_DAYS = 'Informe os dias do período, de 1 em diante';

export class ProductVariationRowDto {
  @IsOptional()
  @IsUUID()
  @ApiProperty({
    required: false,
    description: 'A variação que já existe; sem id, é uma nova',
  })
  id?: string;

  @IsString({ message: 'Dê um nome para cada variação' })
  @MaxLength(80)
  @ApiProperty({ example: 'M' })
  name: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 }, { message: CENTS })
  @Min(0)
  @ApiProperty({
    required: false,
    nullable: true,
    description:
      'Centavos por unidade comercial; nulo vale o preço do produto. Só é gravado de quem tem values:values:view',
    example: 5200,
  })
  unitPrice?: number | null;

  @IsOptional()
  @IsUUID(undefined, { message: PAPER_OF_COMPANY })
  @ApiProperty({
    required: false,
    nullable: true,
    description:
      'O papel da variação (material da empresa com a forma SHEET); nulo solta, ausente mantém o que estava',
  })
  paperId?: string | null;

  @IsOptional()
  @IsIn(PRINT_COLORS, { message: PRINT_COLORS_MESSAGE })
  @ApiProperty({
    required: false,
    nullable: true,
    enum: PRINT_COLORS,
    description:
      'As cores de impressão da variação; nulo tira, ausente mantém o que estava',
  })
  colors?: string | null;

  @IsOptional()
  @IsInt({ message: RENTAL_DAYS })
  @Min(1, { message: RENTAL_DAYS })
  @Max(3660, { message: RENTAL_DAYS })
  @ApiProperty({
    required: false,
    nullable: true,
    description:
      'Locação: os dias do período desta variação (Bissemana = 14); ausente mantém o que estava',
  })
  rentalDays?: number | null;
}

/** A lista inteira das variações simples (PV-6): nome e preço. */
export class SaveProductVariationsDto {
  @IsArray()
  @ArrayMaxSize(MAX_VARIATIONS)
  @ValidateNested({ each: true })
  @Type(() => ProductVariationRowDto)
  @ApiProperty({ type: [ProductVariationRowDto] })
  variations: ProductVariationRowDto[];
}

/** Renomear a variação ou mudar o preço dela (PV-4). */
export class UpdateProductVariationDto {
  @IsOptional()
  @IsString({ message: 'Dê um nome à variação' })
  @MaxLength(80)
  @ApiProperty({ required: false, example: 'GG' })
  name?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 }, { message: CENTS })
  @Min(0)
  @ApiProperty({
    required: false,
    nullable: true,
    description: 'Nulo volta ao preço do produto',
  })
  unitPrice?: number | null;

  @IsOptional()
  @IsUUID(undefined, { message: PAPER_OF_COMPANY })
  @ApiProperty({
    required: false,
    nullable: true,
    description:
      'O papel da variação (material da empresa com a forma SHEET); nulo solta',
  })
  paperId?: string | null;

  @IsOptional()
  @IsIn(PRINT_COLORS, { message: PRINT_COLORS_MESSAGE })
  @ApiProperty({
    required: false,
    nullable: true,
    enum: PRINT_COLORS,
    description:
      'As cores de impressão da variação; nulo tira, ausente mantém o que estava',
  })
  colors?: string | null;

  @IsOptional()
  @IsInt({ message: RENTAL_DAYS })
  @Min(1, { message: RENTAL_DAYS })
  @Max(3660, { message: RENTAL_DAYS })
  @ApiProperty({
    required: false,
    nullable: true,
    description:
      'Locação: os dias do período desta variação (Bissemana = 14); ausente mantém o que estava',
  })
  rentalDays?: number | null;
}
