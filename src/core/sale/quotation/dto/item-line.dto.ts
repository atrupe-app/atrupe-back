import { ApiProperty } from '@nestjs/swagger';
import { QuotationLineKind } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class LineMeasureDto {
  @IsNumber()
  @Min(0.0001, { message: 'Informe a quantidade da linha' })
  @ApiProperty()
  quantity: number;

  @IsNumber()
  @Min(0)
  @ApiProperty({ description: 'mm' })
  width: number;

  @IsNumber()
  @Min(0)
  @ApiProperty({ description: 'mm' })
  height: number;
}

export class LineFieldDto {
  @IsString()
  @ApiProperty()
  fieldId: string;

  @IsNumber()
  @Min(0)
  @ApiProperty()
  value: number;
}

/** A opção escolhida numa linha "Escolha de um" do processo (30/12/2026). */
export class LineChoiceDto {
  @IsUUID('all', { message: 'Linha do processo não encontrada' })
  @ApiProperty()
  lineId: string;

  // A opção gravada ou, na marca e cor do material, ela com a variação
  @IsString({ message: 'Opção não encontrada' })
  @MaxLength(80, { message: 'Opção não encontrada' })
  @ApiProperty()
  optionId: string;
}

/**
 * A linha acrescentada dentro do item (ORC-5): um processo, um item pronto do
 * catálogo (parte) ou um terceirizado avulso. Medidas em mm, dinheiro em
 * centavos.
 */
export class ItemLineDto {
  @IsEnum(QuotationLineKind, { message: 'Escolha o que acrescentar' })
  @ApiProperty({ enum: QuotationLineKind })
  kind: QuotationLineKind;

  @IsOptional()
  @IsUUID('all', { message: 'Processo não encontrado' })
  @ApiProperty({ required: false })
  processId?: string;

  @IsOptional()
  @IsUUID('all', { message: 'Produto não encontrado' })
  @ApiProperty({ required: false })
  productId?: string;

  // A variação do produto acrescentado (o acabamento do LITE, 15/12/2026)
  @IsOptional()
  @IsUUID('all', { message: 'Variação não encontrada' })
  @ApiProperty({ required: false })
  variationId?: string;

  // Ligado, a linha usa a medida do item e é refeita quando ela muda
  @IsOptional()
  @IsBoolean()
  @ApiProperty({ required: false })
  followsBase?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => LineMeasureDto)
  @ApiProperty({ required: false, type: LineMeasureDto })
  measure?: LineMeasureDto;

  // O campo do valor fechado por faixa do complemento (folhas por apostila)
  @IsOptional()
  @IsNumber()
  @Min(0)
  @ApiProperty({ required: false })
  extra?: number;

  // Os campos do processo (km, tempo, pessoas)
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => LineFieldDto)
  @ApiProperty({ required: false, type: [LineFieldDto] })
  fields?: LineFieldDto[];

  // O que o vendedor escolheu nas linhas "Escolha de um" do processo (a
  // chapa em que o adesivo é aplicado); sem isto, vale a opção padrão
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => LineChoiceDto)
  @ApiProperty({ required: false, type: [LineChoiceDto] })
  choices?: LineChoiceDto[];

  // A linha que esta substitui (a edição da quantidade lança a nova e tira a
  // antiga): sem escolha nova, vale a que a antiga tinha
  @IsOptional()
  @IsUUID('all', { message: 'Linha não encontrada' })
  @ApiProperty({ required: false })
  replaces?: string;

  @IsOptional()
  @IsUUID('all', { message: 'Fornecedor não encontrado' })
  @ApiProperty({ required: false })
  supplierId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  @ApiProperty({ required: false })
  supplier?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  @ApiProperty({ required: false })
  description?: string;

  @IsOptional()
  @IsInt({ message: 'O custo vai em centavos' })
  @Min(0)
  @ApiProperty({ required: false })
  cost?: number;

  @IsOptional()
  @IsInt({ message: 'O preço vai em centavos' })
  @Min(0)
  @ApiProperty({ required: false })
  price?: number;
}
