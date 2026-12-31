import { splitValues } from './installment-split';

describe('splitValues: como a conta se divide quando o cliente fica devendo (31/12/2026)', () => {
  it('pagou R$ 80 de R$ 100: R$ 80 pagos e R$ 20 em aberto', () => {
    expect(splitValues({ amount: 10000 }, 8000)).toEqual({
      paid: { amount: 8000, additionalFee: 0 },
      remainder: { amount: 2000, additionalFee: 0 },
    });
  });

  it('o que ficou devendo sai primeiro do valor da parcela, não do acréscimo', () => {
    // R$ 100 + R$ 5 de acréscimo, pagou R$ 80: ficou devendo R$ 25
    expect(splitValues({ amount: 10000, additionalFee: 500 }, 8000)).toEqual({
      paid: { amount: 7500, additionalFee: 500 },
      remainder: { amount: 2500, additionalFee: 0 },
    });
  });

  it('pagou menos que o acréscimo: o resto leva o valor todo e parte do acréscimo', () => {
    // R$ 100 + R$ 5, pagou R$ 3: ficou devendo R$ 102
    expect(splitValues({ amount: 10000, additionalFee: 500 }, 300)).toEqual({
      paid: { amount: 0, additionalFee: 300 },
      remainder: { amount: 10000, additionalFee: 200 },
    });
  });

  it('as duas partes somam o valor inteiro da conta', () => {
    const parts = splitValues({ amount: 33333, additionalFee: 777 }, 12345);
    expect(
      parts.paid.amount +
        parts.paid.additionalFee +
        parts.remainder.amount +
        parts.remainder.additionalFee,
    ).toBe(33333 + 777);
    expect(parts.paid.amount + parts.paid.additionalFee).toBe(12345);
  });
});
