import { PdfRow, PdfText } from './pdf-text';

/**
 * A leitura da fatura do cartão de crédito do Santander (CX-7). O banco
 * imprime uma linha por transação: a data (DD-MM-AAAA), a descrição com a
 * cidade, as colunas da moeda de origem e, na coluna "R$", o valor em reais.
 * Compra no exterior vem com a linha do IOF logo abaixo; a parcela traz
 * "PARC 02/03" e a data da compra original; o pagamento vem negativo.
 */

export class CardInvoiceError extends Error {}

export type CardInvoiceLine = {
  /** O dia que a linha entra na conta do cartão (AAAA-MM-DD) */
  date: string;
  /** O dia que o banco imprimiu: o da compra, na parcela */
  purchaseDate: string;
  /** Da conta do cartão: a compra sai (negativo), o pagamento entra */
  amount: number;
  description: string;
  memo: string;
  card: string | null;
  installment: { number: number; total: number } | null;
  /** O IOF somado à compra, em centavos */
  iof: number;
  fitId: string;
};

export type CardInvoice = {
  issuer: 'SANTANDER';
  closingDate: string;
  dueDate: string;
  nextClosingDate: string | null;
  previousBalance: number;
  payments: number;
  charges: number;
  total: number;
  minimumPayment: number | null;
  lines: CardInvoiceLine[];
};

const DATE_ROW = /^(\d{2})-(\d{2})-(\d{4})$/;
const MONEY = /^-?\d{1,3}(\.\d{3})*,\d{2}$/;
// A coluna "R$" da tabela de transações: à direita da coluna "US$" e à
// esquerda da cotação do dólar
const REAIS_FROM = 455;
const REAIS_TO = 520;
// A descrição começa depois da data
const DESCRIPTION_FROM = 50;
const CARD_NUMBER = /\b\d{4} X{4} X{4} (\d{4})\b/;
const INSTALLMENT = /PARC\s+(\d{2})\/(\d{2})/;
const IOF = /^IOF DESPESA NO EXTERIOR/i;

/** "1.234,56" → 123456 centavos */
export const centsOf = (value: string) => {
  const negative = value.trim().startsWith('-');
  const digits = value.replace(/[^\d]/g, '');
  const cents = Number(digits);
  return negative ? -cents : cents;
};

const isoOf = (day: string) => {
  const [d, m, y] = day.split(/[/-]/);
  return `${y}-${m}-${d}`;
};

const brOf = (iso: string) => iso.split('-').reverse().join('/');

const find = (text: string, pattern: RegExp) => pattern.exec(text)?.[1] ?? null;

export const isSantander = (text: string) =>
  /santander/i.test(text) && /Data do Fechamento da Fatura/i.test(text);

/** O resumo: anterior − pagamentos + despesas = total. */
function summaryOf(text: string) {
  const flat = text.replace(/\s+/g, ' ');
  const match =
    /Fatura Anterior (-?[\d.,]+) - Pagamentos\/Cr[ée]ditos (-?[\d.,]+) = Saldo (-?[\d.,]+) \+ Despesas\/D[ée]bitos (-?[\d.,]+) = Total (-?[\d.,]+)/i.exec(
      flat,
    );
  if (!match) {
    throw new CardInvoiceError(
      'Não encontrei o resumo da fatura (fatura anterior, pagamentos, despesas e total)',
    );
  }
  const minimum = /Pagamento M[íi]nimo (-?[\d.,]+)/i.exec(flat)?.[1] ?? null;
  return {
    previousBalance: centsOf(match[1]),
    payments: centsOf(match[2]),
    charges: centsOf(match[4]),
    total: centsOf(match[5]),
    minimumPayment: minimum ? centsOf(minimum) : null,
  };
}

