import { cutPlan } from './cut-plan';

const stage = (
  lines: object[],
  measure = { quantity: 1, width: 800, height: 2100 },
) => ({
  name: 'Serralheria',
  measure,
  lines,
});

describe('o plano de corte', () => {
  it('a porta: dois montantes pela altura e uma travessa pela largura', () => {
    const rows = cutPlan({
      stages: [
        stage([
          {
            kind: 'MATERIAL',
            resource: 'Perfil 50 × 30',
            formula: 'PER_HEIGHT',
            perUnit: 2,
            quantity: 4.2,
            unit: 'm',
          },
          {
            kind: 'MATERIAL',
            resource: 'Perfil 50 × 30',
            formula: 'PER_WIDTH',
            perUnit: 1,
            quantity: 0.8,
            unit: 'm',
          },
        ]),
      ],
    });
    expect(rows.map((row) => [row.pieces, row.width, row.height])).toEqual([
      [2, null, 2100],
      [1, 800, null],
    ]);
  });

  it('a quantidade do item multiplica as peças', () => {
    const rows = cutPlan({
      stages: [
        stage(
          [
            {
              kind: 'MATERIAL',
              resource: 'Perfil',
              formula: 'PER_HEIGHT',
              perUnit: 2,
            },
          ],
          { quantity: 3, width: 800, height: 2100 },
        ),
      ],
    });
    expect(rows[0].pieces).toBe(6);
  });

  it('o perímetro vira duas larguras e duas alturas; a área, a chapa inteira', () => {
    const rows = cutPlan({
      stages: [
        stage([
          {
            kind: 'MATERIAL',
            resource: 'Cantoneira',
            formula: 'PER_PERIMETER',
            perUnit: 1,
          },
          {
            kind: 'MATERIAL',
            resource: 'Vidro',
            formula: 'PER_AREA',
            perUnit: 1,
          },
        ]),
      ],
    });
    expect(
      rows.map((row) => [row.material, row.pieces, row.width, row.height]),
    ).toEqual([
      ['Cantoneira', 2, 800, null],
      ['Cantoneira', 2, null, 2100],
      ['Vidro', 1, 800, 2100],
    ]);
  });

  it('a fórmula que não diz a medida da peça entra só com o total; máquina e mão de obra ficam de fora', () => {
    const rows = cutPlan({
      stages: [
        stage([
          {
            kind: 'MATERIAL',
            resource: 'Parafuso',
            formula: 'FIXED',
            perUnit: 8,
            quantity: 8,
            unit: 'un',
          },
          { kind: 'MACHINE', resource: 'Serra', formula: 'PER_TIME' },
        ]),
      ],
    });
    expect(rows).toEqual([
      {
        stage: 'Serralheria',
        material: 'Parafuso',
        pieces: null,
        width: null,
        height: null,
        total: 8,
        unit: 'un',
      },
    ]);
  });

  it('o retrato antigo, sem a fórmula, mostra o total', () => {
    const rows = cutPlan({
      measure: { quantity: 1, width: 800, height: 2100 },
      stages: [
        {
          name: 'Corte',
          lines: [
            { kind: 'MATERIAL', resource: 'Perfil', quantity: 5, unit: 'm' },
          ],
        },
      ],
    });
    expect(rows[0].pieces).toBeNull();
    expect(rows[0].total).toBe(5);
  });
});
