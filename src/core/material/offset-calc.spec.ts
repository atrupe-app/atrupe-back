import {
  OffsetJob,
  OffsetMachine,
  bestForMachine,
  fit,
  machineSheetsOf,
  rankMachines,
} from './offset-calc';

// O exemplo do cliente (29/10/2026): 50.000 panfletos 10 × 21, 4x4, couché 90
const paper = { name: 'Couché 90 g', width: 660, height: 960, costCents: 52 };
const job: OffsetJob = {
  width: 100,
  height: 210,
  quantity: 50000,
  frontColors: 4,
  backColors: 4,
  bleedMm: 2,
  workAndTurn: 'AUTO',
};
const machine = (data: Partial<OffsetMachine>): OffsetMachine => ({
  id: 'f2-4',
  name: 'Offset formato 2 · 4 cores',
  maxWidth: 420,
  maxHeight: 640,
  minWidth: 210,
  minHeight: 280,
  gripperMm: 10,
  towers: 4,
  workAndTurn: true,
  makereadySheetsPerPlate: 50,
  plateCents: 2200,
  engravingCents: 1200,
  setupMinutesPerPlate: 10,
  hourCents: 28000,
  sheetsPerHour: 9000,
  ...data,
});

describe('o cálculo da gráfica offset', () => {
  it('as peças entram na melhor das duas posições', () => {
    expect(fit(410, 640, 104, 214).count).toBe(6);
  });

  it('a folha inteira 66 × 96 dá duas folhas de máquina para a formato 2', () => {
    const sheets = machineSheetsOf(paper, machine({}));
    expect(sheets.some((sheet) => sheet.perFullSheet === 2)).toBe(true);
    expect(
      sheets.every((sheet) => sheet.short <= 420 && sheet.long <= 640),
    ).toBe(true);
  });

  it('4x4 com tira e retira usa 4 chapas; sem ele, 8', () => {
    const turned = bestForMachine(job, paper, machine({}))!;
    expect(turned.workAndTurn).toBe(true);
    expect(turned.plates).toBe(4);
    // O tira e retira pede um número par de peças na folha
    expect(turned.piecesPerSheet % 2).toBe(0);
    const straight = bestForMachine(
      { ...job, workAndTurn: 'NO' },
      paper,
      machine({}),
    )!;
    expect(straight.plates).toBe(8);
  });

  it('o acerto soma folhas fixas por chapa à tiragem', () => {
    const result = bestForMachine(job, paper, machine({}))!;
    expect(result.makereadySheets).toBe(result.plates * 50);
    expect(result.machineSheets).toBe(
      result.runSheets + result.makereadySheets,
    );
    expect(result.runSheets).toBe(
      Math.ceil(job.quantity / result.piecesPerSheet),
    );
    expect(result.fullSheets).toBe(
      Math.ceil(result.machineSheets / result.sheet.perFullSheet),
    );
  });

  it('4x0 numa máquina de uma torre passa quatro vezes', () => {
    const result = bestForMachine(
      { ...job, backColors: 0 },
      paper,
      machine({ towers: 1 }),
    )!;
    expect(result.plates).toBe(4);
    expect(result.passesPerSheet).toBe(4);
  });

  it('fica com a máquina de menor custo e separa a que não aceita o papel', () => {
    const { viable, unfit } = rankMachines(job, paper, [
      machine({ id: 'cara', name: 'Cara', hourCents: 90000 }),
      machine({ id: 'barata', name: 'Barata', hourCents: 9000 }),
      machine({
        id: 'pequena',
        name: 'Pequena',
        maxWidth: 80,
        maxHeight: 90,
        minWidth: 50,
        minHeight: 50,
      }),
    ]);
    expect(viable.map((row) => row.machineId)).toEqual(['barata', 'cara']);
    expect(unfit).toEqual([{ id: 'pequena', name: 'Pequena' }]);
  });

  it('sem custo cadastrado, escolhe a que gasta menos papel', () => {
    const free = { ...paper, costCents: 0 };
    const zero = { hourCents: 0, plateCents: 0, engravingCents: 0 };
    const { viable } = rankMachines(job, free, [
      machine({ id: 'a', ...zero, makereadySheetsPerPlate: 500 }),
      machine({ id: 'b', ...zero, makereadySheetsPerPlate: 10 }),
    ]);
    expect(viable[0].machineId).toBe('b');
  });
});
