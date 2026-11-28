import { parseSpot, rentalDaysOf, rentalEnd } from './rental-product';

describe('O produto de locação (área 14)', () => {
  const product = {
    rentalDays: 14,
    variations: [
      { id: 'mes', rentalDays: 30 },
      { id: 'sem-dias', rentalDays: null },
    ],
  };

  it('os dias vêm da variação escolhida; sem variação, do produto', () => {
    expect(rentalDaysOf(product)).toBe(14);
    expect(rentalDaysOf(product, 'mes')).toBe(30);
  });

  it('o que não foi informado vale a diária', () => {
    expect(rentalDaysOf(product, 'sem-dias')).toBe(1);
    expect(rentalDaysOf({ rentalDays: null })).toBe(1);
  });

  it('o dia de início e o de fim contam', () => {
    const start = new Date('2026-12-01T15:00:00Z');
    expect(rentalEnd(start, 14).toISOString()).toBe('2026-12-14T00:00:00.000Z');
    expect(rentalEnd(start, 1).toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });

  it('o ponto vazio vira nulo e o preenchido sai limpo', () => {
    expect(parseSpot({ address: '  ', face: '' })).toBeNull();
    expect(parseSpot(null)).toBeNull();
    expect(parseSpot({ address: ' Av. Brasil, 1200 ', lit: true })).toEqual({
      address: 'Av. Brasil, 1200',
      face: '',
      lit: true,
      artSize: '',
    });
  });
});

describe('todayOf', () => {
  it('é o dia do Brasil, não o do relógio em UTC', () => {
    const { todayOf } = jest.requireActual('./rental-product');
    // 22h de 28/11 em Brasília já é 29/11 em UTC
    expect(todayOf(new Date('2026-11-29T01:00:00Z')).toISOString()).toBe(
      '2026-11-28T00:00:00.000Z',
    );
    expect(todayOf(new Date('2026-11-28T15:00:00Z')).toISOString()).toBe(
      '2026-11-28T00:00:00.000Z',
    );
  });
});
