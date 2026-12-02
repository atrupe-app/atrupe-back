import { HttpException } from '@nestjs/common';

/**
 * A resposta para quem está bloqueado por atividade suspeita (seguranca.md,
 * SEG-4): 423, com um código que a tela reconhece para mostrar a mensagem.
 */
export const blockedError = () =>
  new HttpException(
    {
      code: 'SUSPICIOUS_ACTIVITY',
      message:
        'Acesso bloqueado por atividade suspeita. Fale com o administrador da sua conta.',
    },
    423,
  );
