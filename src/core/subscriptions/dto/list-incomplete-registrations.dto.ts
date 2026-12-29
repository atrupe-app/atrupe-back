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

export class ListIncompleteRegistrationsDto {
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
    description: 'Campo de ordenação',
    enum: ['name', 'updated_at', 'created_at'],
    default: 'created_at',
  })
  @IsOptional()
  @IsIn(['name', 'updated_at', 'created_at'])
  sort?: 'name' | 'updated_at' | 'created_at' = 'created_at';

  @ApiPropertyOptional({
    description: 'Busca por nome, email ou telefone',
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
