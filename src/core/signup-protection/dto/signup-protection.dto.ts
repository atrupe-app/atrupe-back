import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

/** Uma tela aberta pela conta em teste. */
export class PageViewDto {
  @ApiProperty({ example: '/orcamentos' })
  @IsString()
  @MaxLength(500)
  path: string;

  @ApiProperty({ required: false, description: 'navigator.webdriver' })
  @IsOptional()
  @IsBoolean()
  automation?: boolean;
}

export class ReviewDecisionDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class ListReviewsQueryDto {
  @ApiProperty({ required: false, enum: ['BLOCKED', 'RELEASED'] })
  @IsOptional()
  @IsIn(['BLOCKED', 'RELEASED'])
  status?: 'BLOCKED' | 'RELEASED';
}

export class UpdateSignupProtectionDto {
  @IsBoolean() corporateEmailRequired: boolean;

  /**
   * As regras da análise das contas em teste saíram em 12/12/2026. A tela
   * antiga ainda as manda: são aceitas e ignoradas.
   */
  @IsOptional() @IsBoolean() blockOnSuspicion?: boolean;
  @IsOptional() rules?: Record<string, unknown>;
  @IsOptional() tour?: Record<string, unknown>;
  @IsOptional() @IsInt() sharedIpDays?: number;
  @IsOptional() @IsArray() blockedEmailDomains?: string[];

  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(255, { each: true })
  allowedEmails: string[];

  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(255, { each: true })
  exemptEmailDomains: string[];
}
