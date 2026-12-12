import { PrismaService } from 'src/config/prisma/prisma.service';
import { classifyEmail } from '../signup-protection/email-domains';

/**
 * Indícios do cadastro (12/12/2026): o celular, o domínio do e-mail ou a
 * conexão do cadastro de uma empresa bloqueada que já apareceram no cadastro
 * de outra empresa bloqueada. São só informação para o Super Admin decidir uma
 * liberação: **nunca bloqueiam**, porque não são certeiros — sócios dividem
 * celular e escritórios dividem a conexão.
 *
 * O domínio só conta quando é da empresa: e-mail pessoal (gmail, hotmail...)
 * é de muita gente.
 */
export type SignupHintKind = 'PHONE' | 'EMAIL_DOMAIN' | 'IP';

export interface SignupHint {
  kind: SignupHintKind;
  /** O que se repete, como está no cadastro. */
  value: string;
  companyId: string;
  companyName: string | null;
  /** Quando aquela empresa foi bloqueada (o bloqueio mais recente). */
  blockedAt: Date | null;
}

export const HINT_LABEL: Record<SignupHintKind, string> = {
  PHONE: 'Mesmo celular',
  EMAIL_DOMAIN: 'Mesmo domínio de e-mail',
  IP: 'Mesma conexão no cadastro',
};

export async function signupHintsOf(
  prisma: PrismaService,
  companyIds: string[],
): Promise<Map<string, SignupHint[]>> {
  const result = new Map<string, SignupHint[]>();
  if (!companyIds.length) return result;

  const own = await prisma.trialSignup.findMany({
    where: { companyId: { in: companyIds } },
    select: {
      companyId: true,
      email: true,
      emailDomain: true,
      phoneDigits: true,
      ipAddress: true,
    },
  });
  if (!own.length) return result;

  const phones = new Set<string>();
  const domains = new Set<string>();
  const ips = new Set<string>();
  for (const signup of own) {
    if (signup.phoneDigits) phones.add(signup.phoneDigits);
    if (signup.ipAddress) ips.add(signup.ipAddress);
    if (signup.emailDomain && classifyEmail(signup.email) === 'CORPORATE') {
      domains.add(signup.emailDomain);
    }
  }
  const or = [
    ...(phones.size ? [{ phoneDigits: { in: [...phones] } }] : []),
    ...(domains.size ? [{ emailDomain: { in: [...domains] } }] : []),
    ...(ips.size ? [{ ipAddress: { in: [...ips] } }] : []),
  ];
  if (!or.length) return result;

  const others = await prisma.trialSignup.findMany({
    where: { OR: or },
    select: {
      companyId: true,
      emailDomain: true,
      phoneDigits: true,
      ipAddress: true,
    },
    take: 500,
  });

  // Só as empresas que já foram bloqueadas: pelo sinal ou à mão
  const otherIds = [...new Set(others.map((o) => o.companyId))];
  const [blocks, reviews, companies] = await Promise.all([
    prisma.accessBlock.findMany({
      where: { companyId: { in: otherIds } },
      orderBy: { createdAt: 'desc' },
      select: { companyId: true, createdAt: true },
    }),
    prisma.accountReview.findMany({
      where: { companyId: { in: otherIds }, blockedAt: { not: null } },
      select: { companyId: true, blockedAt: true },
    }),
    prisma.company.findMany({
      where: { id: { in: otherIds } },
      select: { id: true, name: true },
    }),
  ]);
  const blockedAtOf = new Map<string, Date>();
  for (const block of blocks) {
    if (block.companyId && !blockedAtOf.has(block.companyId)) {
      blockedAtOf.set(block.companyId, block.createdAt);
    }
  }
  for (const review of reviews) {
    const known = blockedAtOf.get(review.companyId);
    if (!known || (review.blockedAt && review.blockedAt > known)) {
      blockedAtOf.set(review.companyId, review.blockedAt!);
    }
  }
  const nameOf = new Map(companies.map((c) => [c.id, c.name]));

  for (const signup of own) {
    const hints: SignupHint[] = result.get(signup.companyId) ?? [];
    const seen = new Set(hints.map((h) => `${h.kind}|${h.companyId}`));
    for (const other of others) {
      if (other.companyId === signup.companyId) continue;
      if (!blockedAtOf.has(other.companyId)) continue;
      const matches: [SignupHintKind, string | null][] = [
        [
          'PHONE',
          signup.phoneDigits && other.phoneDigits === signup.phoneDigits
            ? signup.phoneDigits
            : null,
        ],
        [
          'EMAIL_DOMAIN',
          domains.has(signup.emailDomain) &&
          other.emailDomain === signup.emailDomain
            ? signup.emailDomain
            : null,
        ],
        [
          'IP',
          signup.ipAddress && other.ipAddress === signup.ipAddress
            ? signup.ipAddress
            : null,
        ],
      ];
      for (const [kind, value] of matches) {
        const key = `${kind}|${other.companyId}`;
        if (!value || seen.has(key)) continue;
        seen.add(key);
        hints.push({
          kind,
          value,
          companyId: other.companyId,
          companyName: nameOf.get(other.companyId) ?? null,
          blockedAt: blockedAtOf.get(other.companyId) ?? null,
        });
      }
    }
    if (hints.length) result.set(signup.companyId, hints);
  }
  return result;
}
