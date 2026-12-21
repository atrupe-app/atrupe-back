import {
  colorsOf,
  materialIdOf,
  parseDigitalPrinter,
  printPairOf,
} from './digital';

describe('impressora digital', () => {
  it('a máquina colorida e preta faz todas as cores', () => {
    expect(colorsOf({ colorSetupId: 'c', blackSetupId: 'p' })).toEqual([
      '4x0',
      '4x1',
      '4x4',
      '1x0',
      '1x1',
    ]);
  });

  it('a máquina só preta faz 1x0 e 1x1', () => {
    expect(colorsOf({ colorSetupId: null, blackSetupId: 'p' })).toEqual([
      '1x0',
      '1x1',
    ]);
  });

  it('sem a configuração do preto, 4x1 e os pretos saem', () => {
    expect(colorsOf({ colorSetupId: 'c', blackSetupId: null })).toEqual([
      '4x0',
      '4x4',
    ]);
  });

  it('lê o que está gravado e descarta o resto', () => {
    expect(parseDigitalPrinter(null)).toBeNull();
    expect(parseDigitalPrinter('x')).toBeNull();
    expect(
      parseDigitalPrinter({ colorSetupId: 'c', paperIds: ['a', 1, 'b'] }),
    ).toEqual({ colorSetupId: 'c', blackSetupId: null });
  });

  it('o material do recurso da linha, com ou sem a cor dele', () => {
    expect(materialIdOf('material:m-1')).toBe('m-1');
    expect(materialIdOf('material:m-1:v-2')).toBe('m-1');
    expect(materialIdOf('machine:s-1')).toBeNull();
  });

  it('uma linha só: a configuração escolhida dá a fórmula e traz a outra', () => {
    const refs = { color: 's-cor', black: 's-preto' };
    expect(printPairOf(refs, 's-cor')).toEqual({
      formula: 'PRINT_COLOR',
      sibling: { formula: 'PRINT_BLACK', ref: 's-preto' },
    });
    // Escolher a do preto corrige a fórmula e traz a colorida
    expect(printPairOf(refs, 's-preto')).toEqual({
      formula: 'PRINT_BLACK',
      sibling: { formula: 'PRINT_COLOR', ref: 's-cor' },
    });
    // A máquina só de preto não ganha linha de cor
    expect(printPairOf({ color: null, black: 's-preto' }, 's-preto')).toEqual({
      formula: 'PRINT_BLACK',
      sibling: null,
    });
    // Outra configuração da máquina: fica como o usuário montou
    expect(printPairOf(refs, 's-outra')).toBeNull();
  });
});
