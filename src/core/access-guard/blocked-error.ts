import { HttpException } from '@nestjs/common';

/**
 * A resposta para quem está bloqueado por atividade suspeita (seguranca.md,
 * SEG-4): 423, com um código que a tela reconhece para mostrar a mensagem.
 * O bloqueio é da empresa (12/12/2026) e não existe bloqueio definitivo
 * (14/12/2026): a pessoa se justifica pelo suporte e o Super Admin libera,
 * quantas vezes forem. Quem não deve voltar vai para a lista negra.
 */
export const blockedError = () =>
  new HttpException(
    {
      code: 'SUSPICIOUS_ACTIVITY',
      message:
        'O acesso desta empresa foi bloqueado por atividade suspeita. Fale com o suporte do Atrupe para explicar o que aconteceu e pedir a análise.',
    },
    423,
  );
