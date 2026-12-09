import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Max,
  Min,
  ValidateNested,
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

class RulesDto {
  @IsBoolean() automation: boolean;
  @IsBoolean() duplicatePhone: boolean;
  @IsBoolean() sharedIp: boolean;
  @IsBoolean() blockedDomain: boolean;
  @IsBoolean() tour: boolean;
}

class TourDto {
  @IsInt() @Min(10) @Max(1440) windowMinutes: number;
  @IsInt() @Min(5) @Max(500) minScreens: number;
  @IsInt() @Min(0) @Max(100) maxWrites: number;
}

export class UpdateSignupProtectionDto {
  @IsBoolean() corporateEmailRequired: boolean;
  @IsBoolean() blockOnSuspicion: boolean;

  @ValidateNested()
  @Type(() => RulesDto)
  rules: RulesDto;

  @ValidateNested()
  @Type(() => TourDto)
  tour: TourDto;

  @IsInt() @Min(1) @Max(365) sharedIpDays: number;

  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(255, { each: true })
  blockedEmailDomains: string[];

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
