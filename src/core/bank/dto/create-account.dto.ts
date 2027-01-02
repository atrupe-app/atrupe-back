import { BankAccountCashControlType, BankAccountKind } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
  Min,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class BankAccountCashControlDto {
  @IsOptional()
  @IsUUID()
  @ApiProperty({
    description: 'ID do controle de caixa (obrigatório para atualização)',
    example: '123e4567-e89b-12d3-a456-426614174002',
    required: false,
  })
  id?: string;

  @IsOptional()
  @IsBoolean()
  @ApiProperty({
    description: 'Indica se aceita pagamentos',
    example: true,
    required: false,
  })
  acceptPayments: boolean;

  @IsOptional()
  @IsEnum(BankAccountCashControlType)
  @ApiProperty({
    description: 'Tipo de controle de caixa para pagamentos',
    example: BankAccountCashControlType.PROVISION,
    enum: BankAccountCashControlType,
    required: false,
  })
  paymentType: BankAccountCashControlType;

  @IsOptional()
  @IsBoolean()
  @ApiProperty({
    description: 'Indica se aceita rendimentos',
    example: true,
    required: false,
  })
  acceptIncomes: boolean;

  @IsOptional()
  @IsEnum(BankAccountCashControlType)
  @ApiProperty({
    description: 'Tipo de controle de caixa para rendimentos',
    example: BankAccountCashControlType.PAYSOFF,
    enum: BankAccountCashControlType,
    required: false,
  })
  incomeType: BankAccountCashControlType;

  @IsNotEmpty()
  @IsUUID()
  @ApiProperty({
    description: 'ID da condição de pagamento associada',
    example: '123e4567-e89b-12d3-a456-426614174002',
  })
  paymentConditionId: string;

  @IsOptional()
  @IsBoolean()
  @ApiProperty({
    description:
      'A conta que vem pré-selecionada nesta forma (CX-2); uma por forma',
    required: false,
  })
  isDefault?: boolean;

  // "Compensar sozinho na data" (01/01/2027): só vale na regra que provisiona
  // o recebimento. Sem o campo, a regra que já existe mantém o que tinha
  @IsOptional()
  @IsBoolean()
  @ApiProperty({
    description:
      'Na data de cada parcela, a provisionada vira paga sozinha (só com incomeType PROVISION)',
    required: false,
  })
  autoCompensate?: boolean;
}

export class CreateBankAccountDto {
  // A empresa (CNPJ) da conta a que o título pertence (LL-1); sem ela, a
  // principal
  @IsOptional()
  @IsUUID('all', { message: 'Empresa não encontrada.' })
  @ApiPropertyOptional({ nullable: true })
  subCompanyId?: string | null;

  @IsNotEmpty({ message: 'Dê um nome para a conta' })
  @IsString()
  @ApiProperty({
    description: 'Nome da conta bancária',
    example: 'Conta Corrente Principal',
  })
  name: string;

  // A operadora de cartão não escolhe banco: sem ele, fica no banco
  // genérico "Operadora de cartão" (revisão de 23/10/2026)
  @ValidateIf((dto) => dto.kind !== 'CARD' || dto.bankId !== undefined)
  @IsNotEmpty({ message: 'Escolha o banco da conta' })
  @IsUUID()
  @ApiProperty({
    description:
      'ID do banco associado; opcional na operadora de cartão (kind CARD)',
    example: '123e4567-e89b-12d3-a456-426614174000',
    required: false,
  })
  bankId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  @ApiProperty({
    description: 'Nome da operadora de cartão (só na conta CARD)',
    example: 'Rede',
    required: false,
  })
  operator?: string;

  // A conta onde a operadora deposita (só na CARD, 12/11/2026); no cartão
  // de crédito (CREDIT, CX-7), a conta que paga a fatura; nulo tira
  @IsOptional()
  @IsUUID('all', { message: 'Conta onde cai não encontrada' })
  @ApiProperty({
    description:
      'Conta bancária da empresa em que a operadora de cartão deposita (CARD) ou que paga a fatura do cartão de crédito (CREDIT)',
    required: false,
    nullable: true,
  })
  settlementAccountId?: string | null;

  // O limite do cartão de crédito (só na CREDIT, CX-7), em centavos; nulo tira
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @ApiProperty({
    description: 'Limite do cartão de crédito em centavos (só na conta CREDIT)',
    required: false,
    nullable: true,
  })
  creditLimit?: number | null;

  companyId: string;

  @IsOptional()
  @IsString()
  @ApiProperty({
    description: 'Descrição da conta bancária',
    example: 'Conta utilizada para operações principais',
    required: false,
  })
  description: string;

  @IsOptional()
  @IsBoolean()
  @ApiProperty({
    description: 'Indica se a conta tem controle de caixa',
    example: true,
    required: false,
  })
  cashControl: boolean;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BankAccountCashControlDto)
  @ApiProperty({
    description: 'Detalhes do controle de caixa da conta bancária',
    type: [BankAccountCashControlDto],
    required: false,
  })
  bankAccountCashControl?: BankAccountCashControlDto[];

  /* Caixa do dia (Fase 7.1, contrato seção 5): valores em centavos */

  @IsOptional()
  @IsEnum(BankAccountKind)
  @ApiProperty({
    enum: BankAccountKind,
    required: false,
    description: 'CASH, BANK, CARD (CX-3) ou CREDIT (cartão de crédito, CX-7)',
  })
  kind?: BankAccountKind;

  @IsOptional()
  @IsBoolean()
  @ApiProperty({
    required: false,
    description: 'Contagem às cegas: só CASH com controle',
  })
  blindCount?: boolean;

  @IsOptional()
  @IsInt({ message: 'A tolerância é um valor em centavos' })
  @Min(0, { message: 'A tolerância não pode ser negativa' })
  @ApiProperty({
    required: false,
    nullable: true,
    description: 'Centavos; nula = sem tolerância',
  })
  shortageTolerance?: number | null;

  @IsOptional()
  @IsInt({ message: 'O saldo inicial é um valor em centavos' })
  @ApiProperty({ required: false, description: 'Centavos' })
  openingBalance?: number;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'Data do saldo inicial inválida' })
  @ApiProperty({ required: false, example: '2026-09-07' })
  openingDate?: string;
}
