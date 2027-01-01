import { wholeCentsOrSame } from '../../financial/utils/whole-cents';

/**
 * Calcula o valor final aplicando desconto sobre o valor total.
 * Centraliza a lógica de desconto que era duplicada em 4+ locais.
 *
 * O resultado é em centavos inteiros (01/01/2027): 7% de R$ 91,35 dava
 * R$ 84,9555, e a fração ia para o total da venda e para as parcelas.
 */
export function calculateFinalValue(
  totalValue: number,
  discount: number | null,
  discountType: string | null,
): number {
  return wholeCentsOrSame(discounted(totalValue, discount, discountType));
}

function discounted(
  totalValue: number,
  discount: number | null,
  discountType: string | null,
): number {
  if (!discount || !discountType) return totalValue;

  if (discountType === 'VALUE') {
    return totalValue - discount;
  }
  if (discountType === 'PERCENT') {
    return totalValue - totalValue * (discount / 100);
  }
  return totalValue;
}

/** Tamanhos de imagem disponíveis para produtos do orçamento */
export type ImageSize = 'small' | 'large';

/** Tamanho padrão para novas imagens de produto */
export const DEFAULT_IMAGE_SIZE: ImageSize = 'small';

/** Tamanho fallback para imagens sem imageSize definido (imagens não-originais) */
export const FALLBACK_IMAGE_SIZE: ImageSize = 'large';
