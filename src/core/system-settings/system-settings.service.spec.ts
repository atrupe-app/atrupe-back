import { SystemSettingsService } from './system-settings.service';

describe('SystemSettingsService', () => {
  function makeService() {
    const prisma = {
      systemSetting: {
        findUnique: jest.fn(),
        upsert: jest.fn(),
      },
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

    await expect(service.updateAiAccessConfig(false)).resolves.toEqual({
      enabled: false,
      scope: 'all',
    });
    expect(prisma.systemSetting.upsert).toHaveBeenCalledWith({
      where: { key: 'ai_access_enabled' },
      update: { value: { enabled: false } },
      create: {
        key: 'ai_access_enabled',
        value: { enabled: false },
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

      await expect(service.updateAiAccessConfig(true)).resolves.toEqual({
        enabled: true,
        scope: 'beta',
      });
      expect(prisma.systemSetting.upsert).toHaveBeenCalledTimes(1);
      expect(prisma.systemSetting.upsert).toHaveBeenCalledWith({
        where: { key: 'ai_access_enabled_beta' },
        update: { value: { enabled: true } },
        create: { key: 'ai_access_enabled_beta', value: { enabled: true } },
      });
    });
  });
});
