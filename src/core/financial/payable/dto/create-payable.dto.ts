import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsString,
  IsNumber,
  IsDateString,
  IsOptional,
  IsArray,
  IsUUID,
  Max,
  ValidateNested,
  IsEnum,
  ValidateIf,
} from 'class-validator';
export class CreatePayableInstallmentDto {
  @ApiProperty({
    description: 'Data de vencimento da parcela',
    example: '2024-12-15',
  })
  @IsDateString()
  dueDate: string;

  @ApiProperty({
    description: 'Valor da parcela',
    example: 150.75,
  })
  @IsNumber()
  amount: number;

  @ApiProperty({
    description: 'ID da forma de pagamento específica da parcela',
    example: 'd5b0e414-6c7c-4b7a-88f3-5a3e216e1e2f',
  })
  @IsUUID()
  paymentConditionId: string;

  @ApiPropertyOptional({
    description: 'Acréscimos na parcela (opcional)',
    example: 10.5,
  })
  @IsOptional()
  @IsNumber()
  additionalFee?: number;

  @ApiPropertyOptional({
    description: 'Status da parcela (PENDING, PAID, CANCELED)',
    example: 'PENDING',
    enum: ['PENDING', 'PAID', 'CANCELED'],
  })
  @IsOptional()
  @IsString()
  status?: 'PENDING' | 'PAID' | 'CANCELED';

  @ApiPropertyOptional({
    description: 'Data de pagamento da parcela (se pago)',
    example: '2024-12-20',
  })
  @IsOptional()
  @IsDateString()
  paidDate?: string;

  @ApiPropertyOptional({
    description: 'ID da conta bancária padrão para a parcela (opcional)',
    example: 'd5b0e414-6c7c-4b7a-88f3-5a3e216e1e2f',
  })
  @IsOptional()
  @IsUUID()
  bankAccountId?: string;
}
export class CreatePayableDto {
  // A empresa (CNPJ) da conta a que o título pertence (LL-1); sem ela, a
  // principal
  @IsOptional()
  @IsUUID('all', { message: 'Empresa não encontrada.' })
  @ApiPropertyOptional({ nullable: true })
  subCompanyId?: string | null;

  @ApiProperty({
    description: 'Data de referência da conta a receber',
    example: '2024-11-27',
  })
  @IsDateString()
  referenceDate: string;

  @ApiPropertyOptional({
    description: 'Descrição adicional da conta a receber',
    example: 'Pagamento referente à prestação de serviços de novembro.',
  })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({
    description: 'Observações adicionais',
    example: 'Cliente solicitou envio da nota fiscal por e-mail.',
  })
  @IsOptional()
  @IsString()
  notes?: string;

  @ApiPropertyOptional({
    description: 'Natureza da conta (exemplo: receita recorrente)',
    example: 'Receita recorrente',
  })
  @IsOptional()
  @IsString()
  @IsUUID()
  natureId?: string;

  @IsOptional()
  @ApiProperty({
    description: 'ID do fornecedor associado à conta',
    example: 'b1d5f894-4c4d-4b7c-828c-2fbd9f5f7bcb',
  })
  @IsString()
  @ValidateIf((o) => o.supplierId !== '' && o.supplierId !== null)
  @IsUUID()
  supplierId?: string;

  @ApiPropertyOptional({
    description: 'ID do funcionário associado à conta (para salários)',
    example: 'b1d5f894-4c4d-4b7c-828c-2fbd9f5f7bcb',
  })
  @IsOptional()
  @IsString()
  @ValidateIf((o) => o.employeeId !== '' && o.employeeId !== null)
  @IsUUID()
  employeeId?: string;

  @ApiPropertyOptional({
    description: 'ID da subcategoria associada (opcional)',
    example: 'e3b9d6a5-4c1e-41e7-bb74-74f2dcf2f5bc',
  })
  @IsOptional()
  @IsString()
  @IsUUID()
  subCategoryId?: string;

