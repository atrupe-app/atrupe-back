/**
 * O cálculo da gráfica offset (área 8 §3.11.1 e §3.11.2, OF-1 a OF-7 e
 * GR-1; desenhado na vitrine em 17/11/2026 e trazido para o servidor em
 * 28/11/2026). Funções puras. Medidas em milímetros, valores em centavos.
 *
 * O caminho do papel (OF-2): a folha inteira (660 × 960) é cortada em
 * folhas de máquina, e a folha de máquina recebe as peças. A peça ocupa o
 * tamanho final mais a sangria (GR-1). A pinça é da máquina e come a borda
 * de entrada.
 */

export type OffsetPaper = {
  name: string;
  /** A folha inteira, como o papel é comprado */
  width: number;
  height: number;
  /** O custo de uma folha inteira; zero quando o cadastro não tem */
  costCents: number;
};

/** OF-7: a máquina offset, um tipo próprio de patrimônio. */
export type OffsetMachine = {
  id: string;
  name: string;
  /** O formato máximo e o mínimo da folha que a máquina aceita */
  maxWidth: number;
  maxHeight: number;
  minWidth: number;
  minHeight: number;
  /** A pinça, na borda maior da folha (a que entra na máquina) */
  gripperMm: number;
  /** Torres: quantas cores imprime por passada */
  towers: number;
  workAndTurn: boolean;
  /** OF-3: folhas de acerto por chapa, somadas à tiragem */
  makereadySheetsPerPlate: number;
  /** OF-1: a chapa e a gravação, por chapa */
  plateCents: number;
  engravingCents: number;
  /** O preparo por chapa, em minutos (CP-15: uma vez por trabalho) */
  setupMinutesPerPlate: number;
  hourCents: number;
  /** Folhas por hora, por passada */
  sheetsPerHour: number;
};

export type OffsetJob = {
  /** O tamanho final da peça (o do corte) */
  width: number;
  height: number;
  quantity: number;
  frontColors: number;
  backColors: number;
  /** A sangria por lado (GR-1.1) */
  bleedMm: number;
  /** AUTO: o cálculo usa o tira e retira quando a máquina aceita */
  workAndTurn: 'AUTO' | 'NO';
};

export type Fit = {
  count: number;
  cols: number;
  rows: number;
  rotated: boolean;
};

/** AP-1: quantas peças cabem, nas duas posições; fica a melhor. */
export const fit = (
  areaWidth: number,
  areaHeight: number,
  pieceWidth: number,
  pieceHeight: number,
): Fit => {
  const eps = 1e-6;
  const grid = (w: number, h: number, rotated: boolean): Fit => {
    const cols = w > 0 ? Math.floor((areaWidth + eps) / w) : 0;
    const rows = h > 0 ? Math.floor((areaHeight + eps) / h) : 0;
    return { count: Math.max(cols * rows, 0), cols, rows, rotated };
  };
  const straight = grid(pieceWidth, pieceHeight, false);
  const turned = grid(pieceHeight, pieceWidth, true);
  return turned.count > straight.count ? turned : straight;
};

export type MachineSheet = {
  /** O lado menor e o maior da folha de máquina */
  short: number;
  long: number;
  /** Folhas de máquina por folha inteira */
  perFullSheet: number;
  /** Corte exato (sem apara) ou refile para o formato da máquina */
  cut: 'EXACT' | 'TRIMMED';
};

const round1 = (value: number) => Math.round(value * 10) / 10;

const fitsMachine = (short: number, long: number, machine: OffsetMachine) => {
  const maxShort = Math.min(machine.maxWidth, machine.maxHeight);
  const maxLong = Math.max(machine.maxWidth, machine.maxHeight);
  const minShort = Math.min(machine.minWidth, machine.minHeight);
  const minLong = Math.max(machine.minWidth, machine.minHeight);
  const eps = 1e-6;
  return (
    short <= maxShort + eps &&
    long <= maxLong + eps &&
    short >= minShort - eps &&
    long >= minLong - eps
  );
};

/**
 * OF-2, o primeiro corte: as folhas de máquina que a folha inteira dá para
 * esta máquina. Entram as divisões exatas (meia, um quarto, um terço…) e o
 * formato máximo da máquina refilado da folha inteira.
 */
export const machineSheetsOf = (
  paper: OffsetPaper,
  machine: OffsetMachine,
): MachineSheet[] => {
  const list: MachineSheet[] = [];
  const add = (sheet: MachineSheet) => {
    const same = list.find(
      (item) =>
        Math.abs(item.short - sheet.short) < 0.1 &&
        Math.abs(item.long - sheet.long) < 0.1,
    );
    if (!same) list.push(sheet);
    else if (sheet.perFullSheet > same.perFullSheet) Object.assign(same, sheet);
  };
  for (let across = 1; across <= 4; across++) {
    for (let down = 1; down <= 4; down++) {
      const w = round1(paper.width / across);
      const h = round1(paper.height / down);
      const short = Math.min(w, h);
      const long = Math.max(w, h);
      if (!fitsMachine(short, long, machine)) continue;
      add({ short, long, perFullSheet: across * down, cut: 'EXACT' });
    }
  }
  const short = Math.min(machine.maxWidth, machine.maxHeight);
  const long = Math.max(machine.maxWidth, machine.maxHeight);
  const inFull = fit(paper.width, paper.height, short, long);
  if (inFull.count > 0) {
    add({ short, long, perFullSheet: inFull.count, cut: 'TRIMMED' });
  }
  return list;
};

