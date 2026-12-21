import { groupModeRef, modeSlug } from './group-cost';

/**
 * O que muda nas composições quando uma máquina entra ou sai de um grupo
 * (Maicol, 18/12/2026).
 *
 * - Grupo de uma máquina só não é grupo: ela aparece nas composições com o
 *   nome dela. O grupo passa a valer com a segunda máquina.
 * - Ao entrar a segunda, as composições que usavam as duas máquinas passam a
 *   usar o grupo, modo a modo.
 * - Ao sair e sobrar uma só, as composições voltam a usar a máquina que ficou.
 * - Se a saída deixa o grupo sem um modo de trabalho (a única colorida saiu),
 *   esse modo se perde: é o que precisa sair das composições antes.
 *
 * Aqui só se planeja; quem confere o uso e grava é o serviço.
 */
export type ChangeSetup = { id: string; name: string };
export type ChangeMember = { id: string; setups: ChangeSetup[] };

export type GroupChangePlan = {
  /** O recurso que as linhas usam hoje e o que passam a usar */
  moves: { from: string; to: string }[];
  /** Recursos que deixam de existir: o modo sem máquina ou a máquina que sai */
  lost: string[];
};

const machineRef = (setupId: string) => `machine:${setupId}`;
const groupRef = (groupId: string, setupName: string) =>
  `machine-group:${groupModeRef(groupId, modeSlug(setupName))}`;

/** As máquinas com configuração contam; o bem sem configuração não tem modo. */
const withSetups = (members: ChangeMember[]) =>
  members.filter((member) => member.setups.length > 0);

/**
 * `asset` é a máquina que muda. `fromGroup` e `toGroup` trazem os OUTROS bens
 * ativos de cada grupo (sem ela). `leaves` diz que ela deixa de existir como
 * recurso (inativada ou vendida), e não só que trocou de grupo.
 */
export const planGroupChange = (input: {
  asset: ChangeMember;
  fromGroup: { id: string; others: ChangeMember[] } | null;
  toGroup: { id: string; others: ChangeMember[] } | null;
  leaves?: boolean;
}): GroupChangePlan => {
  const { asset, fromGroup, toGroup, leaves = false } = input;
  const moves: GroupChangePlan['moves'] = [];
  const lost: string[] = [];
  if (!asset.setups.length) return { moves, lost };

  const wasGrouped = !!fromGroup && withSetups(fromGroup.others).length >= 1;
  if (fromGroup && wasGrouped) {
    const remaining = withSetups(fromGroup.others);
    const has = (member: ChangeMember, name: string) =>
      member.setups.find((setup) => modeSlug(setup.name) === modeSlug(name));
    if (remaining.length >= 2) {
      // Continua grupo: só se perde o modo que só ela fazia
      for (const setup of asset.setups) {
        if (!remaining.some((member) => has(member, setup.name))) {
          lost.push(groupRef(fromGroup.id, setup.name));
        }
      }
    } else {
      // Sobra uma máquina: as composições voltam a usar a própria máquina
      const last = remaining[0];
      const modes = new Map<string, string>();
      [...asset.setups, ...last.setups].forEach((setup) => {
        if (!modes.has(modeSlug(setup.name))) {
          modes.set(modeSlug(setup.name), setup.name);
        }
      });
      for (const name of modes.values()) {
        const own = has(last, name);
        if (own) {
          moves.push({
            from: groupRef(fromGroup.id, name),
            to: machineRef(own.id),
          });
        } else {
          lost.push(groupRef(fromGroup.id, name));
        }
      }
    }
  } else if (leaves) {
    // Sozinha (fora de grupo, ou única do grupo): quem a usa fica sem máquina
    asset.setups.forEach((setup) => lost.push(machineRef(setup.id)));
  }

  if (toGroup && !leaves) {
    const others = withSetups(toGroup.others);
    if (others.length >= 1) {
      // Com ela o grupo passa a valer: as composições dela vão para o grupo
      for (const setup of asset.setups) {
        moves.push({
          from: machineRef(setup.id),
          to: groupRef(toGroup.id, setup.name),
        });
      }
      // E as da máquina que estava sozinha no grupo também
      if (others.length === 1) {
        for (const setup of others[0].setups) {
          moves.push({
            from: machineRef(setup.id),
            to: groupRef(toGroup.id, setup.name),
          });
        }
      }
    }
  }
  return { moves, lost };
};
