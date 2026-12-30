import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';

/** Desligado, só para as contas escolhidas, ou para todas. */
export const AI_ACCESS_MODES = ['off', 'selected', 'all'] as const;
export type AiAccessMode = (typeof AI_ACCESS_MODES)[number];

export class UpdateAiAccessConfigDto {
  /** O formato de antes de 30/12/2026: ligado para todas ou desligado. */
  @ValidateIf((dto: UpdateAiAccessConfigDto) => dto.mode === undefined)
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsIn(AI_ACCESS_MODES)
  mode?: AiAccessMode;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  companyIds?: string[];
}
