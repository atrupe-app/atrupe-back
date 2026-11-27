import {
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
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

  // O padrão da gráfica (antes era do setor): nulo volta ao padrão do sistema
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsNumber()
  @Min(0)
  @Max(20)
  @ApiPropertyOptional({
    description: 'Sangria padrão por lado, em mm (nulo = 2 mm)',
    nullable: true,
  })
  printBleedMm?: number | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsInt()
  @Min(0)
  @Max(10000)
  @ApiPropertyOptional({
    description: 'Folhas de acerto por trabalho (nulo = nenhuma)',
    nullable: true,
  })
  printSetupSheets?: number | null;
}
