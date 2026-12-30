import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ProductionStageStatus } from '@prisma/client';

/** A troca de estado da etapa de um item (área 9 §4.7, GP-28). */
export class UpdateItemStageDto {
  @ApiProperty({ enum: ProductionStageStatus })
  @IsEnum(ProductionStageStatus)
  status: ProductionStageStatus;

  @IsOptional()
  @ApiProperty({ required: false, description: 'A pendência, descrita' })
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

/** Concluir tudo de uma vez (gerencial, §4.7): as agendas escolhidas. */
export class FinishAllStagesDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  scheduleIds: string[];
}

/** O ícone livre acrescentado no pedido, pela agenda (área 9 §4.16) */
export class AddScheduleStageDto {
  @IsUUID()
  @ApiProperty({ description: 'Setor (etapa de produção) a acrescentar' })
  stageId: string;
}

/** A lista de trabalhos do LITE (área 9 §4.16): um setor ou todos. */
export class WorkListQueryDto {
  @IsOptional()
  @IsUUID()
  @ApiPropertyOptional({ description: 'Setor (vazio = todos)' })
  stageId?: string;

  @IsOptional()
  @IsIn(['open', 'done'])
  @ApiPropertyOptional({ enum: ['open', 'done'], default: 'open' })
  view?: 'open' | 'done';

  // Por entrega (o padrão) ou por fechamento: o pedido aprovado primeiro
  // aparece primeiro (Maicol, 26/12/2026)
  @IsOptional()
  @IsIn(['delivery', 'approval'])
  @ApiPropertyOptional({ enum: ['delivery', 'approval'], default: 'delivery' })
  order?: 'delivery' | 'approval';
}

/** O gerenciador do LITE (26/12/2026): nome, situação e quem acessa. */
export class SectorManagerDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  @ApiPropertyOptional()
  name?: string;

  @IsOptional()
  @IsBoolean()
  @ApiPropertyOptional()
  active?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  @ApiPropertyOptional({ type: [String] })
  employeeIds?: string[];
}
