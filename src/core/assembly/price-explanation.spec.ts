import { explainPrice } from './price-explanation';

const stage = (lines: object[]) => ({ name: 'Serralheria', lines });

describe('explicar o preço', () => {
  it('a fachada de março e a de novembro: a chapa e a hora subiram', () => {
    const result = explainPrice(
      {
        total: 420000,
        stages: [
          stage([
            {
              resource: 'Chapa de ACM',
              quantity: 10,
              unitCost: 29000,
              sale: 290000,
            },
            {
              resource: 'Instalação',
              quantity: 8,
              unitCost: 5000,
              sale: 110000,
            },
          ]),
        ],
      },
      {
        total: 475000,
        stages: [
          stage([
            {
              resource: 'Chapa de ACM',
              quantity: 10,
              unitCost: 34000,
              sale: 328000,
            },
            {
              resource: 'Instalação',
              quantity: 8,
              unitCost: 6500,
              sale: 122000,
            },
          ]),
        ],
      },
    );
    expect(result.diff).toBe(55000);
    expect(
      result.changes.map((row) => [row.resource, row.reason, row.delta]),
    ).toEqual([
      ['Chapa de ACM', 'UNIT_COST', 38000],
      ['Instalação', 'UNIT_COST', 12000],
    ]);
    // O que as linhas não explicam (margem, imposto, arredondamento)
    expect(result.remainder).toBe(5000);
  });

  it('a quantidade que mudou, a linha que entrou e a que saiu', () => {
    const result = explainPrice(
      {
        total: 1000,
        stages: [
          stage([
            { resource: 'Lona', quantity: 2, unitCost: 100, sale: 400 },
            { resource: 'Ilhós', quantity: 8, unitCost: 5, sale: 100 },
          ]),
        ],
      },
      {
        total: 1200,
        stages: [
          stage([
            { resource: 'Lona', quantity: 3, unitCost: 100, sale: 600 },
            { resource: 'Bastão', quantity: 2, unitCost: 50, sale: 150 },
          ]),
        ],
      },
    );
    const byName = Object.fromEntries(
      result.changes.map((row) => [row.resource, row.reason]),
    );
    expect(byName).toEqual({
      Lona: 'QUANTITY',
      Bastão: 'ADDED',
      Ilhós: 'REMOVED',
    });
  });

  it('sem diferença nas linhas, sobra só o resto', () => {
    const snapshot = { stages: [stage([{ resource: 'Lona', sale: 400 }])] };
    const result = explainPrice(
      { total: 1000, ...snapshot },
      { total: 900, ...snapshot },
    );
    expect(result.changes).toEqual([]);
    expect(result.remainder).toBe(-100);
  });
});
