import { ApiProperty } from '@nestjs/swagger';
import {
  IsEnum,
  IsNumber,
  IsString,
  IsUUID,
  IsOptional,
  IsDateString,
} from 'class-validator';
import { ItemType, SheetStatus } from '@prisma/client';

export class UpdateSalaryItemDto {
  @ApiProperty({
    description: 'Tipo do item (Acréscimo, Desconto ou Adiantamento)',
    enum: ItemType,
    example: ItemType.INCREASE,
    required: false,
  })
  @IsEnum(ItemType)
  @IsOptional()
  type?: ItemType;

  @ApiProperty({
    description: 'Descrição do item (ex: Salário Base, Bonus, etc.)',
    example: 'Bonus de Férias',
    required: false,
  })
  @IsString()
  @IsOptional()
  description?: string;

  @ApiProperty({
    description: 'Valor do item',
    example: 500.0,
    required: false,
  })
  @IsNumber()
  @IsOptional()
  amount?: number;

  // A data em que o adiantamento (vale) será pago: o vencimento da despesa
  // dele no financeiro. Sem ela, vale o dia do lançamento.
  @ApiProperty({
    description: 'Data de pagamento do adiantamento (só para ADVANCE)',
    required: false,
  })
  @IsDateString()
  @IsOptional()
  paymentDate?: string;
}

export class ToggleSalarySheetStatusDto {
  @ApiProperty({
    description: 'ID da folha de pagamento',
    example: 'uuid-da-folha',
  })
  @IsUUID()
  payrollId: string;

  @ApiProperty({
    description: 'Novo status da folha (OPEN ou CLOSED)',
    enum: SheetStatus,
    example: SheetStatus.OPEN,
  })
  @IsEnum(SheetStatus)
  status: SheetStatus;
}
