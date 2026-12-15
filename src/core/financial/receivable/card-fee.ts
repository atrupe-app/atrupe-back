import { BadRequestException } from '@nestjs/common';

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
