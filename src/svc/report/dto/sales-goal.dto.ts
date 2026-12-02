import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class SalesGoalFilterDto {
  /** AAAA-MM; sem ele, o mês atual */
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'Mês inválido' })
  month?: string;

  @IsOptional()
  @IsString()
  sellerId?: string;
}

export class SalesGoalItemDto {
  @IsString()
  employeeId: string;

  /** Centavos por mês, como as vendas; nulo ou zero volta para a base pelo resultado */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Meta inválida' })
  @Min(0, { message: 'A meta não pode ser negativa' })
  @Max(999_999_999, { message: 'Meta alta demais' })
  value?: number | null;
}

export class UpdateSalesGoalsDto {
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => SalesGoalItemDto)
  goals: SalesGoalItemDto[];
}
