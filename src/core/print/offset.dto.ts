import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';

const SIZE = 'Informe a medida em milímetros';

/** PUT /offset/machines/:assetId: a máquina offset do patrimônio (OF-7). */
export class OffsetMachineDto {
  @IsNumber({}, { message: SIZE })
  @Min(1, { message: SIZE })
  @Max(5000, { message: SIZE })
  @ApiProperty({ description: 'Formato máximo da folha, largura (mm)' })
  maxWidth: number;

  @IsNumber({}, { message: SIZE })
  @Min(1, { message: SIZE })
  @Max(5000, { message: SIZE })
  @ApiProperty()
  maxHeight: number;

  @IsNumber({}, { message: SIZE })
  @Min(0)
  @Max(5000, { message: SIZE })
  @ApiProperty({ description: 'Formato mínimo da folha, largura (mm)' })
  minWidth: number;

  @IsNumber({}, { message: SIZE })
  @Min(0)
  @Max(5000, { message: SIZE })
  @ApiProperty()
  minHeight: number;

  @IsNumber()
  @Min(0)
  @Max(100)
  @ApiProperty({ description: 'Margem de pinça (mm)' })
  gripperMm: number;

  @IsInt()
  @Min(1)
  @Max(12)
  @ApiProperty({ description: 'Torres: cores por passada' })
  towers: number;

  @IsBoolean()
  @ApiProperty({ description: 'Aceita tira e retira' })
  workAndTurn: boolean;

  @IsInt()
  @Min(0)
  @Max(5000)
  @ApiProperty({ description: 'Folhas de acerto por chapa' })
  makereadySheetsPerPlate: number;

  @IsNumber()
  @Min(0)
  @Max(600)
  @ApiProperty({ description: 'Preparo por chapa, em minutos' })
  setupMinutesPerPlate: number;

  @IsInt()
  @Min(1)
  @Max(100000)
  @ApiProperty({ description: 'Folhas por hora, por passada' })
  sheetsPerHour: number;

  @IsInt()
  @Min(0)
  @ApiProperty({ description: 'A chapa, em centavos' })
  plateCents: number;

  @IsInt()
  @Min(0)
  @ApiProperty({ description: 'A gravação da chapa, em centavos' })
  engravingCents: number;

  @IsInt()
  @Min(0)
  @ApiProperty({ description: 'O custo-hora da máquina, em centavos' })
  hourCents: number;
}

/** POST /product/:id/offset-plan: o trabalho, como o vendedor digita. */
export class OffsetPlanDto {
  @IsOptional()
  @IsUUID('all', { message: 'Variação não encontrada' })
  @ApiPropertyOptional({ nullable: true })
  variationId?: string | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @ApiPropertyOptional({ description: 'Tamanho final, largura (mm)' })
  width?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @ApiPropertyOptional()
  height?: number | null;

  @IsNumber()
  @Min(1, { message: 'Informe a tiragem' })
  @ApiProperty({ description: 'A tiragem' })
  quantity: number;

  @IsInt()
  @Min(1, { message: 'Informe as cores da frente' })
  @Max(12)
  @ApiProperty()
  frontColors: number;

  @IsInt()
  @Min(0)
  @Max(12)
  @ApiProperty()
  backColors: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(20)
  @ApiPropertyOptional({
    description: 'Sangria por lado (mm); sem ela, a do produto',
  })
  bleedMm?: number | null;

  @IsOptional()
  @IsIn(['AUTO', 'NO'])
  @ApiPropertyOptional({ enum: ['AUTO', 'NO'] })
  workAndTurn?: 'AUTO' | 'NO';
}
