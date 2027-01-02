import {
  costInPeriod,
  occupiedDaysOf,
  receivedShareOf,
  referenceDaysOf,
} from './rental-result';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);
const span = (start: string, end: string) => ({
  start: day(start),
  end: day(end),
});

describe('O resultado da locação por painel (área 14)', () => {
  it('o custo do mês inteiro é cheio; no período quebrado, pelos dias', () => {
    expect(costInPeriod(90000, { days: 31, months: 1 })).toBe(90000);
    expect(costInPeriod(90000, { days: 90, months: 3 })).toBe(270000);
    expect(costInPeriod(90000, { days: 10, months: null })).toBe(30000);
  });

  it('a venda com outros itens e frete reparte o recebido pelo valor', () => {
    expect(receivedShareOf(100000, 300000, 300000)).toBe(100000);
    expect(receivedShareOf(100000, 300000, 400000)).toBe(75000);
    expect(receivedShareOf(100000, 0, 0)).toBe(0);
  });

  it('a ocupação conta só os dias do período, cada dia uma vez', () => {
    const month = [day('2027-01-01'), day('2027-01-31')] as const;
    expect(occupiedDaysOf([], ...month)).toBe(0);
    expect(occupiedDaysOf([span('2026-12-20', '2027-01-05')], ...month)).toBe(
      5,
    );
    expect(
      occupiedDaysOf(
        [
          span('2027-01-10', '2027-01-20'),
          span('2027-01-12', '2027-01-15'),
          span('2027-01-20', '2027-01-25'),
        ],
        ...month,
      ),
    ).toBe(16);
    expect(occupiedDaysOf([span('2026-01-01', '2027-12-31')], ...month)).toBe(
      31,
    );
  });

  it('a referência só vale no bem único com a média em dias', () => {
    const month = { days: 31, months: 1 };
    expect(referenceDaysOf(20, true, month)).toBe(20);
    expect(referenceDaysOf(20, true, { days: 90, months: 3 })).toBe(60);
    expect(referenceDaysOf(20, false, month)).toBeNull();
    expect(referenceDaysOf(420, true, month)).toBeNull();
    expect(referenceDaysOf(null, true, month)).toBeNull();
  });
});
