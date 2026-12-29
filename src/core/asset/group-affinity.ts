/**
 * A afinidade do grupo de bens equivalentes (Maicol, 18/12/2026): só se
 * agrupa o que faz o mesmo trabalho que é vendido. A unidade e o setor já
 * eram conferidos (P-5.2); aqui entram os modos de trabalho, que são as
 * configurações produtivas das máquinas.
 *
 * - Máquina sem configuração só se agrupa com máquina sem configuração: é o
 *   caso dos veículos, vendidos pelo km do grupo.
 * - Entre máquinas com configuração, os modos de uma precisam estar todos
 *   entre os da outra parte: a impressora só preta entra no grupo das que
 *   fazem colorido e preto, e conta só no print preto. Nomes diferentes para
 *   o mesmo modo não se agrupam, porque o custo ficaria repartido.
 * - O mesmo modo tem a mesma unidade em todas as máquinas.
 */
export type AffinitySetup = { name: string; unit: string };
export type AffinityMember = {
  id: string;
  name: string;
  setups: AffinitySetup[];
};

/** A chave do modo: o nome sem acento, sem maiúscula e sem espaço sobrando. */
export const modeKey = (name: string) =>
  name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

const list = (names: string[]) => names.map((name) => `"${name}"`).join(', ');

/**
 * O motivo de o bem não poder entrar (ou ficar) no grupo, ou nulo quando há
 * afinidade. `others` são os outros bens do grupo.
 */
export const groupAffinityProblem = (
  entering: AffinityMember,
  others: AffinityMember[],
): string | null => {
  const rest = others.filter((member) => member.id !== entering.id);
  if (!rest.length) return null;

  const groupModes = new Map<string, AffinitySetup>();
  rest.forEach((member) =>
    member.setups.forEach((setup) => {
      if (!groupModes.has(modeKey(setup.name))) {
        groupModes.set(modeKey(setup.name), setup);
      }
    }),
  );
  const groupNames = [...groupModes.values()].map((setup) => setup.name);

  if (!entering.setups.length && groupModes.size) {
    return `As máquinas deste grupo trabalham com configurações produtivas (${list(groupNames)}), e ${entering.name} não tem nenhuma. Cadastre as configurações dela com os mesmos nomes ou deixe-a fora do grupo.`;
  }
  if (entering.setups.length && !groupModes.size) {
    return `${entering.name} tem configurações produtivas, e os bens deste grupo não têm. Só se agrupam bens que trabalham do mesmo jeito.`;
  }
  if (!entering.setups.length) return null;

  const own = new Map(
    entering.setups.map((setup) => [modeKey(setup.name), setup] as const),
  );
  const differentUnit = [...own.entries()].find(
    ([key, setup]) =>
      groupModes.has(key) && groupModes.get(key)!.unit !== setup.unit,
  );
  if (differentUnit) {
    return `A configuração "${differentUnit[1].name}" tem outra unidade nas máquinas deste grupo. No grupo, o mesmo modo de trabalho usa a mesma unidade.`;
  }
  const ownInGroup = [...own.keys()].every((key) => groupModes.has(key));
  const groupInOwn = [...groupModes.keys()].every((key) => own.has(key));
  if (!ownInGroup && !groupInOwn) {
    const extra = [...own.entries()]
      .filter(([key]) => !groupModes.has(key))
      .map(([, setup]) => setup.name);
    return `${entering.name} não trabalha do mesmo jeito que as máquinas deste grupo: ela tem ${list(extra)}, e o grupo tem ${list(groupNames)}. Use os mesmos nomes de configuração para o mesmo trabalho, ou deixe-a fora do grupo.`;
  }
  return null;
};
