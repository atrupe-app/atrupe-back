import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsNumber,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';

/** Maior lado de uma peça impressa, em mm. */
export const MAX_PIECE_MM = 5000;

/**
 * PUT /product/:id/digital-print/size: o tamanho final da peça do impresso,
 * em mm (19/12/2026). Os dois em branco: a peça é a folha inteira.
 */
export class PieceSizeDto {
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 }, { message: 'Informe a largura em mm' })
  @Min(1, { message: 'Informe a largura em mm' })
  @Max(MAX_PIECE_MM, { message: 'A largura passa do limite de 5.000 mm' })
  @ApiProperty({ required: false, nullable: true })
  width?: number | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 1 }, { message: 'Informe a altura em mm' })
  @Min(1, { message: 'Informe a altura em mm' })
  @Max(MAX_PIECE_MM, { message: 'A altura passa do limite de 5.000 mm' })
  @ApiProperty({ required: false, nullable: true })
  height?: number | null;
}

/**
 * PUT /digital/machines/:assetId: a impressora digital do patrimônio
 * (gráfica rápida no PRO, 18/12/2026).
 */
export class DigitalMachineDto {
  @IsOptional()
  @IsUUID(undefined, { message: 'Escolha a configuração do print colorido' })
  @ApiProperty({
    required: false,
    nullable: true,
    description: 'A configuração produtiva que é o print colorido',
  })
  colorSetupId?: string | null;

  @IsOptional()
  @IsUUID(undefined, { message: 'Escolha a configuração do print preto' })
  @ApiProperty({
    required: false,
    nullable: true,
    description: 'A configuração produtiva que é o print preto',
  })
  blackSetupId?: string | null;

  // Os papéis saíram da máquina (20/12/2026): a tela antiga ainda manda a
  // lista, que é aceita e não é gravada
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ApiProperty({ required: false, type: [String], deprecated: true })
  paperIds?: string[];
}
