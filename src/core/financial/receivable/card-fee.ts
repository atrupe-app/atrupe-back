import { BadRequestException } from '@nestjs/common';
import { Prisma, TransactionType } from '@prisma/client';

/**
 * A taxa da operadora na compensação de um recebimento (Maicol, 15/12/2026).
 * A operadora é um fornecedor, que fica com a taxa: o valor que caiu na conta
 * é menor que o recebido, e a diferença vira uma despesa no nome dele, na
 * categoria de tarifa de cartão do plano de contas.
 */
export const FEE_SUPPLIER_REQUIRED =
  'Informe o fornecedor que fica com a taxa (a operadora de cartão) para compensar por um valor menor.';
export const FEE_CATEGORY_MISSING =
  'Para lançar a taxa, o plano de contas precisa da categoria "Tarifa de Cartão de Crédito" (em Despesas Financeiras). Crie a categoria e compense de novo.';
export const DEPOSIT_ABOVE_RECEIVED =
  'O valor que caiu na conta não pode ser maior que o valor recebido.';
export const DEPOSIT_REQUIRED = 'Informe o valor que caiu na conta.';

// A categoria da taxa, na ordem de preferência
const FEE_CATEGORIES = ['Tarifa de Cartão de Crédito', 'Tarifas Bancárias'];

type FeeClient = {
  supplier: { findFirst(args: any): Promise<{ id: string } | null> };
  subCategory: {
    findMany(
      args: any,
    ): Promise<{ id: string; description: string; natureId: string }[]>;
  };
};

export type CardFee = {
  amount: number;
  supplierId: string;
  natureId: string;
  subCategoryId: string;
};

/**
 * `null` quando não há taxa (o valor que caiu não foi informado, ou é igual
 * ao recebido). Recusa antes de qualquer escrita o que não dá para lançar.
 */
export async function resolveCardFee(
  client: FeeClient,
  input: {
    received: number;
    deposited?: number | null;
    feeSupplierId?: string | null;
    companyId?: string | null;
  },
): Promise<CardFee | null> {
  const { received, deposited, feeSupplierId, companyId } = input;
  if (deposited == null) return null;
  if (!(deposited > 0)) throw new BadRequestException(DEPOSIT_REQUIRED);
  if (deposited > received) {
    throw new BadRequestException(DEPOSIT_ABOVE_RECEIVED);
  }
  const amount = received - deposited;
  if (amount === 0) return null;

  if (!feeSupplierId) throw new BadRequestException(FEE_SUPPLIER_REQUIRED);
  const supplier = await client.supplier.findFirst({
    where: { id: feeSupplierId, companyId },
    select: { id: true },
  });
  if (!supplier) throw new BadRequestException(FEE_SUPPLIER_REQUIRED);

  const categories = await client.subCategory.findMany({
    where: {
      description: { in: FEE_CATEGORIES },
      nature: { companyId, isActive: true },
    },
    select: { id: true, description: true, natureId: true },
  });
  const category = FEE_CATEGORIES.map((name) =>
    categories.find((item) => item.description === name),
  ).find(Boolean);
  if (!category) throw new BadRequestException(FEE_CATEGORY_MISSING);

  return {
    amount,
    supplierId: supplier.id,
    natureId: category.natureId,
    subCategoryId: category.id,
  };
}

/**
 * A taxa cadastrada na forma de pagamento para um recebimento, em centavos
 * (01/01/2027): a mesma conta que a tela da baixa e a da compensação sugerem
 * (`suggestedCardFee` do front) e que o custo previsto da venda usa. Em %, a
 * linha N vale para o título em N parcelas, sobre o valor recebido; sem a
 * linha N, vale a última. Em R$ (boleto), o valor por parcela, até o recebido.
 */
