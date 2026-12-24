import { BadRequestException } from '@nestjs/common';

/**
 * Valor fechado por faixa (Maicol, 23/12/2026), só no PRO: a encadernação
 * custa um valor por apostila conforme o número de folhas dela. A venda
 * informa o campo (folhas por apostila) e a quantidade (apostilas); o preço
 * é o valor da faixa vezes a quantidade. Frente e verso conta uma folha: quem
 * informa é o vendedor.
 */
export type ClosedPrice = {
  /** O nome do campo pedido na venda ("Folhas por apostila") */
  fieldName: string;
  /** O maior valor aceito no campo; nulo, sem limite */
  limit: number | null;
  /** A faixa vale a partir de `from`; o preço é em centavos, por unidade */
  tiers: { from: number; price: number }[];
};

export const CLOSED_FIELD_ID = 'closed';

/** Lê o que está gravado; qualquer coisa fora do formato é "sem tabela". */
export function closedPriceOf(stored: unknown): ClosedPrice | null {
  if (!stored || typeof stored !== 'object') return null;
  const raw = stored as Partial<ClosedPrice>;
  const tiers = (Array.isArray(raw.tiers) ? raw.tiers : [])
    .filter(
      (tier) =>
        Number.isInteger(tier?.from) &&
        tier.from >= 1 &&
        Number.isInteger(tier?.price) &&
        tier.price >= 0,
    )
    .sort((a, b) => a.from - b.from);
  if (!tiers.length || typeof raw.fieldName !== 'string') return null;
  return {
    fieldName: raw.fieldName,
    limit: typeof raw.limit === 'number' && raw.limit > 0 ? raw.limit : null,
    tiers,
  };
}

/** O preço de `quantity` unidades com o campo em `value`. */
export function closedPriceFor(
  config: ClosedPrice,
  value: number | undefined,
  quantity: number,
): { price: number; unitPrice: number; tierFrom: number } {
  const field = config.fieldName;
  if (value === undefined || !(value > 0)) {
    throw new BadRequestException(`Informe ${field.toLowerCase()}`);
  }
  if (!Number.isInteger(value)) {
    throw new BadRequestException(`${field} é um número inteiro`);
  }
  if (config.limit !== null && value > config.limit) {
    throw new BadRequestException(
      `${field}: o limite é ${config.limit}. Para mais que isso, divida em mais de uma unidade`,
    );
  }
  const tier = [...config.tiers].reverse().find((row) => value >= row.from);
  if (!tier) {
    throw new BadRequestException(
      `${field}: a tabela começa em ${config.tiers[0].from}`,
    );
  }
  return {
    price: Math.round(tier.price * quantity),
    unitPrice: tier.price,
    tierFrom: tier.from,
  };
}
