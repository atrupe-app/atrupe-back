import { PdfRow, rowsOf } from './pdf-text';
import {
  CardInvoiceError,
  centsOf,
  isSantander,
  parseSantander,
} from './santander';

// Uma fatura inventada, no desenho da do Santander: a data em x=18, a
// descrição a partir de x=66, a moeda de origem, o dólar meio ponto abaixo, o
// valor em reais na coluna de x≈480 e a cotação em x=539
let y = 800;
const row = (page: number, ...pieces: [number, string][]): PdfRow => {
  y -= 10;
  return { page, y, pieces: pieces.map(([x, text]) => ({ x, text })) };
};
const national = (page: number, date: string, text: string, reais: string) =>
  row(page, [18, date], [66, text], [480, reais]);

const header = (page: number) => [
  row(page, [15, '5546 XXXX XXXX 1111']),
  row(page, [18, 'Demonstrativo de Transações']),
];

const TEXT = `Banco Santander (Brasil) S.A.
Data de Vencimento: 30/11/2026 Data do Fechamento da Fatura: 23/11/2026
Pagamento Mínimo
100,00
Fatura Anterior
1.000,00 - Pagamentos/Créditos
1.010,00 =
Saldo
-10,00 +
Despesas/Débitos
1.360,25 =
Total
1.350,25
Data prevista para o fechamento da próxima fatura: 22/12/2026`;

function invoiceRows() {
  y = 800;
  return [
    ...header(1),
    row(1, [66, 'FULANO DE TAL'], [98, '5546 XXXX XXXX 1111']),
    row(1, [18, 'Transações Nacionais']),
    national(1, '24-10-2026', 'PAGAMENTO DE FATURA', '-1.000,00'),
    national(1, '03-11-2026', 'PADARIA DO BAIRRO CIDADE\\', '50,00'),
    national(1, '23-11-2026', 'ANUIDADE DIFERENCIADA', '0,00'),
    row(1, [18, 'Transações Internacionais']),
    row(
      1,
      [18, '31-10-2026'],
      [66, 'HOTEL EXTERIOR'],
      [220, 'CIDADE\\'],
      [321, '1.000,00'],
      [368, 'MXN'],
      [489, '300,00'],
      [539, '5,75'],
    ),
    national(1, '31-10-2026', 'IOF DESPESA NO EXTERIOR', '10,50'),
    // A página seguinte repete o titular no cabeçalho e continua o adicional
    row(1, [66, '@ FULANO DE TAL'], [106, '5581 XXXX XXXX 2222']),
    national(1, '25-05-2026', 'LOJA PARC 06/12CIDADE\\', '100,00'),
    ...header(2),
    national(2, '20-11-2026', 'LOJA NOVA PARC 01/03CIDADE\\', '200,00'),
    // A descrição longa quebra: o valor vem na linha de baixo
    row(2, [18, '27-10-2026'], [66, 'ANUNCIO ONLINE CIDADE\\']),
    row(2, [66, 'ANUNCIO']),
    row(2, [480, '599,75']),
    national(2, '28-10-2026', 'MERCADO ONLINE', '-10,00'),
    national(2, '29-10-2026', 'PADARIA DO BAIRRO CIDADE\\', '50,00'),
    national(2, '29-10-2026', 'PADARIA DO BAIRRO CIDADE\\', '50,00'),
    row(2, [18, 'Total em R$'], [480, '1.360,25']),
  ];
}

