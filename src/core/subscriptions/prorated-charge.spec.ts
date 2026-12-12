import { computeProration } from './prorated-charge';

describe('computeProration (a diferença pelos dias até a renovação)', () => {
  it('mensal: metade do mês que falta paga metade da diferença', () => {
    const p = computeProration({
      deltaCycleCents: 17300,
      cycle: 'MONTHLY',
      periodEnd: new Date('2026-07-01T12:00:00.000Z'),
      now: new Date('2026-06-16T12:00:00.000Z'),
    });
    expect(p).toMatchObject({ cents: 8650, remainingDays: 15, periodDays: 30 });
  });

  it('anual: proporcional aos dias do ano que faltam', () => {
    const p = computeProration({
      deltaCycleCents: 190300,
      cycle: 'YEARLY',
      periodEnd: new Date('2027-01-01T12:00:00.000Z'),
      now: new Date('2026-07-02T12:00:00.000Z'),
    });
    expect(p).toMatchObject({
      cents: 95411,
      remainingDays: 183,
      periodDays: 365,
    });
  });

  it('fração de dia conta como dia inteiro', () => {
    const p = computeProration({
      deltaCycleCents: 30000,
      cycle: 'MONTHLY',
      periodEnd: new Date('2026-07-01T12:00:00.000Z'),
      now: new Date('2026-06-30T20:00:00.000Z'),
    });
    expect(p.remainingDays).toBe(1);
    expect(p.proratedCents).toBe(1000);
  });

  it('abaixo do mínimo do Asaas (R$ 5) não cobra nada', () => {
    const p = computeProration({
      deltaCycleCents: 1500,
      cycle: 'MONTHLY',
      periodEnd: new Date('2026-07-01T12:00:00.000Z'),
      now: new Date('2026-06-26T12:00:00.000Z'),
    });
    expect(p.proratedCents).toBe(250);
    expect(p.cents).toBe(0);
  });

  it('retirar ou trocar para menos não gera cobrança', () => {
    const p = computeProration({
      deltaCycleCents: -7000,
      cycle: 'MONTHLY',
      periodEnd: new Date('2026-07-01T12:00:00.000Z'),
      now: new Date('2026-06-16T12:00:00.000Z'),
    });
    expect(p.cents).toBe(0);
  });

  it('renovação que já passou: nenhum dia a cobrar', () => {
    const p = computeProration({
      deltaCycleCents: 7000,
      cycle: 'MONTHLY',
      periodEnd: new Date('2026-06-01T12:00:00.000Z'),
      now: new Date('2026-06-16T12:00:00.000Z'),
    });
    expect(p).toMatchObject({ cents: 0, remainingDays: 0 });
  });

  it('antes de o período começar, cobra o período inteiro', () => {
    const p = computeProration({
      deltaCycleCents: 7000,
      cycle: 'MONTHLY',
      periodEnd: new Date('2099-01-15T00:00:00.000Z'),
      now: new Date('2026-06-16T12:00:00.000Z'),
    });
    expect(p.cents).toBe(7000);
  });
});
