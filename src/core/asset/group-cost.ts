import { modeKey } from './group-affinity';

/**
 * O custo do grupo de bens equivalentes (Maicol, 18/12/2026): o custo somado
 * dividido pelo volume somado, e não a média simples dos custos por unidade.
 * O bem que produz mais pesa mais.
 *
 * O grupo de máquinas com configuração produtiva responde por modo de
 * trabalho ("Impressoras · Print colorido"): cada modo soma só as máquinas
 * que o fazem, com o custo e o volume delas naquele modo. O grupo de bens sem
 * configuração (veículos) responde com uma linha só.
 */
export type GroupMember = {
  /** Centavos por unidade do bem; nulo quando não há como calcular */
  unitCost: number | null;
  /** Volume mensal previsto do bem */
  productivity: number;
  setups: {
    name: string;
    unit: string;
    /** Centavos por unidade nesta configuração */
    unitCost: number | null;
    /** Volume mensal previsto nesta configuração */
    productivity: number;
  }[];
};

export type GroupMode = {
  key: string;
  name: string;
  unit: string;
  cost: number | null;
};

const weighted = (parts: { cost: number | null; volume: number }[]) => {
  const valid = parts.filter(
    (part): part is { cost: number; volume: number } =>
      part.cost !== null && part.volume > 0,
  );
  const volume = valid.reduce((sum, part) => sum + part.volume, 0);
  if (!volume) {
    // Sem volume informado, sobra a média simples do que houver
    const costs = parts
      .map((part) => part.cost)
      .filter((cost): cost is number => cost !== null);
    return costs.length
      ? Math.round(costs.reduce((sum, cost) => sum + cost, 0) / costs.length)
      : null;
  }
  return Math.round(
    valid.reduce((sum, part) => sum + part.cost * part.volume, 0) / volume,
  );
};

/** O custo por unidade do grupo de bens sem configuração. */
export const groupUnitCost = (members: GroupMember[]) =>
  weighted(
    members.map((member) => ({
      cost: member.unitCost,
      volume: member.productivity,
    })),
  );

/**
 * A chave do modo no endereço e no preço gravado: o nome sem acento, em
 * minúsculas e só com letras, números e hífen ("print-colorido"), para ir
 * numa URL sem escapar.
 */
export const modeSlug = (name: string) =>
  modeKey(name)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** Os modos de trabalho do grupo, na ordem em que aparecem nas máquinas. */
export const groupModes = (members: GroupMember[]): GroupMode[] => {
  const modes = new Map<
    string,
    {
      name: string;
      unit: string;
      parts: { cost: number | null; volume: number }[];
    }
  >();
  members.forEach((member) =>
    member.setups.forEach((setup) => {
      const key = modeSlug(setup.name);
      const mode = modes.get(key) ?? {
        name: setup.name,
        unit: setup.unit,
        parts: [],
      };
      mode.parts.push({ cost: setup.unitCost, volume: setup.productivity });
      modes.set(key, mode);
    }),
  );
  return [...modes.entries()].map(([key, mode]) => ({
    key,
    name: mode.name,
    unit: mode.unit,
    cost: weighted(mode.parts),
  }));
};

/** `<grupo>~<modo>`: a referência da linha do modo do grupo. */
export const GROUP_MODE_SEPARATOR = '~';
export const groupModeRef = (groupId: string, key: string) =>
  `${groupId}${GROUP_MODE_SEPARATOR}${key}`;
export const parseGroupRef = (ref: string) => {
  const at = ref.indexOf(GROUP_MODE_SEPARATOR);
  return at < 0
    ? { groupId: ref, mode: null as string | null }
    : { groupId: ref.slice(0, at), mode: ref.slice(at + 1) };
};
