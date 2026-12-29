import { ApiProperty } from '@nestjs/swagger';
import {
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsString,
  IsDateString,
  IsOptional,
} from 'class-validator';
import { ItemType } from '@prisma/client';

export class AddSalaryItemDto {
  @ApiProperty({
    description: 'Tipo do item (Acréscimo, Desconto ou Adiantamento)',
    enum: ItemType,
    example: ItemType.INCREASE,
  })
  @IsEnum(ItemType)
  type: ItemType;

  @ApiProperty({
    description: 'Descrição do item (ex: Salário Base, Bonus, etc.)',
    example: 'Bonus de Férias',
  })
  @IsString()
  @IsNotEmpty()
  description: string;

  @ApiProperty({
    description: 'Valor do item',
    example: 500.0,
  })
  @IsNumber()
  amount: number;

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
