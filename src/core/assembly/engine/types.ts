/**
 * Os tipos do motor da composição (contrato da API, módulo 1, parte A). O
 * motor trabalha em metros (medidas, folha) e em centavos (custo e venda);
 * a API recebe e devolve milímetros e converte na borda. O perfil do material
 * fica em milímetros, como o cadastro guarda.
 *
 * São os mesmos tipos do mock do front (app-web, composicao/assembly.ts),
 * sem o que só a tela usa.
 */

export type ResourceKind = 'MACHINE' | 'MATERIAL' | 'LABOR' | 'OUTSOURCED';

/** As fórmulas do legado traduzidas para nomes (D3 §9.2), e as novas. */
export const FORMULA_KEYS = [
  'FIXED',
  'SELLER',
  'PER_AREA',
  'PER_UNIT',
  'PER_PERIMETER',
  'PER_WIDTH',
  'PER_HEIGHT',
  'PER_EXTRA',
  'PER_TIME',
  'PER_PERIMETER_DIV_EXTRA',
  'TIME_TIMES_EXTRA',
  'EQUAL_TIME',
  'PER_WIDTH_EXTRA',
  'PER_HEIGHT_EXTRA',
  'EXTRA_ONLY',
  'PER_AREA_DIV_EXTRA',
  'PER_PERIMETER_EXTRA',
  'DIV_EXTRA',
  'AREA_EXTRA',
  'PER_AREA_EXTRA',
  'SHEET_YIELD',
  // Gráfica rápida no PRO (18/12/2026): os prints da folha, pelos lados
  // coloridos e pelos lados pretos da variação
  'PRINT_COLOR',
  'PRINT_BLACK',
  'CUSTOM',
] as const;
export type FormulaKey = (typeof FORMULA_KEYS)[number];

export type DimensionRule =
  | 'NONE'
  | 'FREE_SIZE'
  | 'FREE_AREA'
  | 'FIXED_SIZE'
  | 'SAME_AS_PARENT';

export type QuantityMode = 'HIDDEN_ONE' | 'FREE' | 'AREA_RATIO';
export type ExtraFieldKind = 'NONE' | 'DECIMAL' | 'INTEGER';
export type LineMode = 'SINGLE' | 'CHOOSE' | 'LIST';

/** Regras de venda da etapa (MS-3 a MS-6). */
export type SaleRules = {
  quantityMode: QuantityMode;
  followsBase: boolean;
  dimension: DimensionRule;
  timeField: boolean;
  /** Tempo padrão da etapa, em minutos (IP-32) */
  timeFieldDefault: number;
  extraField: ExtraFieldKind;
  extraFieldName: string;
  extraFieldDefault: number;
  descriptionEditable: boolean;
};

export type UnitKind =
  | 'AREA'
  | 'LENGTH'
  | 'WEIGHT'
  | 'CAPACITY'
  | 'DISTANCE'
  | 'DURATION'
  | 'UNITY'
  // A folha (Papéis no LITE, 13/10/2026): vendida por folha, como a unidade
  | 'SHEET';

export type Measure = { quantity: number; width: number; height: number };

/** Uma opção da linha: o recurso, já com o custo e a venda resolvidos. */
export type EngineOption = {
  id: string;
  resourceId?: string;
  configName?: string;
  name: string;
  unit: string;
  /** Centavos por unidade do recurso; mão de obra, por minuto */
  unitCost: number;
  /** Venda do cadastro; sem ela, custo × markup de referência (IP-25) */
  unitSale?: number | null;
  /** Folha, em metros (AP-2) */
  sheet?: { width: number; height: number; wholeSheets?: boolean } | null;
  /** Perfil, em milímetros (MT-10.1) */
  profile?: { x: number; y: number; barLength?: number | null } | null;
  /** Quilos por unidade de venda */
  weight?: number | null;
  /** Consumo, perda e mínimo próprios da opção (IP-26) */
  perUnit?: number;
  lossPercent?: number;
  minimum?: number | null;
  /** A marca e a cor da variação do material, para a venda perguntar */
  brand?: string;
  color?: string;
};

export type EngineLine = {
  id: string;
  name: string;
  kind: ResourceKind;
  mode: LineMode;
  options: EngineOption[];
  selectedId: string;
  perUnit: number;
  formula: FormulaKey;
  lossPercent: number;
  minimum: number | null;
  overridden?: boolean;
  sourceLineId?: string;
  addedHere?: boolean;
  /**
   * O material que o vendedor escolhe a marca e a cor na venda: no cadastro a
   * linha é um recurso só (este), e as opções são as variações dele
   */
  variationsOf?: string;
  /** A marca e a cor já foram escolhidas (item montado na hora) */
  variationPicked?: boolean;
  optional?: boolean;
  optionalDefault?: boolean;
  fieldName?: string;
  formulaId?: string;
  people?: number;
  /** Aproveitamento de folha, em milímetros (AP-3, AP-4) */
  sheetMargin?: number;
  sheetGap?: number;
  chargeWholeSheets?: boolean;
  /** Precisão do tempo na tela (20/11/2026); o motor não usa */
  timePrecision?: string;
};

