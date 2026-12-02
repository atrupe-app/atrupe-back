/**
 * O que o casamento automático faz com a linha do extrato (revisão de
 * 17/11/2026, decisão 5; Maicol, 02/12/2026): **nada é baixado sozinho**.
 *
 * - Até 3 dias úteis e com um par só, o sistema **reconhece** a linha: ela
 *   fica como sugestão marcada "reconhecida" (✅), e a baixa da parcela só
 *   acontece quando a pessoa confirma.
 * - Com mais de um par do mesmo valor, ou fora dos 3 dias, é só sugestão: o
 *   nome do extrato e a memória ajudam a ordenar, e a pessoa escolhe.
 * - O lançamento que já está realizado no sistema não tem baixa a fazer:
 *   reconhecido, ele casa de vez (a linha só aponta para ele).
 */

export type MatchKind = 'transaction' | 'receivable' | 'payable';
export type MatchReason = 'AUTO' | 'MEMORY' | 'NAME' | null;

export type MatchDecision = {
  status: 'MATCHED' | 'SUGGESTED';
  reason: MatchReason;
  /** Guarda a parcela na linha, para a confirmação baixar. */
  keepInstallment: boolean;
  /** Ensina a memória agora (só quando casou de vez e sem dúvida). */
  remember: boolean;
};

export const AUTO_DAYS = 3;

export function decideMatch(input: {
  kind: MatchKind;
  /** Quantos pares do mesmo valor havia na janela. */
  pairs: number;
  /** O nome ou a memória passou por cima da data mais perto. */
  overrodeDate: boolean;
  businessDays: number;
  reason: 'MEMORY' | 'NAME' | null;
}): MatchDecision {
  const recognized =
    input.pairs === 1 && !input.overrodeDate && input.businessDays <= AUTO_DAYS;
  if (input.kind === 'transaction') {
    return recognized
      ? {
          status: 'MATCHED',
          reason: null,
          keepInstallment: false,
          remember: true,
        }
      : {
          status: 'SUGGESTED',
          reason: input.reason,
          keepInstallment: false,
          remember: false,
        };
  }
  return {
    status: 'SUGGESTED',
    reason: recognized ? 'AUTO' : input.reason,
    keepInstallment: true,
    remember: false,
  };
}
