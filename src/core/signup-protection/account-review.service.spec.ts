import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { AccountReviewService } from './account-review.service';
import { SignupProtectionService } from './signup-protection.service';
import {
  DEFAULT_SIGNUP_PROTECTION,
  SignupProtectionSettings,
} from './signup-protection.settings';
import { TRIAL_TERMS_VERSION } from './trial-terms';

const RECENT = new Date(Date.now() - 2 * 86_400_000);
const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function makePrisma() {
  return {
    systemSetting: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn(),
    },
    accountReview: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
    },
    trialSignup: {
      create: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
    },
    trialPageView: {
      create: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
    },
    userActivityEvent: { count: jest.fn().mockResolvedValue(0) },
    company: {
      findUnique: jest.fn().mockResolvedValue({ id: 'c-1', createdAt: RECENT }),
    },
    subscription: {
      // Primeira chamada: assinatura paga (nenhuma); segunda: a do teste.
      findFirst: jest
        .fn()
        .mockImplementation(({ where }) =>
          Promise.resolve(
            where.plan?.planType === 'TRIAL' ? { id: 'sub-trial' } : null,
          ),
        ),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
}

function setup(overrides: Partial<SignupProtectionSettings> = {}) {
  const prisma = makePrisma();
  const settings = { ...DEFAULT_SIGNUP_PROTECTION, ...overrides };
  prisma.systemSetting.findUnique.mockResolvedValue({ value: settings });
  const protection = new SignupProtectionService(prisma as any);
  // Fora do beta, salvo no teste que a põe nele
  const betaChannel = {
    status: jest.fn().mockResolvedValue({ enabled: false }),
    setCompany: jest.fn().mockResolvedValue({ enabled: false }),
  };
  const service = new AccountReviewService(
    prisma as any,
    protection,
    betaChannel as any,
  );
  return { prisma, service, protection, betaChannel };
}

const signup = {
  userId: 'u-1',
  companyId: 'c-1',
  email: 'joao@graficabonita.com.br',
  phone: '(11) 98765-4321',
  ip: '200.1.2.3',
  userAgent: CHROME,
  automation: false,
  termsVersion: TRIAL_TERMS_VERSION,
  termsSha256: 'hash',
};