export type EngineBlock = {
  id: string;
  processId: string | null;
  name: string;
  localName?: string;
  partProductId?: string;
  sector: string;
  dependsOn: string[];
  baseBlockId: string | null;
  /**
   * O preparo, em minutos: só tempo, para o gerenciador de produção do ELITE.
   * Não soma custo nem preço (Maicol, 31/12/2026)
   */
  setupMinutes: number;
  originalRules: SaleRules;
  localRules: SaleRules | null;
  lines: EngineLine[];
  /** Medida fixa que ignora as regras: a base simulada do processo (§9.1) */
  fixedMeasure?: Measure;
  /** O processo de origem foi inativado (PAD-7) */
  processInactive?: boolean;
  /**
   * A etapa paga por uma cobrança por unidade que não é a principal (Ilhós
   * por unidade): a quantidade da etapa é a vendida nessa cobrança
   */
  chargeQuantity?: number;
};

export type QuoteField = {
  id: string;
  name: string;
  defaultValue: number;
  allowsFraction?: boolean;
};

export type ProductFormula = {
  id: string;
  name: string;
  expression: string;
  processId?: string;
};

export type PriceTier = { from: number; unitPrice: number };

export type EngineVariation = {
  id: string;
  name: string;
  unitPrice: number | null;
  /** Tabela própria da variação (FQ-4); sem ela, vale a do produto */
  priceTiers?: PriceTier[] | null;
  /**
   * O impresso da variação (gráfica rápida no PRO, 18/12/2026): o papel dela
   * entra na linha que escolhe a folha, e as cores dizem quantos lados são
   * impressos em cor e quantos em preto.
   */
  print?: VariationPrint | null;
  /** Os dias do período, na variação do produto de locação */
  rentalDays?: number;
};

export type VariationPrint = {
  /** O papel da variação, já como opção de linha (folha em metros) */
  paper?: EngineOption | null;
  /** Cores da frente e do verso: 4x4 é { 4, 4 }, 1x0 é { 1, 0 } */
  frontColors: number;
  backColors: number;
};

export type EngineAssembly = {
  productId: string;
  name: string;
  unitKind: UnitKind;
  /** Centavos por unidade comercial */
  unitPrice: number | null;
  measure: Measure;
  unitAmount: number;
  priceTiers: PriceTier[];
  blocks: EngineBlock[];
  fields?: QuoteField[];
  formulas?: ProductFormula[];
  /** Produto inativado no cadastro: segue como parte, marcado (PAD-7) */
  inactive?: boolean;
  /**
   * O impresso (produto do tipo Gráfica, 19/12/2026): o padrão da gráfica
   * entra na contagem de folhas. A peça cresce a sangria de cada lado e o
   * trabalho leva as folhas de acerto. Sem tamanho no cadastro, a peça é a
   * folha inteira.
   */
  print?: { bleedMm: number; setupSheets: number; pieceIsSheet: boolean };
  /**
   * Os dias do período do produto de locação (área 14, 01/01/2027): a
   * máquina medida em dias (o painel) entra pelos dias alugados. Nulo no
   * produto que não é de locação.
   */
  rentalDays?: number;
};

export type SheetYield = {
  sheetName: string;
  firstFit: number;
  secondFit: number;
  perSheet: number;
  sheets: number;
  leftover: number;
  charged: number;
  marginMm: number;
  gapMm: number;
  /** Sangria usada por lado e folhas de acerto somadas (impresso) */
  bleedMm?: number;
  setupSheets?: number;
};

export type ComputedLine = EngineLine & {
  people?: number;
  sheetYield: SheetYield | null;
  extraValue: number | null;
  formulaName: string | null;
  selected: EngineOption | null;
  quantity: number | null;
  minimumApplied: boolean;
  effective: {
    perUnit: number;
    lossPercent: number;
    minimum: number | null;
    own: boolean;
  };
  cost: number | null;
  sale: number | null;
};

export type FlowStage = {
  id: string;
  name: string;
  sector: string;
  dependsOn: string[];
  processId: string | null;
  partProductId: string | null;
  partFlow: FlowStage[] | null;
};

export type ComputedBlock = Omit<EngineBlock, 'lines'> & {
  rules: SaleRules;
  measure: Measure;
  cost: number;
  sale: number;
  lines: ComputedLine[];
  part: { productId: string; name: string; stages: number } | null;
  partFlow: FlowStage[] | null;
  partLines: ComputedLine[];
  partSetupMinutes: number;
  processInactive: boolean;
  partInactive: boolean;
};

export type ResourceSummary = {
  id: string;
  name: string;
  kind: ResourceKind;
  unit: string;
  quantity: number;
  cost: number;
  sale: number;
  people?: number;
};

export type ComputedAssembly = Omit<
  EngineAssembly,
  'blocks' | 'fields' | 'formulas'
> & {
  area: number;
  blocks: ComputedBlock[];
  resourceSummary: ResourceSummary[];
  fields: (QuoteField & { usedBy: string[] })[];
  formulas: (ProductFormula & { usedBy: string[]; error: string | null })[];
  cost: number;
  suggestedPrice: number;
  saleAmount: number;
  priceForMeasure: number | null;
  suggestedUnitPrice: number;
  margin: number | null;
  activeVariation: EngineVariation | null;
  activeTier: PriceTier | null;
  effectiveTiers: PriceTier[];
  tiersFromVariation: boolean;
};

/** O que o motor pede de fora: partes, nomes e o markup de referência. */
export type EngineDeps = {
  /** Custo × markup quando o recurso não tem venda própria (IP-25, PR-1) */
  referenceMarkup: number;
  /** A composição do produto usado como parte (IP-9), ou nulo */
  partOf: (productId: string) => EngineAssembly | null;
  /** O nome do recurso no cadastro, para o resumo (IP-34) */
  resourceName?: (resourceId: string) => string | undefined;
};
