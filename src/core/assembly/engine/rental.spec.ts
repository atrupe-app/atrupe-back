import { computeAssembly } from './compute';
import {
  EngineAssembly,
  EngineLine,
  EngineVariation,
  SaleRules,
} from './types';

/**
 * A locação na composição (área 14; Maicol, 01/01/2027): o painel é uma
 * máquina medida em dias. Ele entra pelos dias do período, ao lado do
 * material e da mão de obra, que não mudam com o período.
 */
const rules: SaleRules = {
  quantityMode: 'FREE',
  followsBase: true,
  dimension: 'FREE_SIZE',
  timeField: false,
  timeFieldDefault: 0,
  extraField: 'NONE',
  extraFieldName: '',
  extraFieldDefault: 0,
  descriptionEditable: true,
};

const line = (
  id: string,
  kind: EngineLine['kind'],
  unit: string,
  unitCost: number,
  formula: EngineLine['formula'],
  perUnit: number,
): EngineLine => ({
  id,
  name: id,
  kind,
  mode: 'SINGLE',
  options: [
    { id: `o-${id}`, name: id, unit, unitCost, unitSale: unitCost * 2 },
  ],
  selectedId: `o-${id}`,
  perUnit,
  formula,
  lossPercent: 0,
  minimum: null,
});

const assembly = (rentalDays?: number, quantity = 1): EngineAssembly => ({
  productId: 'p',
  name: 'Locação de outdoor',
  unitKind: 'UNITY',
  unitPrice: null,
  measure: { quantity, width: 9, height: 3 },
  unitAmount: 1,
  priceTiers: [],
  rentalDays,
  blocks: [
    {
      id: 'b',
      processId: null,
      name: 'Locação',
      sector: 'Instalação',
      dependsOn: [],
      baseBlockId: null,
      setupMinutes: 0,
      originalRules: rules,
      localRules: null,
      lines: [
        line('painel', 'MACHINE', 'dia', 5000, 'PER_UNIT', 1),
        line('impressora', 'MACHINE', 'm²', 300, 'PER_AREA', 1),
        line('lona', 'MATERIAL', 'm²', 1000, 'PER_AREA', 1),
        line('instalação', 'LABOR', 'min', 100, 'PER_UNIT', 120),
      ],
    },
  ],
});

const bissemana: EngineVariation = {
  id: 'v',
  name: 'Bissemana',
  unitPrice: null,
  rentalDays: 14,
};
const deps = { referenceMarkup: 1, partOf: () => null };
const run = (source: EngineAssembly, variation?: EngineVariation) =>
  computeAssembly(source, deps, variation ?? null);
const quantities = (result: ReturnType<typeof run>) =>
  result.blocks[0].lines.map((item) => item.quantity);

describe('motor da composição: a locação', () => {
  it('só o painel acompanha os dias do período', () => {
    const month = run(assembly(30));
    expect(quantities(month)).toEqual([30, 27, 27, 120]);
    // 30 × 50 + 27 × 3 + 27 × 10 + 120 × 1
    expect(month.cost).toBe(150000 + 8100 + 27000 + 12000);
  });

  it('a variação é um período, com os dias dela', () => {
    expect(quantities(run(assembly(30), bissemana))).toEqual([14, 27, 27, 120]);
  });

  it('a quantidade de peças multiplica os dias', () => {
    expect(quantities(run(assembly(3, 4)))[0]).toBe(12);
  });

  it('fora da locação os dias não mudam a conta', () => {
    expect(quantities(run(assembly(undefined), bissemana))[0]).toBe(1);
  });
});