const rowText = (row: PdfRow) =>
  row.pieces
    .map((piece) => piece.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

const reaisOf = (row: PdfRow) => {
  const piece = row.pieces.find(
    (item) =>
      item.x >= REAIS_FROM &&
      item.x <= REAIS_TO &&
      MONEY.test(item.text.trim()),
  );
  return piece ? centsOf(piece.text) : null;
};

/** A descrição e a cidade, sem as colunas de moeda. */
const descriptionOf = (row: PdfRow) =>
  row.pieces
    .filter((piece) => piece.x >= DESCRIPTION_FROM && piece.x < 300)
    .map((piece) => piece.text)
    .join(' ')
    .replace(/\\/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

type Raw = {
  day: string;
  description: string;
  cents: number;
  card: string | null;
  iof: number;
};

/** As transações, cartão a cartão, na ordem da fatura. */
function transactionsOf(rows: PdfRow[]) {
  const raws: Raw[] = [];
  let card: string | null = null;
  let page = 0;
  let inTable = false;
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (row.page !== page) {
      page = row.page;
      inTable = false;
    }
    const text = rowText(row);
    // O cabeçalho de cada página repete o número do titular: só depois do
    // título da tabela o número do cartão abre a seção dele
    if (/Demonstrativo de Transa[çc][õo]es/i.test(text)) {
      inTable = true;
      continue;
    }
    if (!inTable) continue;
    const first = row.pieces[0]?.text.trim() ?? '';
    const date = DATE_ROW.exec(first);
    if (!date) {
      const number = CARD_NUMBER.exec(text);
      if (number) card = number[1];
      continue;
    }
    let cents = reaisOf(row);
    // A descrição longa quebra a linha: o valor vem numa das seguintes
    for (let ahead = 1; cents === null && ahead <= 2; ahead++) {
      const next = rows[index + ahead];
      if (!next || next.page !== row.page) break;
      if (DATE_ROW.test(next.pieces[0]?.text.trim() ?? '')) break;
      cents = reaisOf(next);
    }
    if (cents === null) {
      throw new CardInvoiceError(
        `Não encontrei o valor da linha de ${date[1]}/${date[2]}/${date[3]}: ${descriptionOf(row)}`,
      );
    }
    const description = descriptionOf(row);
    const day = isoOf(first);
    if (IOF.test(description)) {
      const previous = raws[raws.length - 1];
      if (previous && previous.card === card) {
        previous.iof += cents;
        previous.cents += cents;
        continue;
      }
    }
    raws.push({ day, description, cents, card, iof: 0 });
  }
  return raws;
}

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();

/**
 * Lê a fatura do Santander. Confere a soma das linhas com o resumo do banco:
 * se não bater, recusa, para nenhuma compra ficar de fora.
 */
export function parseSantander({ text, rows }: PdfText): CardInvoice {
  const dueDate = find(text, /Data de Vencimento:\s*(\d{2}\/\d{2}\/\d{4})/i);
  const closingDate = find(
    text,
    /Data do Fechamento da Fatura:\s*(\d{2}\/\d{2}\/\d{4})/i,
  );
  if (!dueDate || !closingDate) {
    throw new CardInvoiceError(
      'Não encontrei as datas de vencimento e de fechamento da fatura',
    );
  }
  const next = find(
    text.replace(/\s+/g, ' '),
    /fechamento da pr[óo]xima fatura:\s*(\d{2}\/\d{2}\/\d{4})/i,
  );
  const summary = summaryOf(text);
  const closing = isoOf(closingDate);
  const raws = transactionsOf(rows).filter((raw) => raw.cents !== 0);

  const charges = raws
    .filter((raw) => raw.cents > 0)
    .reduce((sum, raw) => sum + raw.cents, 0);
  const credits = -raws
    .filter((raw) => raw.cents < 0)
    .reduce((sum, raw) => sum + raw.cents, 0);
  if (charges !== summary.charges || credits !== summary.payments) {
    const reais = (cents: number) =>
      (cents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 });
    throw new CardInvoiceError(
      `A soma das linhas não bate com o resumo da fatura: despesas ${reais(charges)} (o banco diz ${reais(summary.charges)}), pagamentos e créditos ${reais(credits)} (o banco diz ${reais(summary.payments)})`,
    );
  }

  const seen = new Map<string, number>();
  const lines = raws.map((raw): CardInvoiceLine => {
    const parcel = INSTALLMENT.exec(raw.description);
    const installment = parcel
      ? { number: Number(parcel[1]), total: Number(parcel[2]) }
      : null;
    // A partir da segunda parcela, a data impressa é a da compra original:
    // a parcela entra no fechamento da fatura em que ela vem
    const date = installment && installment.number > 1 ? closing : raw.day;
    const memo = [
      raw.description,
      raw.card ? `cartão final ${raw.card}` : null,
      date !== raw.day ? `compra em ${brOf(raw.day)}` : null,
      raw.iof ? 'com IOF' : null,
    ]
      .filter(Boolean)
      .join(' · ');
    // A mesma fatura importada de novo dá a mesma chave (CX-6.5)
    const key = [
      'SANTANDER',
      closing,
      raw.card ?? '',
      raw.day,
      raw.cents,
      normalize(raw.description),
    ].join('|');
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return {
      date,
      purchaseDate: raw.day,
      amount: -raw.cents,
      description: raw.description,
      memo,
      card: raw.card,
      installment,
      iof: raw.iof,
      fitId: `${key}|${count}`.slice(0, 250),
    };
  });

  return {
    issuer: 'SANTANDER',
    closingDate: closing,
    dueDate: isoOf(dueDate),
    nextClosingDate: next ? isoOf(next) : null,
    ...summary,
    lines,
  };
}
