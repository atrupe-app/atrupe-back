import { SignupProtectionService } from './signup-protection.service';

const make = (listed: string[], signup: unknown, employee: unknown) => {
  const prisma = {
    accessBlacklist: {
      findMany: jest
        .fn()
        .mockResolvedValue(listed.map((companyId) => ({ companyId }))),
    },
    trialSignup: { findFirst: jest.fn().mockResolvedValue(signup) },
    employee: { findFirst: jest.fn().mockResolvedValue(employee) },
  };
  return { service: new SignupProtectionService(prisma as any), prisma };
};

describe('lista negra no cadastro do teste', () => {
  it('sem ninguém na lista, nem consulta os cadastros', async () => {
    const { service, prisma } = make([], null, null);
    await expect(
      service.assertNotBlacklisted('ana@grafica.com.br', '(47) 99999-0000'),
    ).resolves.toBeUndefined();
    expect(prisma.trialSignup.findFirst).not.toHaveBeenCalled();
  });

  it('recusa o e-mail ou o celular do cadastro de uma empresa da lista', async () => {
    const { service, prisma } = make(['c1'], { id: 's1' }, null);
    await expect(
      service.assertNotBlacklisted(
        ' Ana@Grafica.com.br ',
        '+55 (47) 99999-0000',
      ),
    ).rejects.toMatchObject({ response: { code: 'SIGNUP_REFUSED' } });
    expect(prisma.trialSignup.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          companyId: { in: ['c1'] },
          OR: [{ email: 'ana@grafica.com.br' }, { phoneDigits: '47999990000' }],
        },
      }),
    );
  });

  it('recusa o e-mail de um usuário de uma empresa da lista', async () => {
    const { service } = make(['c1'], null, { id: 'e1' });
    await expect(
      service.assertNotBlacklisted('socio@grafica.com.br'),
    ).rejects.toMatchObject({ response: { code: 'SIGNUP_REFUSED' } });
  });

  it('quem não bate com ninguém da lista passa', async () => {
    const { service } = make(['c1'], null, null);
    await expect(
      service.assertNotBlacklisted('outra@empresa.com.br', '11988887777'),
    ).resolves.toBeUndefined();
  });
});
