/**
 * A impressora digital da gráfica rápida no PRO (18/12/2026). A configuração
 * mora no patrimônio, como no legado: qual configuração produtiva é o print
 * colorido e qual é o preto. O produto que imprime nela só oferece essas
 * cores. Os papéis não são da máquina (Maicol, 20/12/2026): entram na
 * composição do produto, como material.
 */
export type DigitalPrinter = {
  colorSetupId: string | null;
  blackSetupId: string | null;
};

const idOf = (value: unknown) =>
  typeof value === 'string' && value ? value : null;

/** Lê o que está gravado no patrimônio; qualquer outra coisa é nulo. */
export const parseDigitalPrinter = (raw: unknown): DigitalPrinter | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const data = raw as Record<string, unknown>;
  return {
    colorSetupId: idOf(data.colorSetupId),
    blackSetupId: idOf(data.blackSetupId),
  };
};

/** As cores que a máquina faz: 4x1 pede as duas configurações. */
export const PRINT_COLOR_CODES = ['4x0', '4x1', '4x4', '1x0', '1x1'] as const;

export const colorsOf = (printer: {
  colorSetupId: string | null;
  blackSetupId: string | null;
}) =>
  PRINT_COLOR_CODES.filter((code) => {
    const [front, back] = code.split('x').map(Number);
    const sides = [front, back].filter((colors) => colors > 0);
    const needsColor = sides.some((colors) => colors > 1);
    const needsBlack = sides.some((colors) => colors === 1);
    return (
      (!needsColor || !!printer.colorSetupId) &&
      (!needsBlack || !!printer.blackSetupId)
    );
  });

/**
 * As cores que entram sozinhas na tabela do produto: o colorido e o preto,
 * frente ou frente e verso. O 4x1 fica à escolha de quem monta.
 */
export const TABLE_COLOR_CODES = ['4x0', '4x4', '1x0', '1x1'];

/** O material do recurso da linha: `material:<id>` ou `material:<id>:<cor>`. */
export const materialIdOf = (resourceId: string) =>
  resourceId.startsWith('material:') ? resourceId.split(':')[1] || null : null;

/**
 * Uma linha só de impressão (18/12/2026): quem monta o produto escolhe a
 * impressora uma vez. Pela configuração escolhida sai a fórmula certa (cor ou
 * preto) e a outra configuração da mesma impressora, que entra sozinha.
 */
export type PrintFormula = 'PRINT_COLOR' | 'PRINT_BLACK';

export const printPairOf = (
  refs: { color: string | null; black: string | null },
  chosen: string,
): {
  formula: PrintFormula;
  sibling: { formula: PrintFormula; ref: string } | null;
} | null => {
  if (chosen === refs.color) {
    return {
      formula: 'PRINT_COLOR',
      sibling:
        refs.black && refs.black !== chosen
          ? { formula: 'PRINT_BLACK', ref: refs.black }
          : null,
    };
  }
  if (chosen === refs.black) {
    return {
      formula: 'PRINT_BLACK',
      sibling: refs.color ? { formula: 'PRINT_COLOR', ref: refs.color } : null,
    };
  }
  return null;
};
