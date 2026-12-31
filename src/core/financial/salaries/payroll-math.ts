import { ItemType, PayrollBehavior } from '@prisma/client';

/**
 * As contas da folha com comportamento (ALT-18, ALT-19, F-14), sem banco.
 * Valores em centavos. O type/amount antigo continua para as telas de hoje e
 * fica em sincronia com o comportamento, o acréscimo e o desconto.
 */

export type PayrollLine = {
  isSet: boolean;
  behavior: PayrollBehavior | null;
  increase: number | null;
  discount: number | null;
  type: ItemType;
  amount: number;
};

/** O comportamento, o acréscimo e o desconto de uma linha (o antigo, se faltar). */
export const valuesOf = (line: PayrollLine) => {
  if (line.behavior) {
    return {
      behavior: line.behavior,
      increase: line.increase ?? 0,
      discount: line.discount ?? 0,
    };
  }
  return fromLegacy(line.type, line.amount);
};

/** O type/amount antigo a partir do comportamento. */
export const legacyOf = (
  behavior: PayrollBehavior,
  increase: number,
  discount: number,
): { type: ItemType; amount: number } => {
  switch (behavior) {
    case 'ONLY_DISCOUNT':
      return { type: 'DISCOUNT', amount: discount };
    case 'ADVANCE':
      return { type: 'ADVANCE', amount: increase };
    case 'INCREASE_AND_DISCOUNT': {
      const net = increase - discount;
      return net >= 0
        ? { type: 'INCREASE', amount: net }
        : { type: 'DISCOUNT', amount: -net };
    }
    default:
      return { type: 'INCREASE', amount: increase };
  }
};

/** O comportamento a partir do type/amount antigo. */
export const fromLegacy = (type: ItemType, amount: number) => {
  const value = Math.round(amount || 0);
  switch (type) {
    case 'DISCOUNT':
      return {
        behavior: 'ONLY_DISCOUNT' as const,
        increase: 0,
        discount: value,
      };
    case 'ADVANCE':
      return { behavior: 'ADVANCE' as const, increase: value, discount: 0 };
    default:
      return {
        behavior: 'ONLY_INCREASE' as const,
        increase: value,
        discount: 0,
      };
  }
};

/** O comportamento manda no que pode ter valor (ONLY_* zera o outro lado). */
export const coherent = (
  behavior: PayrollBehavior,
  increase: number,
  discount: number,
) => ({
  behavior,
  increase: behavior === 'ONLY_DISCOUNT' ? 0 : Math.max(0, increase),
  discount:
    behavior === 'ONLY_INCREASE' ||
    behavior === 'PROVISION' ||
    behavior === 'ADVANCE'
      ? 0
      : Math.max(0, discount),
});

/**
 * O custo da linha para a empresa: acréscimo menos desconto, nunca
 * negativo; a linha fora da folha não custa. O adiantamento é parte do
 * salário já contado, não custo a mais.
 */
export const finalCostOf = (line: PayrollLine) => {
  if (!line.isSet) return 0;
  const { behavior, increase, discount } = valuesOf(line);
  if (behavior === 'ADVANCE') return 0;
  return Math.max(0, increase - discount);
};

/**
 * Os totais do colaborador: o custo (é o custo de mão de obra do setor na
 * base de custos, ALT-19), a folha a pagar (sem as provisões nem o
 * adiantamento) e a provisão do mês (custa agora, é paga depois).
 */
export const employeeTotalsOf = (lines: PayrollLine[]) => {
  let employeeCost = 0;
  let employeePayroll = 0;
  let totalIncrease = 0;
  let totalDiscount = 0;
  let employeeProvision = 0;
  for (const line of lines) {
    if (!line.isSet) continue;
    const { behavior, increase, discount } = valuesOf(line);
    employeeCost += finalCostOf(line);
    if (behavior === 'PROVISION') employeeProvision += finalCostOf(line);
    if (behavior === 'ADVANCE') continue;
    totalIncrease += increase;
    totalDiscount += discount;
    if (behavior !== 'PROVISION') employeePayroll += increase - discount;
  }
  return {
    employeeCost,
    employeePayroll,
    totalIncrease,
    totalDiscount,
    employeeProvision,
  };
};

/**
 * Os lançamentos da folha mensal de uma linha: a provisão não é paga no mês;
 * o acréscimo e o desconto viram dois lançamentos. Acréscimo, desconto e
 * adiantamento saem do type/amount, que fica em sincronia: o lançamento é o
 * de sempre, sem o arredondamento do backfill.
 */
export const payrollEntriesOf = (
  line: PayrollLine,
): { type: ItemType; amount: number }[] => {
  switch (line.behavior) {
    case 'PROVISION':
      return [];
    case 'INCREASE_AND_DISCOUNT': {
      const { increase, discount } = valuesOf(line);
      return [
        ...(increase > 0
          ? [{ type: 'INCREASE' as const, amount: increase }]
          : []),
        ...(discount > 0
          ? [{ type: 'DISCOUNT' as const, amount: discount }]
          : []),
      ];
    }
    default:
      return [{ type: line.type, amount: line.amount }];
  }
};

