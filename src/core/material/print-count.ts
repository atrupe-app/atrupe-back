import { Prisma } from '@prisma/client';
import {
  PIECE_DOES_NOT_FIT,
  SheetCount,
  SheetCountPaper,
  sheetCountOf,
} from './sheet-count';

/**
 * A contagem de folhas da gráfica rápida no LITE (12/11/2026), sem custo:
 *
 * - **sangria variável (GR-1.1):** a peça ocupa a folha com a sangria dos
 *   dois lados. Vale a do item, senão a do produto, senão a da empresa,
 *   senão 2 mm por lado;
 * - **folhas de acerto:** as folhas que a máquina gasta para acertar, por
 *   trabalho, somadas às do pedido. Do produto, senão da empresa, senão
 *   nenhuma.
 *
 * O padrão era do setor; passou para a empresa em 27/11/2026 (Maicol): a
 * gráfica é ligada na empresa, fora dos setores.
 *
 * Medidas em mm.
 */

export const DEFAULT_BLEED_MM = 2;

/** O que a contagem lê da empresa, junto do produto. */
export const PRINT_PRODUCT_RELATIONS = {
  company: { select: { printBleedMm: true, printSetupSheets: true } },
} satisfies Prisma.ProductInclude;

/** O produto como a contagem lê, para os selects do item. */
export const PRINT_PRODUCT_SELECT = {
  structure: true,
  bleedMm: true,
  setupSheets: true,
  ...PRINT_PRODUCT_RELATIONS,
} satisfies Prisma.ProductSelect;

/** COMPOSITION: o item vendido pela composição do PRO (18/11/2026) */
export type BleedSource =
  | 'ITEM'
  | 'PRODUCT'
  | 'COMPANY'
  | 'DEFAULT'
  | 'COMPOSITION';

/**
 * O aproveitamento da folha que a composição do PRO calculou na venda
 * (18/11/2026): a linha de papel, com a margem e o espaço dela. Fica no
 * `composition` do item, sem custo.
 */
export type CompositionSheet = {
  /** A linha de papel da composição */
  label: string;
  sheetName: string;
  perSheet: number;
  sheets: number;
  leftover: number;
};

/** O que o item do orçamento guarda (`quotation_products.printSpec`). */
export type PrintSpec = {
  /** Sangria por lado só neste item; nulo = a do produto */
  bleedMm?: number | null;
  /** As cores do trabalho offset, na frente e no verso (ex.: 4 e 0) */
  frontColors?: number | null;
  backColors?: number | null;
};

/** "4x0": as cores gravadas no item; nulo sem elas. */
export function colorsLabelOf(spec: PrintSpec | null | undefined) {
  const front = spec?.frontColors;
  const back = spec?.backColors;
  if (!isNumber(front) || !isNumber(back)) return null;
  return `${Math.max(0, Math.floor(front))}x${Math.max(0, Math.floor(back))}`;
}

/** O produto como a contagem lê. */
export type PrintProduct = {
  /** O tipo do produto: só o impresso (Gráfica e Offset) conta folhas */
  structure?: string | null;
  bleedMm: number | null;
  setupSheets: number | null;
  company?: {
    printBleedMm: number | null;
    printSetupSheets: number | null;
  } | null;
};

export type PrintCount = SheetCount & {
  /** A parte impressa; nulo no produto de uma peça só */
  label: string | null;
  /** Peças que vão para a folha */
  impressions: number;
  bleedMm: number;
  bleedSource: BleedSource;
  setupSheets: number;
  /** Folhas do pedido mais as de acerto; nulo quando não dá para contar */
  totalSheets: number | null;
};

const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** A sangria em uso e de onde ela vem (o item mostra as duas coisas). */
export function bleedOf(
  spec: PrintSpec | null | undefined,
  product: PrintProduct | null | undefined,
): { mm: number; source: BleedSource } {
  if (isNumber(spec?.bleedMm) && spec.bleedMm >= 0) {
    return { mm: spec.bleedMm, source: 'ITEM' };
  }
  if (isNumber(product?.bleedMm) && product.bleedMm >= 0) {
    return { mm: product.bleedMm, source: 'PRODUCT' };
  }
  const company = product?.company?.printBleedMm;
  if (isNumber(company) && company >= 0) {
    return { mm: company, source: 'COMPANY' };
  }
  return { mm: DEFAULT_BLEED_MM, source: 'DEFAULT' };
}

