import type { SheetFormat } from '@prisma/client';

/**
 * A biblioteca de papéis (Maicol, 23/12/2026): papéis prontos que a empresa
 * escolhe numa lista e importa para o cadastro, como os produtos do setor na
 * primeira ativação. O papel importado é um papel comum: a empresa edita e
 * inativa à vontade. Sem custo nem preço (no LITE o papel não tem dinheiro).
 *
 * O código identifica o papel da biblioteca e não muda: um papel novo entra
 * com o próximo número. `setor` é o nome de fábrica do setor; a empresa que
 * não tem esse setor recebe o papel no primeiro setor de produção ativo.
 * A folha é inteira (sem área útil). Medidas em mm, em pé.
 */
export type LibraryPaper = {
  code: string;
  name: string;
  sector: string;
  grammage: number;
  sheetFormat: SheetFormat;
  /** Só no formato personalizado. */
  sheetWidth?: number;
  sheetHeight?: number;
};

const GRAFICA_RAPIDA = 'Gráfica Rápida';

export const PAPER_LIBRARY: LibraryPaper[] = [
  {
    code: 'BP-001',
    name: 'Sulfite 75 g A4',
    sector: GRAFICA_RAPIDA,
    grammage: 75,
    sheetFormat: 'A4',
  },
  {
    code: 'BP-002',
    name: 'Sulfite 75 g A3',
    sector: GRAFICA_RAPIDA,
    grammage: 75,
    sheetFormat: 'A3',
  },
  {
    code: 'BP-003',
    name: 'Couché 115 g A4',
    sector: GRAFICA_RAPIDA,
    grammage: 115,
    sheetFormat: 'A4',
  },
  {
    code: 'BP-004',
    name: 'Couché 115 g A3',
    sector: GRAFICA_RAPIDA,
    grammage: 115,
    sheetFormat: 'A3',
  },
  {
    code: 'BP-005',
    name: 'Couché 115 g 33x48',
    sector: GRAFICA_RAPIDA,
    grammage: 115,
    sheetFormat: 'CUSTOM',
    sheetWidth: 330,
    sheetHeight: 480,
  },
  {
    code: 'BP-006',
    name: 'Couché 170 g A4',
    sector: GRAFICA_RAPIDA,
    grammage: 170,
    sheetFormat: 'A4',
  },
  {
    code: 'BP-007',
    name: 'Couché 250 g A4',
    sector: GRAFICA_RAPIDA,
    grammage: 250,
    sheetFormat: 'A4',
  },
  {
    code: 'BP-008',
    name: 'Couché 250 g 33x48',
    sector: GRAFICA_RAPIDA,
    grammage: 250,
    sheetFormat: 'CUSTOM',
    sheetWidth: 330,
    sheetHeight: 480,
  },
  {
    code: 'BP-009',
    name: 'Adesivo 80 g A4',
    sector: GRAFICA_RAPIDA,
    grammage: 80,
    sheetFormat: 'A4',
  },
  {
    code: 'BP-010',
    name: 'Adesivo 80 g 33x48',
    sector: GRAFICA_RAPIDA,
    grammage: 80,
    sheetFormat: 'CUSTOM',
    sheetWidth: 330,
    sheetHeight: 480,
  },
  {
    code: 'BP-011',
    name: 'Fotográfico fosco 170 g A4',
    sector: GRAFICA_RAPIDA,
    grammage: 170,
    sheetFormat: 'A4',
  },
  {
    code: 'BP-012',
    name: 'Fotográfico brilho 170 g A4',
    sector: GRAFICA_RAPIDA,
    grammage: 170,
    sheetFormat: 'A4',
  },
  {
    code: 'BP-013',
    name: 'Adesivo fotográfico fosco 80 g A4',
    sector: GRAFICA_RAPIDA,
    grammage: 80,
    sheetFormat: 'A4',
  },
  {
    code: 'BP-014',
    name: 'Adesivo fotográfico brilho 80 g A4',
    sector: GRAFICA_RAPIDA,
    grammage: 80,
    sheetFormat: 'A4',
  },
];
