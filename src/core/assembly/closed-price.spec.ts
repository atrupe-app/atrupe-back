import { closedPriceFor, closedPriceOf } from './closed-price';

// O exemplo do Maicol (23/12/2026): até 100 folhas R$ 10,00; de 101 a 200,
// R$ 15,00; de 201 a 300, R$ 20,00; limite de 300 folhas por apostila
const config = closedPriceOf({
  fieldName: 'Folhas por apostila',
  limit: 300,
  tiers: [
    { from: 201, price: 2000 },
    { from: 1, price: 1000 },
    { from: 101, price: 1500 },
  ],
})!;

describe('valor fechado por faixa', () => {
  it.each([
    [100, 1, 1000],
    [101, 1, 1500],
    [150, 3, 4500],
    [100, 3, 3000],
    [300, 2, 4000],
  ])('%i folhas, %i apostila(s) = %i centavos', (sheets, booklets, price) => {
    expect(closedPriceFor(config, sheets, booklets).price).toBe(price);
  });

  it('acima do limite, recusa e diz o limite', () => {
    expect(() => closedPriceFor(config, 301, 1)).toThrow('o limite é 300');
  });

  it('sem o campo, ou com fração, recusa', () => {
    expect(() => closedPriceFor(config, undefined, 1)).toThrow(
      'Informe folhas por apostila',
    );
    expect(() => closedPriceFor(config, 10.5, 1)).toThrow('número inteiro');
  });

  it('abaixo da primeira faixa, recusa', () => {
    const from10 = closedPriceOf({
      fieldName: 'Folhas',
      limit: null,
      tiers: [{ from: 10, price: 500 }],
    })!;
    expect(() => closedPriceFor(from10, 5, 1)).toThrow('começa em 10');
    expect(closedPriceFor(from10, 5000, 2).price).toBe(1000);
  });

  it('o que não é tabela é lido como sem tabela', () => {
    expect(closedPriceOf(null)).toBeNull();
    expect(closedPriceOf({ fieldName: 'x', tiers: [] })).toBeNull();
    expect(closedPriceOf({ tiers: [{ from: 1, price: 1 }] })).toBeNull();
  });
});