describe('AccountReviewService', () => {
  describe('cadastro', () => {
    it('registra o aceite e libera o cadastro sem sinal', async () => {
      const { prisma, service } = setup();

      const result = await service.recordSignup(signup);

      expect(result).toEqual({ underReview: false, reasons: [] });
      expect(prisma.trialSignup.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          email: 'joao@graficabonita.com.br',
          emailDomain: 'graficabonita.com.br',
          phoneDigits: '11987654321',
          ipAddress: '200.1.2.3',
          termsVersion: TRIAL_TERMS_VERSION,
          termsSha256: 'hash',
        }),
      });
      expect(prisma.accountReview.upsert).not.toHaveBeenCalled();
    });

    it('bloqueia o celular que já está em outra conta, já na requisição seguinte', async () => {
      const { prisma, service } = setup();
      prisma.$queryRaw.mockResolvedValue([{ email: 'antigo@outra.com.br' }]);
      // A lista de bloqueadas já estava em memória antes do cadastro.
      await expect(
        service.assertNotUnderReview('c-1'),
      ).resolves.toBeUndefined();

      const result = await service.recordSignup(signup);

      expect(result.underReview).toBe(true);
      expect(result.reasons.map((r) => r.code)).toEqual(['DUPLICATE_PHONE']);
      expect(prisma.accountReview.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { companyId: 'c-1' },
          create: expect.objectContaining({ status: 'BLOCKED' }),
        }),
      );
      await expect(service.assertNotUnderReview('c-1')).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('bloqueia o IP que abriu outro teste, sem contar as contas da Atrupe', async () => {
      const { prisma, service } = setup();
      prisma.trialSignup.findMany.mockResolvedValueOnce([
        { email: 'qa@teste.atrupe.com.br', emailDomain: 'teste.atrupe.com.br' },
      ]);
      expect((await service.recordSignup(signup)).underReview).toBe(false);

      prisma.trialSignup.findMany.mockResolvedValueOnce([
        { email: 'outro@xyz.com.br', emailDomain: 'xyz.com.br' },
      ]);
      const result = await service.recordSignup({
        ...signup,
        companyId: 'c-2',
      });
      expect(result.reasons.map((r) => r.code)).toEqual(['SHARED_IP']);
    });

    it('sem o IP repassado, não compara IP', async () => {
      const { prisma, service } = setup();
      await service.recordSignup({ ...signup, ip: null });
      expect(prisma.trialSignup.findMany).not.toHaveBeenCalled();
    });

    it('bloqueia o domínio da lista e o navegador automatizado', async () => {
      const { service } = setup({
        blockedEmailDomains: ['concorrente.com.br'],
      });

      const result = await service.recordSignup({
        ...signup,
        email: 'dev@concorrente.com.br',
        userAgent: 'Mozilla/5.0 HeadlessChrome/120',
      });

      expect(result.reasons.map((r) => r.code).sort()).toEqual([
        'AUTOMATION',
        'BLOCKED_DOMAIN',
      ]);
    });

    it('não analisa os domínios isentos nem com o bloqueio desligado', async () => {
      const isento = setup();
      isento.prisma.$queryRaw.mockResolvedValue([{ email: 'x@y.com.br' }]);
      expect(
        (
          await isento.service.recordSignup({
            ...signup,
            email: 'qa@teste.atrupe.com.br',
          })
        ).underReview,
      ).toBe(false);

      const desligado = setup({ blockOnSuspicion: false });
      desligado.prisma.$queryRaw.mockResolvedValue([{ email: 'x@y.com.br' }]);
      expect((await desligado.service.recordSignup(signup)).underReview).toBe(
        false,
      );
    });

    it('a regra desligada não bloqueia', async () => {
      const { prisma, service } = setup({
        rules: { ...DEFAULT_SIGNUP_PROTECTION.rules, duplicatePhone: false },
      });
      prisma.$queryRaw.mockResolvedValue([{ email: 'antigo@outra.com.br' }]);
      expect((await service.recordSignup(signup)).underReview).toBe(false);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });

    it('não bloqueia de novo a conta que o suporte liberou', async () => {
      const { prisma, service } = setup();
      prisma.$queryRaw.mockResolvedValue([{ email: 'antigo@outra.com.br' }]);
      prisma.accountReview.findUnique.mockResolvedValue({
        status: 'RELEASED',
        reasons: [],
      });

      expect((await service.recordSignup(signup)).underReview).toBe(false);
      expect(prisma.accountReview.upsert).not.toHaveBeenCalled();
    });
  });

  describe('navegação', () => {
    const user = {
      userId: 'u-1',
      email: 'joao@graficabonita.com.br',
      companyId: 'c-1',
      isSystemAdmin: false,
    };

    it('registra a tela da conta em teste', async () => {
      const { prisma, service } = setup();
      await expect(
        service.recordPageView(user, '/orcamentos/123', { userAgent: CHROME }),
      ).resolves.toEqual({ tracked: true });
      expect(prisma.trialPageView.create).toHaveBeenCalledWith({
        data: { companyId: 'c-1', userId: 'u-1', path: '/orcamentos/:id' },
      });
    });

    it('não registra quem já contratou', async () => {
      const { prisma, service } = setup();
      prisma.subscription.findFirst.mockResolvedValue({ id: 'sub-paga' });
      await expect(
        service.recordPageView(user, '/orcamentos', {}),
      ).resolves.toEqual({ tracked: false });
      expect(prisma.trialPageView.create).not.toHaveBeenCalled();
    });

    it('não analisa a conta antiga, mesmo sem assinatura paga', async () => {
      const { prisma, service } = setup();
      prisma.company.findUnique.mockResolvedValue({
        id: 'c-1',
        createdAt: new Date('2025-01-01'),
      });
      await expect(
        service.recordPageView(user, '/orcamentos', {}),
      ).resolves.toEqual({ tracked: false });
    });

    it('bloqueia o passeio: muitas telas e quase nada salvo', async () => {
      const { prisma, service } = setup();
      prisma.trialPageView.findMany.mockResolvedValue(
        Array.from({ length: 25 }, (_, i) => ({ path: `/tela-${i}` })),
      );
      prisma.userActivityEvent.count.mockResolvedValue(1);

      await expect(
        service.recordPageView(user, '/tela-24', { userAgent: CHROME }),
      ).rejects.toThrow(ForbiddenException);
      const reasons =
        prisma.accountReview.upsert.mock.calls[0][0].create.reasons;
      expect(reasons[0].code).toBe('TOUR');
    });

    it('quem salva o que faz não é passeio', async () => {
      const { prisma, service } = setup();
      prisma.trialPageView.findMany.mockResolvedValue(
        Array.from({ length: 30 }, (_, i) => ({ path: `/tela-${i}` })),
      );
      prisma.userActivityEvent.count.mockResolvedValue(8);

      await expect(
        service.recordPageView(user, '/tela-1', { userAgent: CHROME }),
      ).resolves.toEqual({ tracked: true });
    });

    it('bloqueia o navegador que se declara automatizado', async () => {
      const { service } = setup();
      await expect(
        service.recordPageView(user, '/orcamentos', {
          userAgent: CHROME,
          automation: true,
        }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('login', () => {
    it('recusa a empresa bloqueada', async () => {
      const { prisma, service } = setup();
      prisma.accountReview.findMany.mockResolvedValue([{ companyId: 'c-1' }]);
      await expect(
        service.checkLogin(
          { email: 'a@b.com.br', companyId: 'c-1', isSystemAdmin: false },
          {},
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('bloqueia a conta de teste que entra por navegador automatizado', async () => {
      const { prisma, service } = setup();
      await expect(
        service.checkLogin(
          { email: 'a@b.com.br', companyId: 'c-1', isSystemAdmin: false },
          { userAgent: 'Mozilla/5.0 HeadlessChrome/120' },
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.accountReview.upsert).toHaveBeenCalled();
    });

    it('o administrador do sistema nunca é analisado', async () => {
      const { prisma, service } = setup();
      await service.checkLogin(
        { email: 'adm@atrupe.com.br', companyId: null, isSystemAdmin: true },
        { automation: true },
      );
      expect(prisma.accountReview.findMany).not.toHaveBeenCalled();
    });
  });

  describe('Super Admin', () => {
    it('liberar tira o bloqueio na hora', async () => {
      const { prisma, service } = setup();
      prisma.accountReview.findMany.mockResolvedValue([{ companyId: 'c-1' }]);
      await expect(service.assertNotUnderReview('c-1')).rejects.toThrow(
        ForbiddenException,
      );

      prisma.accountReview.findUnique.mockResolvedValue({
        status: 'BLOCKED',
        note: null,
      });
      await service.release(
        'c-1',
        { userId: 'adm', name: 'Léo' },
        'Gráfica real',
      );

      expect(prisma.accountReview.update).toHaveBeenCalledWith({
        where: { companyId: 'c-1' },
        data: expect.objectContaining({
          status: 'RELEASED',
          decidedByName: 'Léo',
          note: 'Gráfica real',
        }),
      });
      await expect(
        service.assertNotUnderReview('c-1'),
      ).resolves.toBeUndefined();
    });
  });

  // A API do beta roda o código do dev, sem esta análise: a empresa bloqueada
  // sai do beta, e a API de sempre aplica o bloqueio (09/12/2026)
  describe('beta', () => {
    it('a conta bloqueada pela análise sai do beta', async () => {
      const { betaChannel, service } = setup();
      betaChannel.status.mockResolvedValue({ enabled: true });

      await expect(
        service.checkLogin(
          { email: 'a@b.com.br', companyId: 'c-1', isSystemAdmin: false },
          { userAgent: 'Mozilla/5.0 HeadlessChrome/120' },
        ),
      ).rejects.toThrow(ForbiddenException);

      expect(betaChannel.setCompany).toHaveBeenCalledWith('c-1', false, null);
    });

    it('o bloqueio pelo Super Admin tira a empresa do beta em nome de quem bloqueou', async () => {
      const { betaChannel, service } = setup();
      betaChannel.status.mockResolvedValue({ enabled: true });

      await service.blockManually('c-1', { userId: 'adm', name: 'Léo' });

      expect(betaChannel.setCompany).toHaveBeenCalledWith('c-1', false, 'adm');
    });

    it('fora do beta, o bloqueio não mexe na lista', async () => {
      const { betaChannel, service } = setup();

      await service.blockManually('c-1', { userId: 'adm', name: 'Léo' });

      expect(betaChannel.status).toHaveBeenCalledWith('c-1');
      expect(betaChannel.setCompany).not.toHaveBeenCalled();
    });

    it('a falha ao tirar do beta não desfaz o bloqueio', async () => {
      const { betaChannel, prisma, service } = setup();
      betaChannel.status.mockResolvedValue({ enabled: true });
      betaChannel.setCompany.mockRejectedValue(new Error('banco fora'));

      await expect(
        service.blockManually('c-1', { userId: 'adm', name: 'Léo' }),
      ).resolves.toBeDefined();

      expect(prisma.accountReview.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { companyId: 'c-1' },
          create: expect.objectContaining({ status: 'BLOCKED' }),
        }),
      );
    });
  });
});

describe('SignupProtectionService', () => {
  it('o e-mail pessoal abre o teste; o temporário, não (12/12/2026)', async () => {
    const { protection } = setup();

    await expect(
      protection.assertEmailAllowed('dono@gmail.com'),
    ).resolves.toBeUndefined();
    await expect(
      protection.assertEmailAllowed('joao@graficabonita.com.br'),
    ).resolves.toBeUndefined();
    await expect(
      protection.assertEmailAllowed('x@mailinator.com'),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'EMAIL_DISPOSABLE' }),
    });
    await expect(
      protection.assertEmailAllowed('sem-arroba'),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'EMAIL_INVALID' }),
    });
  });

  it('o temporário liberado pelo suporte passa', async () => {
    const { protection } = setup({ allowedEmails: ['x@mailinator.com'] });
    await expect(
      protection.assertEmailAllowed('X@Mailinator.com'),
    ).resolves.toBeUndefined();
  });

  it('com a regra desligada o temporário também passa', async () => {
    const { protection } = setup({ corporateEmailRequired: false });
    await expect(
      protection.assertEmailAllowed('x@mailinator.com'),
    ).resolves.toBeUndefined();
  });

  it('exige o aceite da versão vigente dos Termos', () => {
    const { protection } = setup();
    expect(() => protection.assertTermsAccepted(undefined, 1)).toThrow(
      BadRequestException,
    );
    expect(() =>
      protection.assertTermsAccepted(true, TRIAL_TERMS_VERSION + 1),
    ).toThrow(/mudaram/);
    expect(
      protection.assertTermsAccepted(true, TRIAL_TERMS_VERSION).version,
    ).toBe(TRIAL_TERMS_VERSION);
  });
});
