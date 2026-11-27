import { breakEvenOf, periodOf } from './break-even';

describe('ponto de equilíbrio (PR-5)', () => {
  describe('periodOf', () => {
    it('um mês inteiro', () => {
      expect(periodOf('2026-11-01', '2026-11-30')).toEqual({
        days: 30,
        months: 1,
      });
    });

    it('fevereiro e meses seguidos', () => {
      expect(periodOf('2026-02-01', '2026-02-28')).toEqual({
        days: 28,
        months: 1,
      });
      expect(periodOf('2026-09-01', '2026-11-30')).toEqual({
        days: 91,
        months: 3,
      });
      expect(periodOf('2026-12-01', '2027-01-31').months).toBe(2);
    });

    it('pedaço de mês é proporcional aos dias', () => {
      expect(periodOf('2026-11-01', '2026-11-15')).toEqual({
        days: 15,
        months: null,
      });
      expect(periodOf('2026-11-10', '2026-12-09').months).toBeNull();
    });

    it('aceita a data com hora e recusa o período ao contrário', () => {
      expect(periodOf('2026-11-01T00:00:00.000Z', '2026-11-30').months).toBe(1);
      expect(periodOf('2026-11-30', '2026-11-01')).toEqual({
        days: 0,
        months: null,
      });
    });
  });

  describe('breakEvenOf', () => {
    // R$ 40.000,00 de custo do mês e 18 % de encargos (180 décimos)
    const base = { fixedCost: 4_000_000, charges: 180, sold: 0 };

    it('custo do mês ÷ (1 − encargos), como no legado', () => {
      const result = breakEvenOf({ ...base, days: 30, months: 1 });
      expect(result.status).toBe('OK');
      expect(result.chargesPercent).toBe(18);
      expect(result.monthlyRequired).toBe(4_878_049);
      expect(result.periodRequired).toBe(4_878_049);
      expect(result.missing).toBe(4_878_049);
      expect(result.reachedPercent).toBe(0);
    });

    it('vários meses multiplicam; pedaço de mês é proporcional', () => {
      expect(breakEvenOf({ ...base, days: 91, months: 3 }).periodRequired).toBe(
        4_878_049 * 3,
      );
      expect(
        breakEvenOf({ ...base, days: 15, months: null }).periodRequired,
      ).toBe(Math.round((4_878_049 * 15) / 30));
    });

    it('vendeu mais que o necessário: falta zero e passa de 100 %', () => {
      const result = breakEvenOf({
        ...base,
        sold: 6_000_000,
        days: 30,
        months: 1,
      });
      expect(result.missing).toBe(0);
      expect(result.reachedPercent).toBe(123);
    });

    it('sem encargos, precisa vender o próprio custo', () => {
      expect(
        breakEvenOf({ ...base, charges: 0, days: 30, months: 1 })
          .monthlyRequired,
      ).toBe(4_000_000);
    });

    it('sem custo na Base de custos não calcula', () => {
      const result = breakEvenOf({
        ...base,
        fixedCost: 0,
        sold: 100,
        days: 30,
        months: 1,
      });
      expect(result.status).toBe('NO_COSTS');
      expect(result.monthlyRequired).toBeNull();
      expect(result.sold).toBe(100);
    });

    it('encargos em 100 % ou mais não têm venda que pague', () => {
      expect(
        breakEvenOf({ ...base, charges: 1000, days: 30, months: 1 }).status,
      ).toBe('CHARGES_TOO_HIGH');
    });
  });
});