export type OffsetResult = {
  machineId: string;
  machineName: string;
  sheet: MachineSheet;
  piecesPerSheet: number;
  workAndTurn: boolean;
  plates: number;
  /** Passadas na máquina por folha (frente e verso, e as cores além das torres) */
  passesPerSheet: number;
  runSheets: number;
  makereadySheets: number;
  machineSheets: number;
  fullSheets: number;
  setupMinutes: number;
  runMinutes: number;
  costs: {
    paperCents: number;
    platesCents: number;
    setupCents: number;
    runCents: number;
    totalCents: number;
  };
};

const passesOf = (colors: number, towers: number) =>
  colors > 0 ? Math.ceil(colors / Math.max(towers, 1)) : 0;

const evaluate = (
  job: OffsetJob,
  paper: OffsetPaper,
  machine: OffsetMachine,
  sheet: MachineSheet,
): OffsetResult | null => {
  const pieceWidth = job.width + job.bleedMm * 2;
  const pieceHeight = job.height + job.bleedMm * 2;
  // A pinça fica na borda maior: tira do lado menor
  const layout = fit(
    sheet.short - machine.gripperMm,
    sheet.long,
    pieceWidth,
    pieceHeight,
  );
  if (!layout.count) return null;

  // OF-6, tira e retira: frente e verso na mesma folha, com um jogo de
  // chapas. Pede as mesmas cores dos dois lados e um número par de peças
  const workAndTurn =
    job.backColors > 0 &&
    job.workAndTurn === 'AUTO' &&
    machine.workAndTurn &&
    job.frontColors === job.backColors &&
    layout.count >= 2;
  const piecesPerSheet = workAndTurn
    ? layout.count - (layout.count % 2)
    : layout.count;

  // OF-1: uma chapa por cor de cada lado; no tira e retira, só um lado
  const plates = workAndTurn
    ? job.frontColors
    : job.frontColors + job.backColors;
  const passesFront = passesOf(job.frontColors, machine.towers);
  const passesBack = workAndTurn
    ? passesFront
    : passesOf(job.backColors, machine.towers);
  const passesPerSheet = passesFront + passesBack;

  const runSheets = Math.ceil(job.quantity / piecesPerSheet);
  // OF-3: o acerto gasta folhas fixas por chapa, não um percentual
  const makereadySheets = plates * machine.makereadySheetsPerPlate;
  const machineSheets = runSheets + makereadySheets;
  const fullSheets = Math.ceil(machineSheets / sheet.perFullSheet);

  const setupMinutes = plates * machine.setupMinutesPerPlate;
  const runMinutes =
    ((machineSheets * passesPerSheet) / Math.max(machine.sheetsPerHour, 1)) *
    60;
  const paperCents = fullSheets * paper.costCents;
  const platesCents = plates * (machine.plateCents + machine.engravingCents);
  const setupCents = Math.round((setupMinutes / 60) * machine.hourCents);
  const runCents = Math.round((runMinutes / 60) * machine.hourCents);

  return {
    machineId: machine.id,
    machineName: machine.name,
    sheet,
    piecesPerSheet,
    workAndTurn,
    plates,
    passesPerSheet,
    runSheets,
    makereadySheets,
    machineSheets,
    fullSheets,
    setupMinutes,
    runMinutes: Math.round(runMinutes),
    costs: {
      paperCents,
      platesCents,
      setupCents,
      runCents,
      totalCents: paperCents + platesCents + setupCents + runCents,
    },
  };
};

/**
 * O melhor jeito de rodar o trabalho nesta máquina: a folha de máquina de
 * menor custo e, no empate (sem custo cadastrado), a que gasta menos papel.
 */
export const bestForMachine = (
  job: OffsetJob,
  paper: OffsetPaper,
  machine: OffsetMachine,
): OffsetResult | null => {
  let best: OffsetResult | null = null;
  for (const sheet of machineSheetsOf(paper, machine)) {
    const result = evaluate(job, paper, machine, sheet);
    if (result && (!best || better(result, best))) best = result;
  }
  return best;
};

const better = (a: OffsetResult, b: OffsetResult) =>
  a.costs.totalCents !== b.costs.totalCents
    ? a.costs.totalCents < b.costs.totalCents
    : a.fullSheets !== b.fullSheets
      ? a.fullSheets < b.fullSheets
      : a.plates < b.plates;

/**
 * OF-5: o cálculo testa as máquinas viáveis e fica com a de menor custo. O
 * mesmo orçamento dá sempre a mesma escolha; quem orça pode trocar.
 */
export const rankMachines = (
  job: OffsetJob,
  paper: OffsetPaper,
  machines: OffsetMachine[],
): { viable: OffsetResult[]; unfit: { id: string; name: string }[] } => {
  const viable: OffsetResult[] = [];
  const unfit: { id: string; name: string }[] = [];
  for (const machine of machines) {
    const result = bestForMachine(job, paper, machine);
    if (result) viable.push(result);
    else unfit.push({ id: machine.id, name: machine.name });
  }
  viable.sort((a, b) => (better(a, b) ? -1 : better(b, a) ? 1 : 0));
  return { viable, unfit };
};
