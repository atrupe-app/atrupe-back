import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHmac, timingSafeEqual } from 'crypto';
import { AccessGuardService } from './access-guard.service';
import { looksAutomated } from '../signup-protection/automation';
import { blockedError } from './blocked-error';
import {
  isBrowserDirect,
  isScreenTrap,
  isTrap,
  pathOf,
  signalsOf,
  Signal,
} from './access-signals';

export const CLIENT_HEADER = 'x-atrupe-client';

/** A tela que o navegador avisa ter aberto, com o `navigator.webdriver`. */
const PAGE_VIEW_PATH = '/signup-protection/page-view';

/**
 * Usuários fora dos sinais: as contas dos testes automáticos (Playwright),
 * que abrem as telas por programa de propósito. Ids separados por vírgula.
 */
const exemptUsers = () =>
  new Set(
    (process.env.ACCESS_GUARD_EXEMPT_USERS ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean),
  );

/**
 * O navegador de quem está na tela. As chamadas que passam pelo servidor do
 * site trazem o dele em `x-user-agent` (o `user-agent` é o do servidor); as
 * que o navegador faz direto trazem o próprio.
 */
const browserAgentOf = (request: any, path: string): string | null => {
  const forwarded = request.headers?.['x-user-agent'];
  if (typeof forwarded === 'string' && forwarded) return forwarded;
  if (isBrowserDirect(path)) {
    const own = request.headers?.['user-agent'];
    return typeof own === 'string' ? own : null;
  }
  return null;
};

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
 * Fora dos freios: o Super Admin, as integrações com chave própria (que não
 * mandam token de usuário) e as contas dos testes automáticos
 * (`ACCESS_GUARD_EXEMPT_USERS`), que ainda respeitam um bloqueio gravado.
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

    const current = await this.access.blockOf(who);
    if (current) throw blockedError(current.definitive);

    const path = pathOf(request.originalUrl || request.url);
    if (exemptUsers().has(userId)) return true;
    const signals: { signal: Signal; detail: string }[] = [];

    // Navegador controlado por programa (12/12/2026): o robô se declara na
    // primeira tela, antes de ler qualquer coisa
    const agent = browserAgentOf(request, path);
    if (looksAutomated(agent)) {
      signals.push({
        signal: 'AUTOMATED_BROWSER',
        detail: `navegador ${String(agent).slice(0, 160)}`,
      });
    } else if (path === PAGE_VIEW_PATH && request.body?.automation === true) {
      signals.push({
        signal: 'AUTOMATED_BROWSER',
        detail: `o navegador se declarou automatizado (navigator.webdriver) em ${String(request.body?.path ?? '').slice(0, 120)}`,
      });
    }

    if (isTrap(path)) {
      signals.push({ signal: 'TRAP', detail: `chamou ${path}` });
    }

    // A tela-armadilha (14/12/2026): o site avisa que ela foi aberta
    if (path === PAGE_VIEW_PATH && isScreenTrap(request.body?.path)) {
      signals.push({
        signal: 'SCREEN_TRAP',
        detail: `abriu a tela ${String(request.body.path).slice(0, 120)}`,
      });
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
      const blocked = await this.access.report(who, signal, detail, path);
      if (blocked) {
        throw blockedError(blocked.definitive);
      }
    }
    return true;
  }
}
