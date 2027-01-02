import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export const RENTAL_DAYS = 'Informe os dias do período, de 1 em diante';
/** Dez anos: acima disso é erro de digitação. */
export const MAX_RENTAL_DAYS = 3660;

/** Os dados do ponto (LC-10): entram na proposta e no contrato. */
export class RentalSpotDto {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  @ApiProperty({ required: false, example: 'Av. Brasil, 1200 - Centro' })
  address?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  @ApiProperty({ required: false, example: 'Sentido centro, lado direito' })
  face?: string;

  @IsOptional()
  @IsBoolean()
  @ApiProperty({ required: false })
  lit?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  @ApiProperty({ required: false, example: '9,00 × 3,00 m' })
  artSize?: string;
}

/** Os dias do período de uma variação (Bissemana = 14). */
export class RentalVariationDaysDto {
  @IsUUID('all', { message: 'Variação não encontrada' })
  @ApiProperty()
  id: string;

  @IsOptional()
  @IsInt({ message: RENTAL_DAYS })
  @Min(1, { message: RENTAL_DAYS })
  @Max(MAX_RENTAL_DAYS, { message: RENTAL_DAYS })
  @ApiProperty({ nullable: true })
  days: number | null;
}

/** PUT /product/:id/rental-settings: só o campo enviado muda. */
export class SaveRentalSettingsDto {
  @IsOptional()
  @IsInt({ message: RENTAL_DAYS })
  @Min(1, { message: RENTAL_DAYS })
  @Max(MAX_RENTAL_DAYS, { message: RENTAL_DAYS })
  @ApiProperty({
    required: false,
    nullable: true,
    description:
      'Os dias do período do produto sem variação; com variações, cada uma tem os seus',
  })
  days?: number | null;

  @IsOptional()
  @IsBoolean()
  @ApiProperty({
    required: false,
    description: 'Bem único: não alugar o mesmo período duas vezes',
  })
  single?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => RentalSpotDto)
  @ApiProperty({
    required: false,
    nullable: true,
    type: RentalSpotDto,
    description: 'Dados do ponto; nulo apaga',
  })
  spot?: RentalSpotDto | null;

  @IsOptional()
  @IsUUID('all', { message: 'Patrimônio não encontrado' })
  @ApiProperty({
    required: false,
    nullable: true,
    description: 'O patrimônio que o produto aluga (PRO); nulo desliga',
  })
  assetId?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => RentalVariationDaysDto)
  @ApiProperty({
    required: false,
    type: [RentalVariationDaysDto],
    description: 'Os dias de cada variação; as que não vêm ficam como estão',
  })
  variations?: RentalVariationDaysDto[];
}

/** POST /product/:id/rental-availability: o período do item, antes de gravar. */
export class RentalAvailabilityDto {
  @IsOptional()
  @IsDateString({}, { message: 'Informe a data de início da locação' })
  @ApiProperty({ required: false, nullable: true, example: '2026-12-01' })
  start?: string | null;

  @IsOptional()
  @IsUUID('all', { message: 'Variação não encontrada' })
  @ApiProperty({ required: false, nullable: true })
  variationId?: string | null;

  /** O item que está sendo editado: sai da conta da reserva */
  @IsOptional()
  @IsUUID('all', { message: 'Item não encontrado' })
  @ApiProperty({ required: false, nullable: true })
  itemId?: string | null;
}
