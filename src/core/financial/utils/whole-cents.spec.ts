import { wholeCents, wholeCentsOrSame, wholeInstallments } from './whole-cents';

describe('dinheiro gravado é centavo inteiro (01/01/2027)', () => {
  it('a fração de centavo do preço por m² sai no arredondamento', () => {
    // 0,008537 por mm² × 1.070.100 mm²
    expect(wholeCents(0.008537 * 1070100)).toBe(9135);
    expect(wholeCents(9135.5)).toBe(9136);
    expect(wholeCents(null)).toBe(0);
    expect(wholeCents(undefined)).toBe(0);
  });

  it('o campo que não veio continua sem vir', () => {
    expect(wholeCentsOrSame(undefined)).toBeUndefined();
    expect(wholeCentsOrSame(null)).toBeNull();
    expect(wholeCentsOrSame(9135.4437)).toBe(9135);
    expect(wholeCentsOrSame(0)).toBe(0);
  });

  describe('parcelas', () => {
    const sum = (values: number[]) =>
      values.reduce((total, value) => total + value, 0);

    it('R$ 100,00 em 3 vezes: a diferença fica na última', () => {
      const third = 10000 / 3;
      expect(wholeInstallments([third, third, third])).toEqual([
        3333, 3333, 3334,
      ]);
    });

    it('a venda com fração fecha no total arredondado', () => {
      // 3 × 9.135,4437 = 27.406,3311
      const parts = wholeInstallments([9135.4437, 9135.4437, 9135.4437]);
      expect(parts).toEqual([9135, 9135, 9136]);
      expect(sum(parts)).toBe(27406);
    });

    it('com o total informado, as parcelas fecham com ele', () => {
      const parts = wholeInstallments([5000.4, 5000.4], 10000);
      expect(parts).toEqual([5000, 5000]);
      expect(wholeInstallments([3333, 3333, 3333], 10000)).toEqual([
        3333, 3333, 3334,
      ]);
    });

    it('parcelas já inteiras ficam como estão', () => {
      expect(wholeInstallments([5000, 2500, 2500])).toEqual([5000, 2500, 2500]);
      expect(wholeInstallments([])).toEqual([]);
    });
  });
});