describe('fatura do cartão do Santander (CX-7)', () => {
  it('lê as datas, o resumo e as linhas, e a soma bate com o banco', () => {
    const invoice = parseSantander({ text: TEXT, rows: invoiceRows() });
    expect(invoice).toMatchObject({
      closingDate: '2026-11-23',
      dueDate: '2026-11-30',
      nextClosingDate: '2026-12-22',
      previousBalance: 100000,
      payments: 101000,
      charges: 136025,
      total: 135025,
      minimumPayment: 10000,
    });
    // A anuidade zerada não vira linha
    expect(invoice.lines).toHaveLength(9);
  });

  it('o pagamento entra no cartão e a compra sai', () => {
    const { lines } = parseSantander({ text: TEXT, rows: invoiceRows() });
    expect(lines[0]).toMatchObject({ amount: 100000, card: '1111' });
    expect(lines[1]).toMatchObject({ amount: -5000, card: '1111' });
  });

  it('soma o IOF na compra do exterior', () => {
    const { lines } = parseSantander({ text: TEXT, rows: invoiceRows() });
    const hotel = lines.find((line) => line.description.startsWith('HOTEL'));
    expect(hotel).toMatchObject({ amount: -31050, iof: 1050 });
    expect(hotel!.memo).toContain('com IOF');
    expect(lines.some((line) => line.description.startsWith('IOF'))).toBe(
      false,
    );
  });

  it('o cartão adicional vale até a próxima seção, mesmo na outra página', () => {
    const { lines } = parseSantander({ text: TEXT, rows: invoiceRows() });
    const nova = lines.find((line) => line.description.startsWith('LOJA NOVA'));
    expect(nova!.card).toBe('2222');
    expect(nova!.memo).toContain('cartão final 2222');
  });

  it('a parcela antiga entra no fechamento; a primeira, na data da compra', () => {
    const { lines } = parseSantander({ text: TEXT, rows: invoiceRows() });
    const old = lines.find((line) => line.description.startsWith('LOJA PARC'));
    expect(old).toMatchObject({
      date: '2026-11-23',
      purchaseDate: '2026-05-25',
      installment: { number: 6, total: 12 },
    });
    expect(old!.memo).toContain('compra em 25/05/2026');
    const first = lines.find((line) =>
      line.description.startsWith('LOJA NOVA'),
    );
    expect(first).toMatchObject({
      date: '2026-11-20',
      installment: { number: 1, total: 3 },
    });
  });

  it('acha o valor da descrição que quebrou a linha', () => {
    const { lines } = parseSantander({ text: TEXT, rows: invoiceRows() });
    expect(
      lines.find((line) => line.description.startsWith('ANUNCIO')),
    ).toMatchObject({ amount: -59975 });
  });

  it('a mesma fatura dá as mesmas chaves, e as compras iguais não se confundem', () => {
    const first = parseSantander({ text: TEXT, rows: invoiceRows() });
    const again = parseSantander({ text: TEXT, rows: invoiceRows() });
    expect(again.lines.map((line) => line.fitId)).toEqual(
      first.lines.map((line) => line.fitId),
    );
    expect(new Set(first.lines.map((line) => line.fitId)).size).toBe(
      first.lines.length,
    );
  });

  it('recusa quando a soma das linhas não bate com o resumo', () => {
    const rows = invoiceRows().filter(
      (item) => !item.pieces.some((piece) => piece.text === 'MERCADO ONLINE'),
    );
    expect(() => parseSantander({ text: TEXT, rows })).toThrow(
      CardInvoiceError,
    );
    expect(() => parseSantander({ text: TEXT, rows })).toThrow(
      /não bate com o resumo/,
    );
  });

  it('recusa a fatura sem as datas', () => {
    expect(() =>
      parseSantander({ text: 'Banco Santander', rows: invoiceRows() }),
    ).toThrow(/datas de vencimento e de fechamento/);
  });

  it('reconhece a fatura do Santander e os valores do banco', () => {
    expect(isSantander(TEXT)).toBe(true);
    expect(isSantander('Outro banco · Data do Fechamento da Fatura')).toBe(
      false,
    );
    expect(centsOf('1.234,56')).toBe(123456);
    expect(centsOf('-0,02')).toBe(-2);
  });
});

describe('linhas do PDF', () => {
  it('junta os pedaços da mesma altura, com meio ponto de folga', () => {
    const rows = rowsOf(1, [
      { str: '31-10-2026', transform: [1, 0, 0, 1, 18, 372] },
      { str: '8,90', transform: [1, 0, 0, 1, 435, 371] },
      { str: '51,18', transform: [1, 0, 0, 1, 489, 372] },
      { str: '01-11-2026', transform: [1, 0, 0, 1, 18, 362] },
      { str: ' ', transform: [1, 0, 0, 1, 60, 362] },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0].pieces.map((piece) => piece.text)).toEqual([
      '31-10-2026',
      '8,90',
      '51,18',
    ]);
    expect(rows[1].pieces).toHaveLength(1);
  });
});
