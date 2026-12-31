import { calendarDayWhere, inCalendarDays } from './calendar-day';
import {
  installmentListWhere,
  pageInstallmentDays,
  payableSearchWhere,
  receivableSearchWhere,
} from './installment-list-filter';

describe('a busca das listas e dos totais (um lugar só)', () => {
  const like = (search: string) => ({ contains: search, mode: 'insensitive' });

  it('a receber: cliente, descrição, referência, natureza e categoria', () => {
    expect(receivableSearchWhere('placa')).toEqual([
      { client: { name: like('placa') } },
      { description: like('placa') },
      { reference: like('placa') },
      { nature: { description: like('placa') } },
      { subCategory: { description: like('placa') } },
    ]);
  });

  it('a pagar: o fornecedor também, que a lista não procurava', () => {
    expect(payableSearchWhere('gráfica')).toEqual([
      { supplier: { name: like('gráfica') } },
      { client: { name: like('gráfica') } },
      { description: like('gráfica') },
      { reference: like('gráfica') },
      { nature: { description: like('gráfica') } },
      { subCategory: { description: like('gráfica') } },
    ]);
  });

  it('um número procura também pelo número da venda', () => {
    expect(receivableSearchWhere('1520')).toContainEqual({
      quotation: { quotationNumber: 1520 },
    });
    expect(payableSearchWhere('1520')).toContainEqual({
      quotation: { quotationNumber: 1520 },
    });
  });
});

const OUTUBRO = { start: '2026-10-01', end: '2026-10-31' };

describe('installmentListWhere (filtros de Contas a receber e a pagar)', () => {
  it('sem filtro agrupa por vencimento, do mais novo ao mais antigo', () => {
    const r = installmentListWhere({} as any);
    expect(r.field).toBe('dueDate');
    expect(r.sort).toBe('desc');
    expect(r.where).toEqual({});
  });

  it('o período vale o dia inteiro nas duas pontas', () => {
    const r = installmentListWhere({
      startDate: new Date('2026-10-01'),
      endDate: new Date('2026-10-31'),
    } as any);
    // Os dias de calendário (calendar-day.ts): os instantes do fuso da
    // operação, mais a data "só dia" do primeiro dia e menos a do dia
    // seguinte ao último
    expect(r.where).toEqual({
      AND: [calendarDayWhere('dueDate', OUTUBRO)],
    });
    expect(calendarDayWhere('dueDate', OUTUBRO)).toEqual({
      OR: [
        {
          dueDate: {
            gte: new Date('2026-10-01T03:00:00.000Z'),
            lte: new Date('2026-11-01T02:59:59.999Z'),
            not: new Date('2026-11-01T00:00:00.000Z'),
          },
        },
        { dueDate: new Date('2026-10-01T00:00:00.000Z') },
      ],
    });
  });

  it('a baixa das 21h30 do último dia entra no período; a do dia seguinte não', () => {
    // 21h30 de 31/10 no Brasil = 00h30 de 01/11 em UTC
    expect(inCalendarDays('2026-11-01T00:30:00.000Z', OUTUBRO)).toBe(true);
    expect(inCalendarDays('2026-11-02T00:30:00.000Z', OUTUBRO)).toBe(false);
  });

  it('por data de pagamento, como no Fluxo: as pagas e as provisionadas', () => {
    const r = installmentListWhere({ dateType: 'paidDate' } as any);
    expect(r.field).toBe('paidDate');
    expect(r.where).toEqual({
      AND: [
        {
          OR: [{ provisionDate: { not: null } }, { paidDate: { not: null } }],
        },
      ],
    });
  });

  it('o período da visão por pagamento vale pelo provisionDate, senão pelo paidDate', () => {
    const r = installmentListWhere({
      dateType: 'paidDate',
      startDate: new Date('2026-10-01'),
      endDate: new Date('2026-10-31'),
    } as any);
    expect(r.where).toEqual({
      AND: [
        {
          OR: [
            calendarDayWhere('provisionDate', OUTUBRO),
            {
              AND: [
                { provisionDate: null },
                calendarDayWhere('paidDate', OUTUBRO),
              ],
            },
          ],
        },
      ],
    });
  });

  it('conta e ordem crescente', () => {
    const r = installmentListWhere({ bankAccountId: 'c1', sort: 'asc' } as any);
    expect(r.where).toEqual({ bankAccountId: 'c1' });
    expect(r.sort).toBe('asc');
  });
});

describe('pageInstallmentDays (a página da lista é de dias)', () => {
  const row = (
    id: string,
    dates: { due?: string; paid?: string; provision?: string },
  ) => ({
    id,
    dueDate: new Date(dates.due ?? '2026-10-01T03:00:00.000Z'),
    paidDate: dates.paid ? new Date(dates.paid) : null,
    provisionDate: dates.provision ? new Date(dates.provision) : null,
  });

  it('o pagamento gravado com hora cai no dia dele, não num grupo só seu', () => {
    const { total, days } = pageInstallmentDays(
      [
        row('a', { paid: '2026-10-28T03:00:00.000Z' }),
        row('b', { paid: '2026-10-28T11:41:43.089Z' }),
        row('c', { paid: '2026-10-29T03:00:00.000Z' }),
      ],
      'paidDate',
      'desc',
      1,
      10,
    );
    expect(total).toBe(2);
    expect(days.map((day) => day.ids)).toEqual([['c'], ['a', 'b']]);
    // A data do grupo é a meia-noite UTC do dia, que a tela lê em UTC
    expect(days[1].date.toISOString()).toBe('2026-10-28T00:00:00.000Z');
  });

  it('o pagamento das 21h30 fica no grupo do próprio dia, e não no do seguinte', () => {
    const { days } = pageInstallmentDays(
      [
        // 21h30 de 28/10 no Brasil = 00h30 de 29/10 em UTC
        row('noite', { paid: '2026-10-29T00:30:00.000Z' }),
        row('manha', { paid: '2026-10-28T12:00:00.000Z' }),
        // a data "só dia" de 29/10
        row('dia29', { paid: '2026-10-29T00:00:00.000Z' }),
      ],
      'paidDate',
      'asc',
      1,
      10,
    );
    expect(days.map((day) => [day.key, day.ids])).toEqual([
      ['2026-10-28', ['noite', 'manha']],
      ['2026-10-29', ['dia29']],
    ]);
  });

  it('a provisionada entra pelo provisionDate, e a compensada também', () => {
    const { days } = pageInstallmentDays(
      [
        row('provisionada', { provision: '2026-10-20T03:00:00.000Z' }),
        row('compensada', {
          provision: '2026-10-20T03:00:00.000Z',
          paid: '2026-10-25T03:00:00.000Z',
        }),
      ],
      'paidDate',
      'asc',
      1,
      10,
    );
    expect(days).toHaveLength(1);
    expect(days[0].ids).toEqual(['provisionada', 'compensada']);
  });

  it('pagina os dias na ordem pedida e conta todos', () => {
    const rows = ['01', '02', '03', '04', '05'].map((d) =>
      row(d, { due: `2026-10-${d}T03:00:00.000Z` }),
    );
    const { total, days } = pageInstallmentDays(rows, 'dueDate', 'asc', 2, 2);
    expect(total).toBe(5);
    expect(days.map((day) => day.ids)).toEqual([['03'], ['04']]);
  });
});
