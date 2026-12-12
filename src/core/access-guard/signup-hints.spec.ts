import { signupHintsOf } from './signup-hints';

const signups = [
  // A empresa bloqueada agora
  {
    companyId: 'nova',
    email: 'ana@grafica.com.br',
    emailDomain: 'grafica.com.br',
    phoneDigits: '11999990000',
    ipAddress: '10.0.0.1',
  },
  {
    companyId: 'nova2',
    email: 'joao@gmail.com',
    emailDomain: 'gmail.com',
    phoneDigits: null,
    ipAddress: null,
  },
  // Outras empresas
  {
    companyId: 'antiga',
    email: 'bia@grafica.com.br',
    emailDomain: 'grafica.com.br',
    phoneDigits: '11999990000',
    ipAddress: '10.0.0.9',
  },
  {
    companyId: 'livre',
    email: 'x@outra.com.br',
    emailDomain: 'outra.com.br',
    phoneDigits: null,
    ipAddress: '10.0.0.1',
  },
  {
    companyId: 'pessoal',
    email: 'maria@gmail.com',
    emailDomain: 'gmail.com',
    phoneDigits: null,
    ipAddress: null,
  },
];

const prismaOf = () =>
  ({
    trialSignup: {
      findMany: jest.fn(async ({ where }) => {
        if (where.companyId) {
          return signups.filter((s) =>
            where.companyId.in.includes(s.companyId),
          );
        }
        return signups.filter((s) =>
          where.OR.some((cond: any) =>
            Object.entries(cond).some(([key, value]: [string, any]) =>
              value.in.includes((s as any)[key]),
            ),
          ),
        );
      }),
    },
    accessBlock: {
      findMany: jest.fn(async () => [
        { companyId: 'antiga', createdAt: new Date('2026-11-01') },
        { companyId: 'pessoal', createdAt: new Date('2026-11-02') },
      ]),
    },
    accountReview: { findMany: jest.fn(async () => []) },
    company: {
      findMany: jest.fn(async () => [{ id: 'antiga', name: 'Gráfica Antiga' }]),
    },
  }) as any;

describe('indícios do cadastro', () => {
  it('aponta o celular e o domínio da empresa já bloqueada', async () => {
    const hints = await signupHintsOf(prismaOf(), ['nova', 'nova2']);
    const kinds = (hints.get('nova') ?? []).map(
      (h) => `${h.kind}:${h.companyId}`,
    );
    expect(kinds.sort()).toEqual(['EMAIL_DOMAIN:antiga', 'PHONE:antiga']);
    expect(hints.get('nova')![0]).toMatchObject({
      companyName: 'Gráfica Antiga',
      blockedAt: new Date('2026-11-01'),
    });
  });

  it('a mesma conexão de uma empresa nunca bloqueada não conta', async () => {
    const hints = await signupHintsOf(prismaOf(), ['nova']);
    expect((hints.get('nova') ?? []).some((h) => h.kind === 'IP')).toBe(false);
  });

  it('e-mail pessoal (gmail) não liga empresas', async () => {
    const hints = await signupHintsOf(prismaOf(), ['nova2']);
    expect(hints.get('nova2')).toBeUndefined();
  });

  it('sem empresas, nem consulta', async () => {
    const prisma = prismaOf();
    expect((await signupHintsOf(prisma, [])).size).toBe(0);
    expect(prisma.trialSignup.findMany).not.toHaveBeenCalled();
  });
});