export function registeredCardFee(
  condition:
    | {
        costType?: string | null;
        installments?: { installment: number; operatorFeeRate: number }[];
      }
    | null
    | undefined,
  received: number,
  parts = 1,
): number {
  const rows = [...(condition?.installments ?? [])].sort(
    (a, b) => a.installment - b.installment,
  );
  if (!rows.length || !(received > 0)) return 0;
  if (condition?.costType === 'VALUE') {
    return Math.min(Math.round(rows[0].operatorFeeRate || 0), received);
  }
  const rate =
    rows[Math.min(Math.max(parts, 1), rows.length) - 1].operatorFeeRate || 0;
  return Math.round((received * rate) / 100);
}

/**
 * A taxa de uma baixa de várias parcelas, repartida entre elas na proporção
 * do valor de cada uma, em centavos inteiros: o que sobra do arredondamento
 * fica na última. R$ 60,00 de taxa em 4 parcelas de R$ 250,00 saem R$ 15,00
 * em cada. Cada parcela guarda a sua parte, e desfazer uma tira só a dela.
 */
export function splitFee(total: number, values: number[]): number[] {
  const sum = values.reduce((acc, value) => acc + value, 0);
  if (!values.length || !(total > 0) || !(sum > 0)) {
    return values.map(() => 0);
  }
  const shares = values.map((value) => Math.round((total * value) / sum));
  shares[shares.length - 1] +=
    total - shares.reduce((acc, value) => acc + value, 0);
  return shares;
}

/**
 * Lança a taxa da operadora de um recebimento: o título a pagar já pago, no
 * nome do fornecedor que fica com ela, e a saída na conta, no mesmo caixa do
 * recebimento. O título guarda a parcela que o criou (`fromInstallmentId`):
 * desfazer a baixa dela leva a taxa junto. Vale para a compensação feita à
 * mão e para a que o sistema faz sozinho na data (01/01/2027).
 */
export async function postCardFee(
  tx: Prisma.TransactionClient,
  input: {
    fee: CardFee;
    /** A parcela recebida que gerou a taxa */
    installmentId: string;
    companyId: string;
    description: string;
    /** O dia em que o dinheiro caiu */
    date: Date;
    paymentConditionId: string | null;
    /** A conta da parcela */
    bankAccountId: string;
    /** Onde o recebimento entrou (`baixaTarget` ou `manualBaixaTarget`) */
    register: {
      id: string | null;
      bankAccountId: string;
      retroactive: boolean;
      operationDate: Date;
    };
  },
) {
  const { fee, register } = input;
  const feePayable = await tx.payable.create({
    data: {
      referenceDate: input.date,
      description: input.description,
      // A parcela que criou este título: sai junto no desfazer
      fromInstallmentId: input.installmentId,
      companyId: input.companyId,
      supplierId: fee.supplierId,
      natureId: fee.natureId,
      subCategoryId: fee.subCategoryId,
      totalAmount: fee.amount,
      totalValue: fee.amount,
      installmentQty: 1,
      status: 'PAID',
    },
  });
  const feeInstallment = await tx.payableInstallment.create({
    data: {
      payableId: feePayable.id,
      installmentNumber: 1,
      dueDate: input.date,
      amount: fee.amount,
      paidAmount: fee.amount,
      status: 'PAID',
      paidDate: input.date,
      paymentConditionId: input.paymentConditionId,
      bankAccountId: input.bankAccountId,
    },
  });
  await tx.transaction.create({
    data: {
      type: TransactionType.OUTCOME,
      amount: fee.amount,
      description: input.description,
      transactionDate: input.date,
      payableInstallment: { connect: { id: feeInstallment.id } },
      ...(register.id
        ? { cashRegister: { connect: { id: register.id } } }
        : {}),
      bankAccount: { connect: { id: register.bankAccountId } },
      retroactive: register.retroactive,
      operationDate: register.operationDate,
    },
  });
  if (register.id) {
    await tx.cashRegister.update({
      where: { id: register.id },
      data: { totalOutcomes: { increment: fee.amount } },
    });
  }
}

/** A descrição do título e do lançamento da taxa, a mesma nos dois caminhos. */
export const cardFeeDescription = (
  methodName: string | null | undefined,
  titleDescription: string | null | undefined,
) =>
  `Taxa ${methodName ?? 'da operadora'} - ${titleDescription || 'Sem descrição'}`;
