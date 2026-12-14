import {
  DEFAULT_BLEED_MM,
  PrintProduct,
  bleedOf,
  itemPrintCounts,
  printCounts,
  setupSheetsOf,
} from './print-count';

const A3 = {
  name: 'Couché 300 A3',
  sheetWidth: 297,
  sheetHeight: 420,
  usableWidth: null,
  usableHeight: null,
};
const A4 = {
  name: 'Sulfite 75 A4',
  sheetWidth: 210,
  sheetHeight: 297,
  usableWidth: null,
  usableHeight: null,
};

const product = (over: Partial<PrintProduct> = {}): PrintProduct => ({
  bleedMm: null,
  setupSheets: null,
  company: null,
  ...over,
});

const card = { width: 50, height: 90 };

describe('bleedOf: a sangria em uso e de onde vem (GR-1.1)', () => {
  it('item, depois produto, depois empresa, depois 2 mm', () => {
    const company = { printBleedMm: 3, printSetupSheets: null };
    expect(bleedOf({ bleedMm: 0 }, product({ bleedMm: 1, company }))).toEqual({
      mm: 0,
      source: 'ITEM',
    });
    expect(bleedOf(null, product({ bleedMm: 1, company }))).toEqual({
      mm: 1,
      source: 'PRODUCT',
    });
    expect(bleedOf(null, product({ company }))).toEqual({
      mm: 3,
      source: 'COMPANY',
    });
    expect(bleedOf(null, null)).toEqual({
      mm: DEFAULT_BLEED_MM,
      source: 'DEFAULT',
    });
  });

  it('as folhas de acerto: do produto, senão da empresa, senão nenhuma', () => {
    const company = { printBleedMm: null, printSetupSheets: 5 };
    expect(setupSheetsOf(product({ setupSheets: 2, company }))).toBe(2);
    expect(setupSheetsOf(product({ company }))).toBe(5);
    expect(setupSheetsOf(null)).toBe(0);
  });
});

describe('printCounts', () => {
  it('o exemplo da regra AP-1: cartão 5 × 9 em A3, sem sangria, 24 por folha e 42 folhas para mil', () => {
    const [count] = printCounts({
      piece: card,
      pieces: 1000,
      paper: A3,
      product: product({ bleedMm: 0 }),
      spec: null,
    });
    expect(count).toMatchObject({
      label: null,
      impressions: 1000,
      piecesPerSheet: 24,
      sheets: 42,
      setupSheets: 0,
      totalSheets: 42,
      bleedSource: 'PRODUCT',
    });
  });

  it('com a sangria padrão de 2 mm a peça ocupa 54 × 94 e cabem 21; o acerto soma', () => {
    const [count] = printCounts({
      piece: card,
      pieces: 1000,
      paper: A3,
      product: product({
        company: { printBleedMm: null, printSetupSheets: 3 },
      }),
      spec: null,
    });
    expect(count).toMatchObject({
      piecesPerSheet: 21,
      sheets: 48,
      setupSheets: 3,
      totalSheets: 51,
      bleedMm: 2,
      bleedSource: 'DEFAULT',
    });
  });

  it('sem papel na variação, não conta', () => {
    expect(
      printCounts({
        piece: card,
        pieces: 10,
        paper: null,
        product: product(),
        spec: null,
      }),
    ).toEqual([]);
  });

  it('peça que não cabe: zero por folha, sem total e sem acerto', () => {
    const [count] = printCounts({
      piece: { width: 500, height: 500 },
      pieces: 10,
      paper: A4,
      product: product({ setupSheets: 3 }),
      spec: null,
    });
    expect(count).toMatchObject({
      piecesPerSheet: 0,
      totalSheets: null,
      setupSheets: 0,
    });
    expect(count.warning).toBeTruthy();
  });
});

describe('itemPrintCounts: o item gravado', () => {
  it('lê a medida e as peças da linha, o papel da variação e a sangria do item', () => {
    const [count] = itemPrintCounts({
      quantity: 1,
      items: [{ width: 50, height: 90, quantity: 1000 }],
      variation: { paper: A3 },
      product: product(),
      printSpec: { bleedMm: 0 },
    });
    expect(count).toMatchObject({ piecesPerSheet: 24, sheets: 42 });
  });

  it('o item sem os campos de impressão do produto usa os padrões', () => {
    const [count] = itemPrintCounts({
      quantity: 1,
      items: [{ width: 50, height: 90, quantity: 1000 }],
      variation: { paper: A3 },
      product: null,
    });
    expect(count).toMatchObject({ piecesPerSheet: 21, bleedMm: 2 });
  });
});

describe('itemPrintCounts: acertos de 13/12/2026', () => {
  const item = {
    quantity: 1,
    items: [{ width: 50, height: 90, quantity: 1000 }],
    variation: { paper: A3 },
  };

  it('o produto que deixou de ser impresso não conta folhas, mesmo com papel', () => {
    expect(
      itemPrintCounts({
        ...item,
        product: { ...product(), structure: 'STANDARD' },
      }),
    ).toEqual([]);
    expect(
      itemPrintCounts({
        ...item,
        product: { ...product(), structure: 'SHEET' },
      }),
    ).toHaveLength(1);
  });

  it('as cores do offset acompanham a contagem', () => {
    const [count] = itemPrintCounts({
      ...item,
      product: { ...product(), structure: 'OFFSET' },
      printSpec: { frontColors: 4, backColors: 0 },
    });
    expect(count.label).toBe('4x0');
  });
});

// PRO com composição (18/11/2026): vale a linha de papel da composição, não
// a sangria e as folhas de acerto do produto
describe('itemPrintCounts: o item vendido pela composição', () => {
  it('conta pelo aproveitamento da linha de papel da composição', () => {
    const counts = itemPrintCounts({
      quantity: 1,
      items: [{ width: 50, height: 90, quantity: 1000 }],
      variation: { paper: A3 },
      product: product(),
      composition: {
        summary: [],
        sheets: [
          {
            label: 'Papel do miolo',
            sheetName: 'Couché 150 SRA3',
            perSheet: 18,
            sheets: 56,
            leftover: 8,
          },
        ],
      },
    });
    expect(counts).toEqual([
      expect.objectContaining({
        label: 'Papel do miolo',
        paperName: 'Couché 150 SRA3',
        piecesPerSheet: 18,
        sheets: 56,
        impressions: 1000,
        setupSheets: 0,
        totalSheets: 56,
        bleedSource: 'COMPOSITION',
        warning: null,
      }),
    ]);
  });

  it('a composição sem linha de papel não cai na contagem do produto', () => {
    expect(
      itemPrintCounts({
        quantity: 1,
        items: [{ width: 50, height: 90, quantity: 1000 }],
        variation: { paper: A3 },
        product: product(),
        composition: { summary: [] },
      }),
    ).toEqual([]);
  });

  it('a peça que não cabe na folha avisa', () => {
    const [count] = itemPrintCounts({
      composition: {
        sheets: [
          {
            label: 'Papel',
            sheetName: 'A4',
            perSheet: 0,
            sheets: 0,
            leftover: 0,
          },
        ],
      },
    });
    expect(count).toMatchObject({
      warning: expect.any(String),
      totalSheets: null,
    });
  });
});
