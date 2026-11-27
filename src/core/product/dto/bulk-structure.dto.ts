import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsUUID,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

/**
 * O tipo de vários produtos de uma vez (Maicol, 27/11/2026): quem sobe para o
 * LITE marca os produtos de gráfica sem abrir um por um. Só Padrão e Gráfica:
 * o terceirizado pede fornecedor e custo, produto a produto.
 */
export class BulkStructureDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  @ApiProperty({ type: [String] })
  productIds: string[];

  @IsIn(['STANDARD', 'SHEET'])
  @ApiProperty({ enum: ['STANDARD', 'SHEET'] })
  structure: 'STANDARD' | 'SHEET';
}
