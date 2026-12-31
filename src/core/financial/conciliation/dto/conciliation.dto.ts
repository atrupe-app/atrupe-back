import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A conciliação com o extrato (CX-6): valores em centavos. */
export class ConciliationFilterDto {
  @ApiProperty()
  @IsUUID()
  bankAccountId: string;

  @ApiPropertyOptional({ example: '2026-09-01' })
  @IsOptional()
  @Matches(DAY, { message: 'Data inválida' })
  from?: string;

  @ApiPropertyOptional({ example: '2026-09-30' })
  @IsOptional()
  @Matches(DAY, { message: 'Data inválida' })
  to?: string;

  @ApiPropertyOptional({
    description: 'No cartão de crédito: a fatura a mostrar (a última, sem ela)',
  })
  @IsOptional()
  @IsUUID()
  invoiceId?: string;
}

export class ConciliationImportDto {
  @ApiProperty()
  @IsUUID()
  bankAccountId: string;
}

/**
 * Confirmar as sugestões de uma vez (AC-3): só as linhas que a pessoa está
 * vendo na tela, não as de outros períodos da conta.
 */
export class ConciliationConfirmAllDto extends ConciliationImportDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  lineIds: string[];
}

/** O arquivo do extrato (OFX) ou da fatura do cartão (PDF, CX-7). */
export class ConciliationFileImportDto extends ConciliationImportDto {
  @ApiPropertyOptional({
    description: 'A senha do PDF da fatura: só abre o arquivo, não é guardada',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  password?: string;
}

export class ConciliationMatchDto {
  @ApiProperty({
    description: 'O lançamento, ou a parcela prevista, que a linha casa',
  })
  @IsUUID()
  targetId: string;
}

export class ConciliationCreateDto {
  @ApiProperty()
  @IsUUID()
  natureId: string;

  @ApiProperty()
  @IsUUID()
  categoryId: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;
}

export class ConciliationLiquidateDto {
  @ApiProperty({ description: 'A conta da operadora de cartão' })
  @IsUUID()
  cardAccountId: string;

  @ApiProperty({
    description: 'O valor cheio das vendas liquidadas, em centavos',
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  gross: number;
}

/** A linha que é dinheiro entre as contas da empresa (11/12/2026). */
export class ConciliationTransferDto {
  @ApiProperty({
    description: 'A outra conta: de onde o dinheiro veio ou para onde foi',
  })
  @IsUUID()
  accountId: string;
}

/** A busca das contas em aberto do fluxo para a linha (11/12/2026). */
export class ConciliationOpenFilterDto {
  @ApiPropertyOptional({
    description: 'Descrição, cliente, fornecedor ou valor',
  })
  @IsOptional()
  @IsString()
  search?: string;
}

/**
 * A linha baixa uma conta em aberto do fluxo (11/12/2026). O valor que vale
 * é o do extrato: a diferença para o valor da conta é lançada como
 * "Diferença no pagamento", com a natureza e a categoria escolhidas.
 *
 * Dois destinos a mais (31/12/2026), para quem quer o valor no lugar certo:
 * - "Pagar mais de uma conta": o mesmo lançamento do extrato baixa as contas
 *   de `extraInstallmentIds` junto com a primeira;
 * - "Ficou devendo": o extrato é menor que as contas; a última é baixada só
 *   pelo que foi pago e o resto continua em aberto, numa parcela nova.
 */
export class ConciliationSettleDto {
  @ApiProperty({ enum: ['payable', 'receivable'] })
  @IsIn(['payable', 'receivable'])
  kind: 'payable' | 'receivable';

  @ApiProperty({ description: 'A parcela em aberto' })
  @IsUUID()
  installmentId: string;

  @ApiPropertyOptional({ description: 'A natureza da diferença' })
  @IsOptional()
  @IsUUID()
  differenceNatureId?: string;

  @ApiPropertyOptional({ description: 'A categoria da diferença' })
  @IsOptional()
  @IsUUID()
  differenceCategoryId?: string;

  @ApiPropertyOptional({
    description: 'As outras contas em aberto que a mesma linha baixa',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(29)
  @IsUUID(undefined, { each: true })
  extraInstallmentIds?: string[];

  @ApiPropertyOptional({
    description:
      'Ficou devendo: a última conta é baixada pelo que foi pago e o resto continua em aberto',
  })
  @IsOptional()
  @IsBoolean()
  owing?: boolean;
}
