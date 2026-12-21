import { computeAssembly, printSides, printsPerSide } from './compute';
import {
  EngineAssembly,
  EngineDeps,
  EngineOption,
  EngineVariation,
  SaleRules,
} from './types';

/**
 * Gráfica rápida no PRO (18/12/2026): o papel e as cores da variação entram
 * na composição. O caso é o cartão de visita da conta de teste: 90 × 50 mm,
 * 1.000 unidades, em folha Super A3 (30 por folha, 34 folhas).
 */
const deps: EngineDeps = { referenceMarkup: 1, partOf: () => null };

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

const paper = (
  id: string,
  name: string,
  unitCost: number,
  width: number,
  height: number,
): EngineOption => ({
  id,
  resourceId: `material:${id}`,
  name,
  unit: 'un',
  unitCost,
  sheet: { width: width / 1000, height: height / 1000, wholeSheets: true },
});

const sra3x300 = paper('sra3-300', 'Couché 300 g · Super A3', 58, 320, 450);
const sra3x250 = paper('sra3-250', 'Couché 250 g · Super A3', 48, 320, 450);
const a4x90 = paper('a4-90', 'Sulfite 90 g · A4', 7, 210, 297);

const machine = (id: string, name: string, unitCost: number): EngineOption => ({
  id,
  resourceId: `machine:${id}`,
  name,
  unit: 'un',
  unitCost,
});

const card = (quantity = 1000): EngineAssembly => ({
  productId: 'cartao',
  name: 'Cartão de visita',
  unitKind: 'UNITY',
  unitPrice: 20,
  measure: { quantity, width: 0.09, height: 0.05 },
  unitAmount: 1,
  priceTiers: [],
  blocks: [
    {
      id: 'impressao',
      processId: null,
      name: 'Impressão digital',
      sector: 'Gráfica Rápida',
      dependsOn: [],
      baseBlockId: null,
      setupMinutes: 0,
      sectorHourCost: 0,
      sectorHourSale: 0,
      originalRules: rules,
      localRules: null,
      lines: [
        {
          id: 'papel',
          name: 'Papel',
          kind: 'MATERIAL',
          mode: 'CHOOSE',
          options: [sra3x300, sra3x250],
          selectedId: sra3x300.id,
          perUnit: 1,
          formula: 'SHEET_YIELD',
          lossPercent: 0,
          minimum: null,
        },
        {
          id: 'cor',
          name: 'Prints coloridos',
          kind: 'MACHINE',
          mode: 'SINGLE',
          options: [machine('cor', 'Print colorido', 31)],
          selectedId: 'cor',
          perUnit: 1,
          formula: 'PRINT_COLOR',
          lossPercent: 0,
          minimum: null,
        },
        {
          id: 'preto',
          name: 'Prints pretos',
          kind: 'MACHINE',
          mode: 'SINGLE',
          options: [machine('preto', 'Print preto', 11)],
          selectedId: 'preto',
          perUnit: 1,
          formula: 'PRINT_BLACK',
          lossPercent: 0,
          minimum: null,
        },
      ],
    },
  ],
});

const variation = (
  option: EngineOption | null,
  frontColors: number,
  backColors: number,
): EngineVariation => ({
  id: 'v',
  name: 'variação',
  unitPrice: null,
  print: {
    paper: option ? { ...option, id: `variation-paper:${option.id}` } : null,
    frontColors,
    backColors,
  },
});

const run = (engineVariation: EngineVariation | null, quantity = 1000) => {
  const computed = computeAssembly(card(quantity), deps, engineVariation);
  const [papel, cor, preto] = computed.blocks[0].lines;
  return { computed, papel, cor, preto };
};

describe('print: a regra', () => {
  it('a A4 vale um print por lado; a A3, a Super A3 e a A3+ valem dois', () => {
    expect(printsPerSide({ width: 0.21, height: 0.297 })).toBe(1);
    expect(printsPerSide({ width: 0.148, height: 0.21 })).toBe(1);
    expect(printsPerSide({ width: 0.297, height: 0.42 })).toBe(2);
    expect(printsPerSide({ width: 0.32, height: 0.45 })).toBe(2);
    expect(printsPerSide({ width: 0.329, height: 0.483 })).toBe(2);
  });

  it('uma cor é preto, mais de uma é colorido, zero não imprime', () => {
    expect(printSides({ frontColors: 4, backColors: 4 })).toEqual({
      color: 2,
      black: 0,
    });
    expect(printSides({ frontColors: 4, backColors: 1 })).toEqual({
      color: 1,
      black: 1,
    });
    expect(printSides({ frontColors: 1, backColors: 0 })).toEqual({
      color: 0,
      black: 1,
    });
    expect(printSides(null)).toEqual({ color: 1, black: 0 });
  });
});

describe('print: a variação na composição', () => {
  it('sem variação vale a folha escolhida na linha e 4x0', () => {
    const { computed, papel, cor, preto } = run(null);
    expect(papel.sheetYield?.sheets).toBe(34);
    expect(papel.cost).toBe(34 * 58);
    // 34 folhas × 2 prints por lado × 1 lado
    expect(cor.quantity).toBe(68);
    expect(cor.cost).toBe(68 * 31);
    expect(preto.quantity).toBe(0);
    expect(computed.cost).toBe(34 * 58 + 68 * 31);
  });

  it('4x4 dobra os prints coloridos', () => {
    const { cor, preto, computed } = run(variation(sra3x300, 4, 4));
    expect(cor.quantity).toBe(136);
    expect(preto.quantity).toBe(0);
    expect(computed.cost).toBe(34 * 58 + 136 * 31);
  });

  it('o papel da variação troca a folha e o custo do material', () => {
    const { papel, cor, preto, computed } = run(variation(sra3x250, 1, 0));
    expect(papel.selected?.name).toBe('Couché 250 g · Super A3');
    expect(papel.cost).toBe(34 * 48);
    expect(cor.quantity).toBe(0);
    expect(preto.quantity).toBe(68);
    expect(computed.cost).toBe(34 * 48 + 68 * 11);
  });

  it('4x1 conta um lado em cor e um em preto', () => {
    const { cor, preto } = run(variation(sra3x300, 4, 1));
    expect(cor.quantity).toBe(68);
    expect(preto.quantity).toBe(68);
  });

  it('o papel fora das opções da linha entra assim mesmo, e a A4 vale um print', () => {
    const { papel, cor } = run(variation(a4x90, 4, 4));
    expect(papel.selected?.name).toBe('Sulfite 90 g · A4');
    const sheets = papel.sheetYield!.sheets;
    // 12 cartões por A4: 84 folhas para 1.000
    expect(papel.sheetYield?.perSheet).toBe(12);
    expect(sheets).toBe(84);
    expect(papel.cost).toBe(84 * 7);
    expect(cor.quantity).toBe(84 * 1 * 2);
  });

  it('a variação só com as cores mantém o papel da linha', () => {
    const { papel, cor } = run(variation(null, 4, 4));
    expect(papel.selected?.name).toBe('Couché 300 g · Super A3');
    expect(cor.quantity).toBe(136);
  });

  it('o custo cai com a tiragem na proporção das folhas', () => {
    const small = run(variation(sra3x300, 4, 0), 100);
    expect(small.papel.sheetYield?.sheets).toBe(4);
    expect(small.cor.quantity).toBe(8);
  });
});
