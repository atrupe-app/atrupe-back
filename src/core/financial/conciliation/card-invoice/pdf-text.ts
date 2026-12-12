/**
 * O texto do PDF da fatura (CX-7), em dois jeitos: a sequência do arquivo
 * (para as datas e o resumo) e as linhas da página com a posição de cada
 * pedaço (para as colunas das transações). A senha só abre o arquivo: não é
 * guardada em lugar nenhum.
 */

export type PdfPiece = { x: number; text: string };
export type PdfRow = { page: number; y: number; pieces: PdfPiece[] };
export type PdfText = { text: string; rows: PdfRow[] };

export class PdfPasswordError extends Error {
  constructor(readonly wrong: boolean) {
    super(
      wrong
        ? 'A senha da fatura não confere'
        : 'A fatura tem senha: digite a senha do PDF',
    );
  }
}

// Dois pedaços com até esta diferença de altura são a mesma linha: o banco
// escreve o valor em dólar meio ponto abaixo do resto
const SAME_ROW = 1.5;

type TextItem = { str?: string; transform?: number[]; hasEOL?: boolean };

/** Agrupa os pedaços da página pela altura, de cima para baixo. */
export function rowsOf(page: number, items: TextItem[]): PdfRow[] {
  const pieces = items
    .filter((item) => typeof item.str === 'string' && item.transform)
    .map((item) => ({
      x: item.transform![4],
      y: item.transform![5],
      text: item.str!,
    }))
    .filter((item) => item.text.trim() !== '')
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: PdfRow[] = [];
  for (const piece of pieces) {
    const row = rows.find((item) => Math.abs(item.y - piece.y) <= SAME_ROW);
    if (row) row.pieces.push({ x: piece.x, text: piece.text });
    else
      rows.push({
        page,
        y: piece.y,
        pieces: [{ x: piece.x, text: piece.text }],
      });
  }
  for (const row of rows) row.pieces.sort((a, b) => a.x - b.x);
  return rows.sort((a, b) => b.y - a.y);
}

export async function readPdf(
  data: Buffer,
  password?: string | null,
): Promise<PdfText> {
  // O unpdf é ESM com saída CommonJS: carregado só aqui, na importação
  const { getDocumentProxy } = await import('unpdf');
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
  try {
    pdf = await getDocumentProxy(new Uint8Array(data), {
      password: password || undefined,
      verbosity: 0,
    });
  } catch (error) {
    const name = (error as { name?: string })?.name;
    if (name === 'PasswordException') {
      throw new PdfPasswordError(!!password);
    }
    throw error;
  }
  let text = '';
  const rows: PdfRow[] = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    const content = await page.getTextContent();
    const items = content.items as TextItem[];
    text += `${items.map((item) => (item.str ?? '') + (item.hasEOL ? '\n' : '')).join('')}\n`;
    rows.push(...rowsOf(number, items));
  }
  await pdf.destroy();
  return { text, rows };
}
