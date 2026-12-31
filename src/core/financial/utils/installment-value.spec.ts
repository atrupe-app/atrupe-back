import { installmentValueOf, receiptValueOf } from './installment-value';

describe('o valor da parcela com o acréscimo (31/12/2026)', () => {
  // Venda de 1.050,00 em 2 parcelas: 500,00 + 25,00 de acréscimo cada
  const parcela = { amount: 50000, additionalFee: 2500 };

  it('a parcela vale o valor dela mais o acréscimo', () => {
    expect(installmentValueOf(parcela)).toBe(52500);
    expect(installmentValueOf({ amount: 50000, additionalFee: null })).toBe(
      50000,
    );
    expect(installmentValueOf({})).toBe(0);
  });

  describe('recibo', () => {
    it('sem pagamento, o recibo é do valor cheio', () => {
      expect(receiptValueOf(parcela, null)).toBe(52500);
    });

    it('a baixa de hoje: vale o que foi pago, sem somar o acréscimo de novo', () => {
      expect(receiptValueOf(parcela, 52500, true)).toBe(52500);
      // Com desconto na hora
      expect(receiptValueOf(parcela, 50000, true)).toBe(50000);
      // Com juros
      expect(receiptValueOf(parcela, 60000, true)).toBe(60000);
    });

    it('a baixa antiga, gravada sem o acréscimo, segue saindo com ele', () => {
      expect(receiptValueOf(parcela, 50000)).toBe(52500);
    });

    it('o pago gravado que já cobre a parcela inteira não ganha o acréscimo de novo', () => {
      expect(receiptValueOf(parcela, 52500)).toBe(52500);
      expect(receiptValueOf(parcela, 60000)).toBe(60000);
    });

    it('sem acréscimo, o recibo é do que foi pago', () => {
      const simples = { amount: 50000, additionalFee: 0 };
      expect(receiptValueOf(simples, 48000)).toBe(48000);
      expect(receiptValueOf(simples, null)).toBe(50000);
    });
  });
});
