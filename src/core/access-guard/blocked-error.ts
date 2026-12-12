import { HttpException } from '@nestjs/common';

/**
 * A resposta para quem está bloqueado por atividade suspeita (seguranca.md,
 * SEG-4): 423, com um código que a tela reconhece para mostrar a mensagem.
 * Desde 12/12/2026 o bloqueio é da empresa: na primeira vez a pessoa se
 * justifica pelo suporte; na segunda (`definitive`), a instrução é não liberar.
 */
export const blockedError = (definitive = false) =>
  new HttpException(
    {
      code: 'SUSPICIOUS_ACTIVITY',
      definitive,
      message: definitive
        ? 'O acesso desta empresa foi bloqueado definitivamente por atividade suspeita repetida.'
        : 'O acesso desta empresa foi bloqueado por atividade suspeita. Fale com o suporte do Atrupe para explicar o que aconteceu e pedir a análise.',
    },
    423,
  );
