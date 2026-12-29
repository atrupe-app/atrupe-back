import {
  IsOptional,
  IsNumber,
  Min,
  IsIn,
  IsString,
  MaxLength,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ACCOUNT_SORT_VALUES, AccountSort } from '../account-sort';

export class ListTrialCompaniesDto {
  @ApiPropertyOptional({ description: 'Página atual', default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({
    description: 'Número de itens por página',
    default: 10,
    minimum: 1,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  limit?: number = 10;

  @ApiPropertyOptional({
    description: 'Filtrar por status',
    enum: ['ativas', 'inativas', 'descartadas'],
  })
  @IsOptional()
  @IsString()
  @IsIn(['ativas', 'inativas', 'descartadas'])
  status?: string;

  @ApiPropertyOptional({
    description: 'Campo de ordenação',
    enum: ACCOUNT_SORT_VALUES,
    default: 'created_at',
  })
  @IsOptional()
  @IsIn(ACCOUNT_SORT_VALUES)
  sort?: AccountSort = 'created_at';

  @ApiPropertyOptional({
    description: 'Busca por nome da empresa, email ou telefone',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description:
      'Origem do cadastro (fonte da visita mais recente); `sem-origem` lista os que não têm',
    example: 'google',
  })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  origin?: string;
}
