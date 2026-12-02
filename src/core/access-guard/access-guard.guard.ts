import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHmac, timingSafeEqual } from 'crypto';
import { AccessGuardService } from './access-guard.service';
import { blockedError } from './blocked-error';
import {
  isBrowserDirect,
  isTrap,
  pathOf,
  signalsOf,
  Signal,
} from './access-signals';

export const CLIENT_HEADER = 'x-atrupe-client';

/**
 * A assinatura que o servidor do site manda em cada chamada: o HMAC do token
 * com um segredo que só o site e a API têm (CLIENT_SIGNATURE_SECRET). Quem
 * copia o token do navegador e chama a API por fora não tem o segredo.
 */
export const clientSignatureOf = (token: string, secret: string) =>
  createHmac('sha256', secret).update(token).digest('base64url');

const sameText = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

/**
 * Confere toda requisição com um login de usuário (seguranca.md, SEG-4):
 * recusa quem está bloqueado e procura os sinais de acesso automatizado.
 *
 * Roda antes do login de cada rota, então confere a assinatura do token por
 * conta própria: um token forjado com o id de outra pessoa não pode
 * bloqueá-la. Sem token, ou com token inválido, não faz nada: a rota recusa.
 *
 * Fora dos freios: o Super Admin e as integrações com chave própria (que não
 * mandam token de usuário).
 */
@Injectable()
export class AccessGuard implements CanActivate {
  private readonly jwt = new JwtService({ secret: process.env.JWT_SECRET });

  constructor(private readonly access: AccessGuardService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const request = context.switchToHttp().getRequest();
    const header = request?.headers?.authorization;
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
      return true;
    }
    const token = header.slice('Bearer '.length).trim();

    let claims: Record<string, any>;
    try {
      claims = this.jwt.verify(token);
    } catch {
      return true;
    }
    const userId = typeof claims?.sub === 'string' ? claims.sub : null;
    if (!userId || claims.isSystemAdmin) return true;
    const who = { userId, companyId: claims.companyId ?? null };

    if (await this.access.isBlocked(who)) throw blockedError();

    const path = pathOf(request.originalUrl || request.url);
    const signals: { signal: Signal; detail: string }[] = [];

    if (isTrap(path)) {
      signals.push({ signal: 'TRAP', detail: `chamou ${path}` });
    }

    const secret = process.env.CLIENT_SIGNATURE_SECRET;
    if (secret && !isBrowserDirect(path)) {
      const sent = request.headers?.[CLIENT_HEADER];
      if (
        typeof sent !== 'string' ||
        !sameText(sent, clientSignatureOf(token, secret))
      ) {
        signals.push({
          signal: 'NO_CLIENT_SIGNATURE',
          detail: `${request.method} ${path} sem a assinatura do sistema`,
        });
      }
    }

    const config = await this.access.getConfig();
    const { trail, found } = signalsOf(
      this.access.trailOf(userId),
      { method: request.method, path, query: request.query ?? {} },
      Date.now(),
      config,
    );
    this.access.keepTrail(userId, trail);
    signals.push(...found);

    for (const { signal, detail } of signals) {
      if (await this.access.report(who, signal, detail, path)) {
        throw blockedError();
      }
    }
    return true;
  }
}
