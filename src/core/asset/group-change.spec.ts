import { planGroupChange } from './group-change';

const printer = (id: string, ...modes: string[]) => ({
  id,
  setups: modes.map((name) => ({ id: `${id}-${name}`, name })),
});
const COLOR = 'Print colorido';
const BLACK = 'Print preto';

describe('entrar e sair do grupo', () => {
  it('a primeira máquina do grupo continua sendo máquina: nada muda', () => {
    const plan = planGroupChange({
      asset: printer('a', COLOR, BLACK),
      fromGroup: null,
      toGroup: { id: 'g', others: [] },
    });
    expect(plan).toEqual({ moves: [], lost: [] });
  });

  it('a segunda máquina faz o grupo valer: as composições das duas vão para ele', () => {
    const plan = planGroupChange({
      asset: printer('b', COLOR, BLACK),
      fromGroup: null,
      toGroup: { id: 'g', others: [printer('a', COLOR, BLACK)] },
    });
    expect(plan.lost).toEqual([]);
    expect(plan.moves).toEqual([
      {
        from: 'machine:b-Print colorido',
        to: 'machine-group:g~print-colorido',
      },
      { from: 'machine:b-Print preto', to: 'machine-group:g~print-preto' },
      {
        from: 'machine:a-Print colorido',
        to: 'machine-group:g~print-colorido',
      },
      { from: 'machine:a-Print preto', to: 'machine-group:g~print-preto' },
    ]);
  });

  it('a terceira entra num grupo que já vale: só as composições dela mudam', () => {
    const plan = planGroupChange({
      asset: printer('c', BLACK),
      fromGroup: null,
      toGroup: {
        id: 'g',
        others: [printer('a', COLOR, BLACK), printer('b', COLOR, BLACK)],
      },
    });
    expect(plan.moves).toEqual([
      { from: 'machine:c-Print preto', to: 'machine-group:g~print-preto' },
    ]);
  });

  it('de três para duas continua grupo: nada muda nas composições', () => {
    const plan = planGroupChange({
      asset: printer('c', COLOR, BLACK),
      fromGroup: {
        id: 'g',
        others: [printer('a', COLOR, BLACK), printer('b', COLOR, BLACK)],
      },
      toGroup: null,
    });
    expect(plan).toEqual({ moves: [], lost: [] });
  });

  it('de duas para uma: as composições voltam para a máquina que ficou', () => {
    const plan = planGroupChange({
      asset: printer('b', COLOR, BLACK),
      fromGroup: { id: 'g', others: [printer('a', COLOR, BLACK)] },
      toGroup: null,
    });
    expect(plan.lost).toEqual([]);
    expect(plan.moves).toEqual([
      {
        from: 'machine-group:g~print-colorido',
        to: 'machine:a-Print colorido',
      },
      { from: 'machine-group:g~print-preto', to: 'machine:a-Print preto' },
    ]);
  });

  it('sai a única colorida e ficam duas pretas: o modo colorido se perde', () => {
    const plan = planGroupChange({
      asset: printer('a', COLOR, BLACK),
      fromGroup: {
        id: 'g',
        others: [printer('b', BLACK), printer('c', BLACK)],
      },
      toGroup: null,
    });
    expect(plan.moves).toEqual([]);
    expect(plan.lost).toEqual(['machine-group:g~print-colorido']);
  });

  it('sai a colorida e fica só a preta: o preto volta para ela e o colorido se perde', () => {
    const plan = planGroupChange({
      asset: printer('a', COLOR, BLACK),
      fromGroup: { id: 'g', others: [printer('b', BLACK)] },
      toGroup: null,
    });
    expect(plan.moves).toEqual([
      { from: 'machine-group:g~print-preto', to: 'machine:b-Print preto' },
    ]);
    expect(plan.lost).toEqual(['machine-group:g~print-colorido']);
  });

  it('inativar a máquina sozinha: quem a usa fica sem máquina', () => {
    const plan = planGroupChange({
      asset: printer('a', COLOR, BLACK),
      fromGroup: null,
      toGroup: null,
      leaves: true,
    });
    expect(plan.lost).toEqual([
      'machine:a-Print colorido',
      'machine:a-Print preto',
    ]);
  });

  it('inativar uma de três: o grupo segue e nada se perde', () => {
    const plan = planGroupChange({
      asset: printer('c', COLOR, BLACK),
      fromGroup: {
        id: 'g',
        others: [printer('a', COLOR, BLACK), printer('b', COLOR, BLACK)],
      },
      toGroup: null,
      leaves: true,
    });
    expect(plan).toEqual({ moves: [], lost: [] });
  });

  it('veículo, sem configuração, não mexe em composição nenhuma', () => {
    const plan = planGroupChange({
      asset: { id: 'gol', setups: [] },
      fromGroup: { id: 'carros', others: [{ id: 'fiorino', setups: [] }] },
      toGroup: null,
      leaves: true,
    });
    expect(plan).toEqual({ moves: [], lost: [] });
  });
});
