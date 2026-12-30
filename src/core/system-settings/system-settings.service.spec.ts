import { SystemSettingsService } from './system-settings.service';

describe('SystemSettingsService', () => {
  function makeService() {
    const prisma = {
      systemSetting: {
        findUnique: jest.fn(),
        upsert: jest.fn(),
      },
      company: { findMany: jest.fn().mockResolvedValue([]) },
    };

    return {
      service: new SystemSettingsService(prisma as any),
      prisma,
    };
  }

  it('mantem acesso ao Assistente IA ativo quando configuracao ainda nao existe', async () => {
    const { service, prisma } = makeService();
    prisma.systemSetting.findUnique.mockResolvedValue(null);

    await expect(service.getAiAccessConfig()).resolves.toEqual({
      enabled: true,
      mode: 'all',
      companyIds: [],
      scope: 'all',
    });
  });

  it('retorna acesso inativo quando administrador desligou o agente', async () => {
    const { service, prisma } = makeService();
    prisma.systemSetting.findUnique.mockResolvedValue({
      key: 'ai_access_enabled',
      value: { enabled: false },
    });

    await expect(service.isAiAccessEnabled()).resolves.toBe(false);
  });

  it('persiste alteracao global de acesso ao agente', async () => {
    const { service, prisma } = makeService();
    prisma.systemSetting.upsert.mockResolvedValue({
      key: 'ai_access_enabled',
      value: { enabled: false },
    });

    await expect(
      service.updateAiAccessConfig({ enabled: false }),
    ).resolves.toEqual({
      enabled: false,
      mode: 'off',
      companyIds: [],
      scope: 'all',
    });
    expect(prisma.systemSetting.upsert).toHaveBeenCalledWith({
      where: { key: 'ai_access_enabled' },
      update: { value: { enabled: false, mode: 'off', companyIds: [] } },
      create: {
        key: 'ai_access_enabled',
        value: { enabled: false, mode: 'off', companyIds: [] },
      },
    });
  });

  describe('na API do beta', () => {
    const antes = process.env.BETA_CHANNEL;
    beforeEach(() => {
      process.env.BETA_CHANNEL = 'true';
    });
    afterEach(() => {
      if (antes === undefined) delete process.env.BETA_CHANNEL;
      else process.env.BETA_CHANNEL = antes;
    });

    const guardado = (valores: Record<string, boolean>) =>
      jest.fn(({ where }: { where: { key: string } }) =>
        Promise.resolve(
          where.key in valores
            ? { key: where.key, value: { enabled: valores[where.key] } }
            : null,
        ),
      );

    it('segue o geral até alguém mexer no do beta', async () => {
      const { service, prisma } = makeService();
      prisma.systemSetting.findUnique = guardado({ ai_access_enabled: false });

      await expect(service.getAiAccessConfig()).resolves.toEqual({
        enabled: false,
        mode: 'off',
        companyIds: [],
        scope: 'beta',
      });
    });

    it('ligado no beta com o geral desligado: só o beta usa', async () => {
      const { service, prisma } = makeService();
      prisma.systemSetting.findUnique = guardado({
        ai_access_enabled: false,
        ai_access_enabled_beta: true,
      });

      await expect(service.isAiAccessEnabled()).resolves.toBe(true);
      delete process.env.BETA_CHANNEL;
      await expect(service.isAiAccessEnabled()).resolves.toBe(false);
    });

    it('grava só a chave do beta', async () => {
      const { service, prisma } = makeService();
      prisma.systemSetting.upsert.mockResolvedValue({});

      await expect(
        service.updateAiAccessConfig({ mode: 'all' }),
      ).resolves.toEqual({
        enabled: true,
        mode: 'all',
        companyIds: [],
        scope: 'beta',
      });
      expect(prisma.systemSetting.upsert).toHaveBeenCalledTimes(1);
      expect(prisma.systemSetting.upsert).toHaveBeenCalledWith({
        where: { key: 'ai_access_enabled_beta' },
        update: { value: { enabled: true, mode: 'all', companyIds: [] } },
        create: {
          key: 'ai_access_enabled_beta',
          value: { enabled: true, mode: 'all', companyIds: [] },
        },
      });
    });

    it('a busca de contas só traz as que estão no beta', async () => {
      const { service, prisma } = makeService();
      prisma.systemSetting.findUnique.mockResolvedValue({
        key: 'beta',
        value: { companies: { 'no-beta': { since: '', by: null } } },
      });

      await service.listAiAccessCompanies({ search: 'gráfica' });

      expect(prisma.company.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: { in: ['no-beta'] } }),
        }),
      );
    });
  });

  describe('só para as contas escolhidas', () => {
    const escolhida = { enabled: false, mode: 'selected', companyIds: ['a'] };

    it('liga para a escolhida e para mais ninguém', async () => {
      const { service, prisma } = makeService();
      prisma.systemSetting.findUnique.mockResolvedValue({ value: escolhida });

      await expect(service.isAiAccessEnabled('a')).resolves.toBe(true);
      await expect(service.isAiAccessEnabled('b')).resolves.toBe(false);
      await expect(service.isAiAccessEnabled()).resolves.toBe(false);
    });

    it('grava enabled falso: a API antiga não liga para todas', async () => {
      const { service, prisma } = makeService();
      prisma.company.findMany.mockResolvedValue([{ id: 'a' }]);

      await expect(
        service.updateAiAccessConfig({
          mode: 'selected',
          companyIds: ['a', 'a', 'nao-existe'],
        }),
      ).resolves.toEqual({ ...escolhida, scope: 'all' });
      expect(prisma.systemSetting.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ update: { value: escolhida } }),
      );
    });

    it('sem conta nenhuma, recusa', async () => {
      const { service, prisma } = makeService();

      await expect(
        service.updateAiAccessConfig({ mode: 'selected', companyIds: [] }),
      ).rejects.toThrow('Escolha ao menos uma conta');
      expect(prisma.systemSetting.upsert).not.toHaveBeenCalled();
    });

    it('desligar guarda a escolha para a volta', async () => {
      const { service, prisma } = makeService();
      prisma.systemSetting.findUnique.mockResolvedValue({ value: escolhida });

      await expect(
        service.updateAiAccessConfig({ mode: 'off' }),
      ).resolves.toMatchObject({ mode: 'off', companyIds: ['a'] });
    });
  });
});
