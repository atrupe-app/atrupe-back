import { rentalPlan } from './rental-billing';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

describe('A cobrança mensal da locação (LC-12)', () => {
  const outdoor = {
    id: 'i1',
    name: 'Outdoor Av. Brasil, 1200 · Trimestre',
    value: 405000,
    rentalStart: day('2026-12-01'),
    rentalDays: 90,
    rentalMonthly: true,
  };
  const banner = {
    id: 'i2',
    name: 'Impressão da lona',
    value: 60000,
    rentalStart: null,
    rentalDays: null,
    rentalMonthly: false,
  };

  it('uma parcela a cada 30 dias, com vencimento no início do trecho', () => {
    const plan = rentalPlan([outdoor], 405000)!;
    expect(plan.downPayment).toBe(0);
    expect(
      plan.installments.map((item) => [
        item.number,
        item.dueDate.toISOString().slice(0, 10),
        item.to.toISOString().slice(0, 10),
        item.amount,
      ]),
    ).toEqual([
      [1, '2026-12-01', '2026-12-30', 135000],
      [2, '2026-12-31', '2027-01-29', 135000],
      [3, '2027-01-30', '2027-02-28', 135000],
    ]);
  });

  it('os outros itens do orçamento vão na entrada', () => {
    const plan = rentalPlan([outdoor, banner], 465000)!;
    expect(plan.downPayment).toBe(60000);
    expect(plan.installments).toHaveLength(3);
  });

  it('o trecho que sobra é proporcional e a soma fecha com o total', () => {
    const plan = rentalPlan(
      [{ ...outdoor, rentalDays: 75, value: 100000 }],
      100000,
    )!;
    expect(plan.installments.map((item) => item.amount)).toEqual([
      40000, 40000, 20000,
    ]);
    expect(plan.installments[2].to.toISOString().slice(0, 10)).toBe(
      '2027-02-13',
    );
  });

  it('o desconto e o frete do orçamento entram na proporção do item', () => {
    // Total com 10% de desconto: cada item leva a sua parte
    const plan = rentalPlan([outdoor, banner], 418500)!;
    const inInstallments = plan.installments.reduce(
      (sum, item) => sum + item.amount,
      0,
    );
    expect(inInstallments).toBe(364500);
    expect(plan.downPayment + inInstallments).toBe(418500);
  });

  it('sem locação mensal, ou com 30 dias ou menos, não há plano', () => {
    expect(rentalPlan([banner], 60000)).toBeNull();
    expect(rentalPlan([{ ...outdoor, rentalDays: 30 }], 405000)).toBeNull();
    expect(
      rentalPlan([{ ...outdoor, rentalMonthly: false }], 405000),
    ).toBeNull();
  });
});
