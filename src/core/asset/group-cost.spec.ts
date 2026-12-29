import {
  groupModes,
  groupUnitCost,
  parseGroupRef,
  groupModeRef,
} from './group-cost';

const car = (unitCost: number, productivity: number) => ({
  unitCost,
  productivity,
  setups: [],
});

const printer = (
  color: number | null,
  black: number,
  colorVolume = 20000,
  blackVolume = 10000,
) => ({
  unitCost: 6,
  productivity: colorVolume + blackVolume,
  setups: [
    ...(color === null
      ? []
      : [
          {
            name: 'Print colorido',
            unit: 'UN',
            unitCost: color,
            productivity: colorVolume,
          },
        ]),
    {
      name: 'Print preto',
      unit: 'UN',
      unitCost: black,
      productivity: blackVolume,
    },
  ],
});

describe('custo do grupo de bens', () => {
  it('carros: custo somado ÷ km somado, e não a média simples', () => {
    // Fiorino 1,42 × 2.500 km, Gol 1,32 × 1.500, Nivus 2,877 × 1.000
    const cost = groupUnitCost([
      car(142, 2500),
      car(132, 1500),
      car(288, 1000),
    ]);
    // (355.000 + 198.000 + 288.000) ÷ 5.000 = 168,2
    expect(cost).toBe(168);
  });

  it('sem volume em nenhum bem, sobra a média simples', () => {
    expect(groupUnitCost([car(100, 0), car(200, 0)])).toBe(150);
    expect(groupUnitCost([])).toBeNull();
  });

  it('três impressoras iguais: o grupo mantém o colorido e o preto', () => {
    const modes = groupModes([
      printer(31, 11),
      printer(31, 11),
      printer(31, 11),
    ]);
    expect(modes).toEqual([
      { key: 'print-colorido', name: 'Print colorido', unit: 'UN', cost: 31 },
      { key: 'print-preto', name: 'Print preto', unit: 'UN', cost: 11 },
    ]);
  });

  it('a impressora só preta entra só no print preto, pesando pelo volume', () => {
    const modes = groupModes([
      printer(31, 11, 20000, 2000),
      printer(31, 11, 20000, 2000),
      printer(null, 5, 0, 16000),
    ]);
    const byKey = Object.fromEntries(
      modes.map((mode) => [mode.key, mode.cost]),
    );
    expect(byKey['print-colorido']).toBe(31);
    // (11 × 2.000 + 11 × 2.000 + 5 × 16.000) ÷ 20.000 = 6,2
    expect(byKey['print-preto']).toBe(6);
  });

  it('o mesmo modo com maiúscula diferente é um modo só', () => {
    const modes = groupModes([
      {
        unitCost: 1,
        productivity: 1,
        setups: [
          { name: '4 Passes', unit: 'M2', unitCost: 663, productivity: 630 },
        ],
      },
      {
        unitCost: 1,
        productivity: 1,
        setups: [
          { name: '4 passes', unit: 'M2', unitCost: 1029, productivity: 420 },
        ],
      },
    ]);
    expect(modes).toHaveLength(1);
    // (663 × 630 + 1.029 × 420) ÷ 1.050 = 809,4
    expect(modes[0].cost).toBe(809);
  });

  it('a referência do modo vai e volta', () => {
    const ref = groupModeRef('g1', 'print-preto');
    expect(parseGroupRef(ref)).toEqual({ groupId: 'g1', mode: 'print-preto' });
    expect(parseGroupRef('g1')).toEqual({ groupId: 'g1', mode: null });
  });
});