  // @ApiProperty({
  //   description: 'ID da empresa associada à conta',
  //   example: '75c934d6-0c45-4e93-95f4-6e418af93210',
  // })
  // @IsString()
  // @IsUUID()
  companyId: string;

  totalAmount: number;

  @ApiProperty({
    description: 'Quantidade de parcelas (máximo: 120)',
    example: 3,
    maximum: 120,
  })
  @IsNumber()
  @Max(120, { message: 'O número de parcelas não pode exceder 120' })
  installmentQty: number;

  @ApiProperty({
    description: 'Array com as parcelas associadas à conta',
    type: [CreatePayableInstallmentDto],
  })
  @IsArray()
  @Type(() => CreatePayableInstallmentDto)
  installments: CreatePayableInstallmentDto[];

  @ApiPropertyOptional({
    description: 'Tipo de fonte da despesa',
    example: 'SUPPLIER',
    enum: ['SUPPLIER', 'EMPLOYEE', 'CLIENT', 'OTHER'],
  })
  @IsOptional()
  @IsEnum(['SUPPLIER', 'EMPLOYEE', 'CLIENT', 'OTHER'])
  expenseSource?: 'SUPPLIER' | 'EMPLOYEE' | 'CLIENT' | 'OTHER';

  @ApiPropertyOptional({
    description:
      'ID da conta bancária padrão (opcional - se não informado, busca a primeira conta ativa da empresa)',
    example: 'd5b0e414-6c7c-4b7a-88f3-5a3e216e1e2f',
  })
  @IsOptional()
  @IsUUID()
  bankAccountId?: string;
}

export class PayableInstallmentDto {
  @ApiProperty({
    description: 'ID da parcela (se existir, significa que é para atualizar)',
    example: 'd5b0e414-6c7c-4b7a-88f3-5a3e216e1e2f',
    required: false,
  })
  @IsUUID()
  @IsOptional()
  id?: string;

  @ApiProperty({
    description: 'ID da parcela (descartar)',
    example: 'd5b0e414-6c7c-4b7a-88f3-5a3e216e1e2f',
    required: false,
  })
  @IsOptional()
  originalId?: string;

  @ApiProperty({
    description: 'Valor da parcela',
    example: 200.75,
    required: false,
  })
  @IsNumber()
  @IsOptional()
  amount?: number;

  @ApiProperty({
    description: 'Acréscimos na parcela (opcional)',
    example: 10.5,
    required: false,
  })
  @IsOptional()
  additionalFee?: number;

  @ApiProperty({
    description: 'Data de vencimento',
    example: '2024-12-25',
    required: false,
  })
  @IsDateString()
  @IsOptional()
  dueDate?: string;

  @ApiProperty({
    description: 'ID da forma de pagamento',
    example: 'd5b0e414-6c7c-4b7a-88f3-5a3e216e1e2f',
    required: false,
  })
  @IsUUID()
  @IsOptional()
  paymentConditionId?: string;

  @ApiPropertyOptional({
    description: 'ID da conta bancária (opcional)',
    example: 'd5b0e414-6c7c-4b7a-88f3-5a3e216e1e2f',
  })
  @IsOptional()
  @IsUUID()
  bankAccountId?: string;
}

export class UpdatePayableInstallmentsDto {
  @ApiProperty({
    description: 'Valor da movimentação',
    example: 200.75,
    required: false,
  })
  @IsNumber()
  @IsOptional()
  totalAmount?: number;

  @ApiProperty({
    description: 'Motivo de alteração',
    example: 'Altrado o valor',
    required: false,
  })
  @IsOptional()
  changeReason?: string;

  @ApiProperty({
    description: 'Motivo de alteração',
    example: 'Altrado o valor',
    required: false,
  })
  @IsOptional()
  changeNotes?: string;

  @ApiProperty({
    description:
      'Lista de parcelas que serão adicionadas, editadas ou removidas',
    type: [PayableInstallmentDto],
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PayableInstallmentDto)
  installments: PayableInstallmentDto[];
}
