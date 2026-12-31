import { Prisma } from '@prisma/client';

/**
 * O que é a diferença entre o extrato e a conta em aberto (Maicol,
 * 31/12/2026): o sistema identifica sozinho, pelo sentido, e já escolhe a
 * categoria padrão da empresa, para ninguém preencher nada à mão. Quem
 * quiser, troca na tela.
 *
 * `difference` é o valor do extrato menos o da conta (com o acréscimo), em
 * centavos: positivo quando o banco movimentou mais do que a conta previa.
 */
export type DifferenceKind = {
  key:
    | 'INTEREST_RECEIVED'
    | 'DISCOUNT_GIVEN'
    | 'INTEREST_PAID'
    | 'DISCOUNT_RECEIVED';
  /** Como a diferença é chamada na tela e no aviso */
  label: string;
  /** '01' é receita e '02' é despesa, como na baixa com diferença */
  level1: '01' | '02';
  /** O nome da categoria na base de naturezas da empresa */
  category: string;
};

const KINDS: Record<DifferenceKind['key'], DifferenceKind> = {
  INTEREST_RECEIVED: {
    key: 'INTEREST_RECEIVED',
    label: 'Juros recebidos',
    level1: '01',
    category: 'Juros Recebidos',
  },
  DISCOUNT_GIVEN: {
    key: 'DISCOUNT_GIVEN',
    label: 'Desconto concedido',
    level1: '02',
    category: 'Descontos Concedidos',
  },
  INTEREST_PAID: {
    key: 'INTEREST_PAID',
    label: 'Juros pagos',
    level1: '02',
    category: 'Juros Pagos',
  },
  DISCOUNT_RECEIVED: {
    key: 'DISCOUNT_RECEIVED',
    label: 'Desconto recebido',
    level1: '01',
    category: 'Descontos Recebidos',
  },
};

export function differenceKindOf(
  kind: 'receivable' | 'payable',
  difference: number,
): DifferenceKind | null {
  if (!difference) return null;
  if (kind === 'receivable') {
    return difference > 0 ? KINDS.INTEREST_RECEIVED : KINDS.DISCOUNT_GIVEN;
  }
  return difference > 0 ? KINDS.INTEREST_PAID : KINDS.DISCOUNT_RECEIVED;
}

export type DifferenceSuggestion = {
  key: DifferenceKind['key'];
  label: string;
  natureId: string;
  categoryId: string;
  nature: string;
  category: string;
};

type Reader = {
  subCategory: {
    findFirst(args: Prisma.SubCategoryFindFirstArgs): Promise<unknown>;
  };
};

/**
 * A natureza e a categoria da empresa para a diferença, pelo nome da base
 * de naturezas. Nulo quando a empresa apagou ou renomeou a categoria: aí a
 * pessoa escolhe na tela, como antes.
 */
export async function differenceSuggestionOf(
  prisma: Reader,
  companyId: string,
  kind: DifferenceKind | null,
): Promise<DifferenceSuggestion | null> {
  if (!kind) return null;
  const found = (await prisma.subCategory.findFirst({
    where: {
      companyId,
      isActive: true,
      description: { equals: kind.category, mode: 'insensitive' },
      nature: { isActive: true, level1: kind.level1 },
    },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      description: true,
      natureId: true,
      nature: { select: { description: true } },
    },
  })) as {
    id: string;
    description: string | null;
    natureId: string;
    nature: { description: string | null };
  } | null;
  if (!found) return null;
  return {
    key: kind.key,
    label: kind.label,
    natureId: found.natureId,
    categoryId: found.id,
    nature: found.nature?.description ?? '',
    category: found.description ?? kind.category,
  };
}
