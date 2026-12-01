import { businessDaysOf, goalBaseOf, goalProgressOf } from './sales-goal';

describe('meta de vendas', () => {
  describe('a base da meta', () => {
    it('a meta definida vale sobre o histórico', () => {
      expect(goalBaseOf(5000, [{ month: '2026-10', sold: 9000 }])).toEqual({
        source: 'DEFINED',
        goal: 5000,
        baseMonth: null,
      });
    });

    it('sem meta e sem mês anterior não há meta', () => {
      expect(goalBaseOf(null, [])).toEqual({
        source: 'NONE',
        goal: null,
        baseMonth: null,
      });
      expect(goalBaseOf(0, [{ month: '2026-10', sold: 0 }]).source).toBe(
        'NONE',
      );
    });

    it('com um mês anterior, o resultado dele', () => {
      expect(goalBaseOf(null, [{ month: '2026-11', sold: 3000 }])).toEqual({
        source: 'LAST_RESULT',
        goal: 3000,
        baseMonth: '2026-11',
      });
    });

    it('com dois ou mais, o melhor mês', () => {
      expect(
        goalBaseOf(null, [
          { month: '2026-09', sold: 4000 },
          { month: '2026-10', sold: 7000 },
          { month: '2026-11', sold: 3000 },
        ]),
      ).toEqual({ source: 'BEST_MONTH', goal: 7000, baseMonth: '2026-10' });
    });
  });

  describe('dias úteis', () => {
    it('dezembro de 2026 tem 23 dias de segunda a sexta', () => {
      expect(businessDaysOf('2026-12', '2026-12-01')).toEqual({
        total: 23,
        elapsed: 1,
        remaining: 22,
      });
    });

    it('o feriado e o sábado trabalhado seguem o calendário da empresa', () => {
      const days = businessDaysOf('2026-12', '2026-12-31', {
        workDays: [1, 2, 3, 4, 5, 6],
        holidays: ['2026-12-25'],
      });
      // 23 de segunda a sexta + 4 sábados − o Natal (sexta)
      expect(days).toEqual({ total: 26, elapsed: 26, remaining: 0 });
    });

    it('mês passado conta inteiro; mês que vem, nada', () => {
      expect(businessDaysOf('2026-11', '2026-12-01').elapsed).toBe(21);
      expect(businessDaysOf('2027-01', '2026-12-01').elapsed).toBe(0);
    });
  });

  describe('o andamento', () => {
    const base = { source: 'DEFINED' as const, goal: 23000, baseMonth: null };

    it('acima da meta', () => {
      const progress = goalProgressOf(base, 6000, {
        total: 23,
        elapsed: 5,
        remaining: 18,
      });
      expect(progress.dailyGoal).toBe(1000);
      expect(progress.expected).toBe(5000);
      expect(progress.ahead).toBe(1000);
      expect(progress.missing).toBe(17000);
      expect(progress.neededPerDay).toBe(944.44);
      expect(progress.reachedPercent).toBe(26.1);
    });

    it('abaixo da meta', () => {
      const progress = goalProgressOf(base, 2000, {
        total: 23,
        elapsed: 5,
        remaining: 18,
      });
      expect(progress.ahead).toBe(-3000);
    });

    it('meta batida não deixa falta', () => {
      const progress = goalProgressOf(base, 25000, {
        total: 23,
        elapsed: 23,
        remaining: 0,
      });
      expect(progress.missing).toBe(0);
      expect(progress.neededPerDay).toBeNull();
      expect(progress.ahead).toBe(2000);
    });

    it('sem meta, só o vendido', () => {
      const progress = goalProgressOf(
        { source: 'NONE', goal: null, baseMonth: null },
        1500,
        { total: 23, elapsed: 5, remaining: 18 },
      );
      expect(progress.sold).toBe(1500);
      expect(progress.expected).toBeNull();
      expect(progress.ahead).toBeNull();
    });
  });
});

describe('o ritmo da meta dia a dia', () => {
  it('sobe só nos dias úteis e fecha o mês em 100%', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { paceOf } = require('./sales-goal');
    const pace = paceOf('2026-12');
    expect(pace).toHaveLength(31);
    expect(pace[0]).toEqual({ date: '2026-12-01', share: 0.0435 });
    // Sábado e domingo (5 e 6) repetem a sexta (4)
    expect(pace[4].share).toBe(pace[5].share);
    expect(pace[30].share).toBe(1);
  });
});
