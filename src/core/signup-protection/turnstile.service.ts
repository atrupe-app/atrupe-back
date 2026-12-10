import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import axios from 'axios';

const SITEVERIFY_URL =
  'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/**
 * A verificação contra robôs do cadastro (Cloudflare Turnstile). O front
 * mostra o desafio com a chave pública (`NEXT_PUBLIC_TURNSTILE_SITE_KEY`) e
 * envia o token; aqui ele é conferido com a chave secreta
 * (`TURNSTILE_SECRET_KEY`).
 *
 * Sem a chave secreta a verificação fica desligada: a proteção entra quando as
 * duas chaves estão configuradas, sem novo deploy do código.
 */
@Injectable()
export class TurnstileService {
  private readonly logger = new Logger(TurnstileService.name);

  enabled(): boolean {
    return !!process.env.TURNSTILE_SECRET_KEY?.trim();
  }

  /**
   * Recusa o token ausente ou que a Cloudflare não confirmou. Se a Cloudflare
   * não responder, deixa passar e registra: o cadastro não para por uma
   * queda dela, e as outras regras continuam valendo.
   */
  async assertHuman(token: string | null | undefined, ip?: string | null) {
    if (!this.enabled()) return;

    if (!token?.trim()) {
      throw new BadRequestException({
        code: 'TURNSTILE_REQUIRED',
        message:
          'Confirme que você não é um robô antes de continuar. Se a verificação não aparecer, recarregue a página.',
      });
    }

    let success: boolean;
    let errors: string[] = [];
    try {
      const body = new URLSearchParams({
        secret: process.env.TURNSTILE_SECRET_KEY!.trim(),
        response: token.trim(),
        ...(ip ? { remoteip: ip } : {}),
      });
      const res = await axios.post(SITEVERIFY_URL, body.toString(), {
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: 8000,
      });
      success = res.data?.success === true;
      errors = res.data?.['error-codes'] ?? [];
    } catch (error) {
      this.logger.warn(
        `Turnstile sem resposta; o cadastro segue sem a verificação: ${error?.message}`,
      );
      return;
    }

    if (!success) {
      this.logger.warn(`Turnstile recusou o token: ${errors.join(', ')}`);
      throw new BadRequestException({
        code: 'TURNSTILE_FAILED',
        message:
          'Não conseguimos confirmar que é uma pessoa fazendo o cadastro. Recarregue a página e tente de novo.',
      });
    }
  }
}
