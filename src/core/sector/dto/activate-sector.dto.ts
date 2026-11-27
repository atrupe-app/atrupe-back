import { ArrayMaxSize, IsArray, IsString, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

/**
 * A primeira ativação do setor (Maicol, 27/11/2026): os códigos dos produtos
 * de fábrica que a empresa quer no setor. Lista vazia ativa sem produtos.
 */
export class ActivateSectorDto {
  @IsArray()
  @ArrayMaxSize(300)
  @IsString({ each: true })
  @MaxLength(20, { each: true })
  @ApiProperty({ type: [String], example: ['LOIMP', 'BANER'] })
  codes: string[];
}
