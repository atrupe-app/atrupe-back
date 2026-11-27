import { IsBoolean, IsOptional } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

/**
 * O que a empresa faz (Maicol, 27/11/2026): gráfica e locação são ligadas
 * aqui, fora dos setores. Só o campo enviado muda.
 */
export class BusinessLinesDto {
  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({ description: 'Gráfica rápida (impressão em folha)' })
  worksWithQuickPrint?: boolean;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({ description: 'Gráfica offset' })
  worksWithOffset?: boolean;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional({ description: 'Locação' })
  worksWithRental?: boolean;
}
