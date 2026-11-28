import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsOptional,
  IsString,
  IsUUID,
  IsNumber,
  IsDateString,
  IsEnum,
  ValidateIf,
} from 'class-validator';

export class UpdatePayableDto {
  // A empresa (CNPJ) do título (LL-1); nulo volta à principal
  @IsOptional()
  @ValidateIf((o) => o.subCompanyId !== null)
  @IsUUID('all', { message: 'Empresa não encontrada.' })
  @ApiPropertyOptional({ nullable: true })
  subCompanyId?: string | null;

  @ApiPropertyOptional({
    description: 'ID do Fornecedor associado',
    example: 'b1d5f894-4c4d-4b7c-828c-2fbd9f5f7bcb',
  })
  @IsOptional()
  @ValidateIf((o) => o.supplierId !== '' && o.supplierId !== null)
  @IsUUID()
  supplierId?: string;

  @ApiPropertyOptional({
    description: 'ID do Funcionário associado (para salários)',
    example: 'b1d5f894-4c4d-4b7c-828c-2fbd9f5f7bcb',
  })
  @IsOptional()
  @ValidateIf((o) => o.employeeId !== '' && o.employeeId !== null)
  @IsUUID()
  employeeId?: string;

  @ApiPropertyOptional({
    description: 'Natureza do título',
    example: 'Receita recorrente',
  })
  @IsOptional()
  @IsString()
  @IsUUID()
  natureId?: string;

  @ApiPropertyOptional({
    description: 'Descrição adicional',
    example: 'Pagamento de prestação de serviços',
  })
  @IsOptional()
  description?: string;

  @ApiPropertyOptional({
    description: 'ID da subcategoria',
    example: 'e3b9d6a5-4c1e-41e7-bb74-74f2dcf2f5bc',
  })
  @IsOptional()
  @IsUUID()
  subCategoryId?: string;

  @ApiPropertyOptional({
    description: 'Observações adicionais',
    example: 'Enviar comprovante ao cliente.',
  })
  @IsOptional()
  @IsString()
  notes?: string;

  @ApiPropertyOptional({
    description: 'Valor total do título',
    example: 1500.75,
  })
  @IsOptional()
  @IsNumber()
  totalAmount?: number;

  @ApiPropertyOptional({
    description: 'Tipo de fonte da despesa',
    example: 'SUPPLIER',
    enum: ['SUPPLIER', 'EMPLOYEE', 'CLIENT', 'OTHER'],
  })
  @IsOptional()
  @IsEnum(['SUPPLIER', 'EMPLOYEE', 'CLIENT', 'OTHER'])
  expenseSource?: 'SUPPLIER' | 'EMPLOYEE' | 'CLIENT' | 'OTHER';
}

export class CancelPayableDto {
  @IsOptional()
  @ApiProperty({
    description: 'Razão do cancelamento do título',
    example: 'Cliente desistiu da compra.',
  })
  @IsString()
  cancelReason?: string; // Razão do cancelamento

  @IsOptional()
  @ApiProperty({
    description: 'Razão do cancelamento do título',
    example: 'Cliente desistiu da compra.',
  })
  @IsString()
  cancelNotes?: string; // Razão do cancelamento
}

export class PayInstallmentDto {
  @ApiProperty({
    description: 'Valor pago na parcela',
    example: 200.75,
  })
  @IsNumber()
  amount: number;

  @ApiProperty({
    description: 'Data do pagamento',
    example: '2024-12-25',
  })
  @IsDateString()
  paidDate: string;

  @ApiProperty({
    description: 'ID da forma de pagamento',
    example: 'd5b0e414-6c7c-4b7a-88f3-5a3e216e1e2f',
    required: false,
  })
  @IsUUID()
  @IsOptional()
  paymentConditionId?: string;

  @ApiProperty({
    description: 'ID da conta de banco',
    example: 'd5b0e414-6c7c-4b7a-88f3-5a3e216e1e2f',
    required: false,
  })
  @IsUUID()
  @IsOptional()
  bankAccountId?: string;

  @ApiProperty({
    description:
      'Valor da diferença (positivo se pagou mais, negativo se pagou menos)',
    example: -20.0,
    required: false,
  })
  @IsNumber()
  @IsOptional()
  difference?: number;

  @ApiProperty({
    description: 'ID da natureza para o lançamento da diferença',
    example: 'd5b0e414-6c7c-4b7a-88f3-5a3e216e1e2f',
    required: false,
  })
  @IsUUID()
  @IsOptional()
  differenceNatureId?: string;

  @ApiProperty({
    description: 'ID da categoria para o lançamento da diferença',
    example: 'd5b0e414-6c7c-4b7a-88f3-5a3e216e1e2f',
    required: false,
  })
  @IsUUID()
  @IsOptional()
  differenceCategoryId?: string;
}

export class UndoCancelPayableDto {
  @IsOptional()
  @ApiProperty({
    description: 'Notas sobre o desfazer cancelamento',
    example: 'Cancelamento foi feito por engano.',
  })
  @IsString()
  undoCancelNotes?: string;

  @IsOptional()
  @ApiProperty({
    description: 'Razão para desfazer o cancelamento',
    example: 'Erro operacional.',
  })
  @IsString()
  undoCancelReason?: string;
}