export function setupSheetsOf(product: PrintProduct | null | undefined) {
  const value = isNumber(product?.setupSheets)
    ? product.setupSheets
    : product?.company?.printSetupSheets;
  return isNumber(value) && value > 0 ? Math.floor(value) : 0;
}

/**
 * As contagens do pedido (uma lista: uma contagem por papel). A peça é o
 * tamanho final (o da proposta); na folha ela entra com a sangria.
 */
export function printCounts(input: {
  piece: { width?: number | null; height?: number | null };
  pieces: number;
  paper: SheetCountPaper | null;
  product: PrintProduct | null;
  spec: PrintSpec | null;
}): PrintCount[] {
  if (!input.paper) return [];
  // O produto que deixou de ser impresso guarda o papel na variação, mas
  // não conta mais folhas (13/12/2026)
  const structure = input.product?.structure;
  if (structure && structure !== 'SHEET' && structure !== 'OFFSET') return [];
  const bleed = bleedOf(input.spec, input.product);
  const setupSheets = setupSheetsOf(input.product);
  const grow = (value?: number | null) =>
    isNumber(value) && value > 0 ? value + 2 * bleed.mm : null;
  const piece = {
    width: grow(input.piece.width),
    height: grow(input.piece.height),
  };
  const impressions = Math.max(0, input.pieces || 0);
  const count = sheetCountOf(piece, input.paper, impressions);
  const counted = (count.piecesPerSheet ?? 0) > 0 && count.sheets !== null;
  return [
    {
      ...count,
      label: null,
      impressions,
      bleedMm: bleed.mm,
      bleedSource: bleed.source,
      setupSheets: counted ? setupSheets : 0,
      totalSheets: counted ? count.sheets! + setupSheets : null,
    },
  ];
}

/** O item do orçamento e da O.S. como a contagem lê. */
export type PrintCountItem = {
  quantity?: number | null;
  items?:
    | {
        width?: number | null;
        height?: number | null;
        quantity?: number | null;
      }[]
    | null;
  variation?: { paper?: SheetCountPaper | null } | null;
  product?: Partial<PrintProduct> | null;
  printSpec?: unknown;
  /** As escolhas da composição (PRO); presente no item vendido por ela */
  composition?: unknown;
};

/** A contagem que a composição calculou, no formato da do LITE. */
export function compositionPrintCounts(
  sheets: CompositionSheet[],
): PrintCount[] {
  return sheets.map((sheet) => {
    const fits = sheet.perSheet > 0;
    return {
      paperName: sheet.sheetName,
      piecesPerSheet: sheet.perSheet,
      sheets: sheet.sheets,
      warning: fits ? null : PIECE_DOES_NOT_FIT,
      label: sheet.label,
      impressions: Math.max(0, sheet.sheets * sheet.perSheet - sheet.leftover),
      bleedMm: 0,
      bleedSource: 'COMPOSITION' as const,
      setupSheets: 0,
      totalSheets: fits ? sheet.sheets : null,
    };
  });
}

/** As contagens do item gravado: a linha dá a medida e as peças. */
export function itemPrintCounts(item: PrintCountItem): PrintCount[] {
  // Vendido pela composição (PRO): vale o aproveitamento da linha de papel
  // dela, não a sangria e as folhas de acerto do produto, que divergiriam
  // sem ninguém ver (18/11/2026). O item gravado antes disso não tem a
  // contagem e fica sem ela até ser salvo de novo
  const composition = item.composition as {
    sheets?: CompositionSheet[];
  } | null;
  if (composition && typeof composition === 'object') {
    return compositionPrintCounts(
      Array.isArray(composition.sheets) ? composition.sheets : [],
    );
  }
  const line = item.items?.[0];
  const product = item.product;
  // As cores escolhidas no item (offset) acompanham a contagem: a O.S., a
  // proposta e a ficha mostram "4x4 · papel" (13/12/2026)
  const colors = colorsLabelOf(item.printSpec as PrintSpec | null);
  return printCounts({
    piece: { width: line?.width ?? null, height: line?.height ?? null },
    pieces: line?.quantity || item.quantity || 1,
    paper: item.variation?.paper ?? null,
    product: product && 'bleedMm' in product ? (product as PrintProduct) : null,
    spec: (item.printSpec as PrintSpec | null) ?? null,
  }).map((count) => (colors ? { ...count, label: colors } : count));
}
