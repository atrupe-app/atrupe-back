import {
  beforeCalendarDayWhere,
  calendarDayKey,
  calendarDayWhere,
  dayRangeOf,
  inCalendarDays,
  isBeforeDay,
  pureDate,
  shiftDay,
  todayKey,
} from './calendar-day';

/** Aplica o where a uma data, como o banco faria. */
const matches = (where: any, field: string, date: Date): boolean => {
  if (where.OR) return where.OR.some((one: any) => matches(one, field, date));
  const filter = where[field];
  if (filter instanceof Date) return filter.getTime() === date.getTime();
  if (filter.gte && date < filter.gte) return false;
  if (filter.lte && date > filter.lte) return false;
  if (filter.lt && !(date < filter.lt)) return false;
  if (filter.not && filter.not.getTime() === date.getTime()) return false;
  return true;
};

// Em volta de 30 e 31/12/2026 e de 01/01/2027, nos horários que importam
const SAMPLES = [
  '2026-12-29T23:59:59.999Z',
  '2026-12-30T00:00:00.000Z', // só dia: 30
  '2026-12-30T02:59:59.999Z', // 29, 23h59 no Brasil
  '2026-12-30T03:00:00.000Z', // 30, meia-noite no Brasil
  '2026-12-30T12:00:00.000Z',
  '2026-12-30T23:59:59.999Z', // 30, 20h59 no Brasil
  '2026-12-31T00:00:00.000Z', // só dia: 31
  '2026-12-31T00:30:00.000Z', // 30, 21h30 no Brasil
  '2026-12-31T02:59:59.999Z', // 30, 23h59 no Brasil
  '2026-12-31T03:00:00.000Z', // 31, meia-noite no Brasil
  '2026-12-31T15:00:00.000Z',
  '2027-01-01T00:00:00.000Z', // só dia: 01/01
  '2027-01-01T00:30:00.000Z', // 31, 21h30 no Brasil
  '2027-01-01T02:59:59.999Z', // 31, 23h59 no Brasil
  '2027-01-01T03:00:00.000Z', // 01/01, meia-noite no Brasil
  '2027-01-02T00:00:00.000Z',
].map((iso) => new Date(iso));

describe('o dia de calendário das datas do financeiro', () => {
  it('a data "só dia" (meia-noite UTC) vale pelo dia UTC', () => {
    expect(calendarDayKey('2026-12-31T00:00:00.000Z')).toBe('2026-12-31');
  });

  it('o instante vale pelo dia no Brasil: a baixa das 21h30 é do próprio dia', () => {
    // 21h30 de 30/12 no Brasil = 00h30 de 31/12 em UTC
    expect(calendarDayKey('2026-12-31T00:30:00.000Z')).toBe('2026-12-30');
    // a data escolhida num calendário, gravada à meia-noite do Brasil
    expect(calendarDayKey('2026-12-31T03:00:00.000Z')).toBe('2026-12-31');
    // o meio do dia, como a conciliação grava
    expect(calendarDayKey('2026-12-31T12:00:00.000Z')).toBe('2026-12-31');
  });

  it('o período do filtro vem das datas sem hora que a tela manda', () => {
    expect(dayRangeOf('2026-12-01', new Date('2026-12-31'))).toEqual({
      start: '2026-12-01',
      end: '2026-12-31',
    });
    expect(dayRangeOf(undefined, null)).toEqual({ start: null, end: null });
  });

  it('hoje é o dia no Brasil, e não o de UTC', () => {
    expect(todayKey(new Date('2027-01-01T01:00:00.000Z'))).toBe('2026-12-31');
  });

  it('o dia seguinte e o anterior', () => {
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('o where do período escolhe exatamente as datas daqueles dias', () => {
    const ranges = [
      { start: '2026-12-31', end: '2026-12-31' },
      { start: '2026-12-30', end: '2026-12-31' },
      { start: '2026-12-31', end: null },
      { start: null, end: '2026-12-30' },
    ];
    for (const range of ranges) {
      const where = calendarDayWhere('paidDate', range);
      for (const date of SAMPLES) {
        expect([
          range,
          date.toISOString(),
          matches(where, 'paidDate', date),
        ]).toEqual([range, date.toISOString(), inCalendarDays(date, range)]);
      }
    }
  });

  it('31/12 inteiro: entra a baixa das 21h30 do dia 31 e sai a das 21h30 do dia 30', () => {
    const range = { start: '2026-12-31', end: '2026-12-31' };
    expect(inCalendarDays('2027-01-01T00:30:00.000Z', range)).toBe(true);
    expect(inCalendarDays('2026-12-31T00:30:00.000Z', range)).toBe(false);
    // e o vencimento "só dia" do dia 31 entra; o de 01/01 não
    expect(inCalendarDays('2026-12-31T00:00:00.000Z', range)).toBe(true);
    expect(inCalendarDays('2027-01-01T00:00:00.000Z', range)).toBe(false);
  });

  it('sem começo nem fim, não há where; sem data, não está no período', () => {
    expect(calendarDayWhere('dueDate', {})).toBeNull();
    expect(inCalendarDays(null, { start: '2026-12-01' })).toBe(false);
  });

  it('vencido é o que venceu antes de hoje: o where e a conta dão o mesmo', () => {
    const where = beforeCalendarDayWhere('dueDate', '2026-12-31');
    for (const date of SAMPLES) {
      expect([date.toISOString(), matches(where, 'dueDate', date)]).toEqual([
        date.toISOString(),
        isBeforeDay(date, '2026-12-31'),
      ]);
    }
    // a conta que vence hoje não está vencida, nem às 21h
    expect(isBeforeDay('2026-12-31T00:00:00.000Z', '2026-12-31')).toBe(false);
    expect(isBeforeDay('2026-12-31T03:00:00.000Z', '2026-12-31')).toBe(false);
    expect(isBeforeDay('2026-12-30T00:00:00.000Z', '2026-12-31')).toBe(true);
  });

  it('a data do grupo é a meia-noite UTC do dia, que a tela lê em UTC', () => {
    expect(pureDate('2026-12-31').toISOString()).toBe(
      '2026-12-31T00:00:00.000Z',
    );
  });
});