/**
 * A linha nova de um colaborador a partir do item da empresa: os valores
 * padrão do item, com o type/amount junto. Os encargos nascem fora da
 * folha e entram pelo salário base, só para CLT.
 */
export const setupFromTemplate = (template: {
  name: string;
  type: ItemType;
  defaultAmount: number | null;
  behavior: PayrollBehavior | null;
  defaultIncrease: number | null;
  defaultDiscount: number | null;
  derivedFromSalary: boolean;
}) => {
  if (!template.behavior) {
    return {
      name: template.name,
      type: template.type,
      amount: template.defaultAmount || 0,
      isSet: true,
    };
  }
  const values = coherent(
    template.behavior,
    template.defaultIncrease ?? 0,
    template.defaultDiscount ?? 0,
  );
  return {
    name: template.name,
    ...values,
    ...legacyOf(values.behavior, values.increase, values.discount),
    isSet: !template.derivedFromSalary,
  };
};

/** Os itens da folha que o sistema gera do salário base (ALT-18). */
export const CHARGE_KEYS = [
  'INSS',
  'INSS_EMPLOYER',
  'FGTS',
  'THIRTEENTH',
  'VACATION',
] as const;

/** Os encargos com alíquota editável pela empresa. */
export const RATE_KEYS = ['INSS', 'INSS_EMPLOYER', 'FGTS'];

/**
 * A alíquota padrão do INSS da empresa (patronal) pelo regime tributário
 * do emissor padrão: 20 % no regime normal e sem configuração fiscal; no
 * Simples Nacional (CRT 1 e 2) e no MEI (4), a contribuição já vai na guia
 * única, então zero (decisão do PO, 14/10).
 */
export const employerInssRateOf = (crt: number | null | undefined) =>
  crt === 1 || crt === 2 || crt === 4 ? 0 : 20;
export type ChargeKey = (typeof CHARGE_KEYS)[number];

export const CHARGE_TEMPLATES: Record<
  ChargeKey,
  {
    name: string;
    behavior: PayrollBehavior;
    rate: number | null;
    fixedByLaw: boolean;
  }
> = {
  INSS: {
    name: 'INSS',
    behavior: 'INCREASE_AND_DISCOUNT',
    rate: 8,
    fixedByLaw: false,
  },
  // A parte da empresa: custa no mês e não sai na folha do colaborador
  INSS_EMPLOYER: {
    name: 'INSS da empresa',
    behavior: 'PROVISION',
    rate: 20,
    fixedByLaw: false,
  },
  FGTS: { name: 'FGTS', behavior: 'PROVISION', rate: 8, fixedByLaw: false },
  THIRTEENTH: {
    name: '13º salário + FGTS + INSS',
    behavior: 'PROVISION',
    rate: null,
    fixedByLaw: true,
  },
  VACATION: {
    name: 'Férias + FGTS + INSS',
    behavior: 'PROVISION',
    rate: null,
    fixedByLaw: true,
  },
};

/**
 * Os encargos da CLT a partir do salário base (F-14): o INSS do
 * colaborador (descontado dele), o INSS da empresa e o FGTS pelas alíquotas
 * dos itens da empresa. O 13º é 1/12 do salário ao mês. As férias são só o
 * terço (1/12 ÷ 3), como no legado: o salário do mês de férias já está nos
 * doze salários do ano, e o que a empresa paga a mais é o terço (30/12/2026;
 * antes eram 1/12, o mesmo valor do 13º). Os dois levam o INSS da empresa e
 * o FGTS. Pró-labore e MEI/PJ não têm encargos da CLT (F-9, F-10).
 */
export const chargesOf = (
  contract: 'CLT' | 'PRO_LABORE' | 'MEI_PJ' | null,
  baseSalary: number,
  rates: { inss: number; inssEmployer: number; fgts: number },
): Record<ChargeKey, { increase: number; discount: number }> | null => {
  if (contract !== 'CLT' || !(baseSalary > 0)) return null;
  const inss = Math.round((baseSalary * rates.inss) / 100);
  const inssEmployer = Math.round((baseSalary * rates.inssEmployer) / 100);
  const fgts = Math.round((baseSalary * rates.fgts) / 100);
  const twelfth = baseSalary / 12;
  const companyCharges = 1 + (rates.inssEmployer + rates.fgts) / 100;
  const thirteenth = Math.round(twelfth * companyCharges);
  const vacationThird = Math.round((twelfth / 3) * companyCharges);
  return {
    INSS: { increase: inss, discount: inss },
    INSS_EMPLOYER: { increase: inssEmployer, discount: 0 },
    FGTS: { increase: fgts, discount: 0 },
    THIRTEENTH: { increase: thirteenth, discount: 0 },
    VACATION: { increase: vacationThird, discount: 0 },
  };
};
