import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class ContractClauseDto {
  @IsString()
  @MaxLength(120)
  @ApiProperty({ example: 'Rescisão' })
  title: string;

  @IsString()
  @MaxLength(5000)
  @ApiProperty()
  text: string;
}

/** POST e PUT /rental/contract-model: o nome e as cláusulas do modelo. */
export class SaveContractModelDto {
  @IsOptional()
  @IsString({ message: 'Dê um nome ao modelo' })
  @MinLength(1, { message: 'Dê um nome ao modelo' })
  @MaxLength(80)
  @ApiProperty({ required: false, example: 'Outdoor e painéis' })
  name?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => ContractClauseDto)
  @ApiProperty({ required: false, type: [ContractClauseDto] })
  clauses?: ContractClauseDto[];
}
