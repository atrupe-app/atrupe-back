import { ConflictException, NotFoundException } from '@nestjs/common';
import { BETA_SETTING_KEY, BetaChannelService } from './beta-channel.service';

function prismaWith(value: unknown) {
  const state = { value };
  const prisma = {
    systemSetting: {
      findUnique: jest.fn(async () =>
        state.value === undefined
          ? null
          : { key: BETA_SETTING_KEY, value: state.value },
      ),
      upsert: jest.fn(async ({ update }) => {
        state.value = update.value;
        return { key: BETA_SETTING_KEY, value: state.value };
      }),
    },
    company: {
      findUnique: jest.fn(async ({ where }) =>
        where.id === 'inexistente' ? null : { id: where.id },
      ),
      findMany: jest.fn(async ({ where }) =>
        where.id.in.map((id: string) => ({ id, name: `Empresa ${id}` })),
      ),
    },
  };
  return { prisma, state };
}

const beta = (ids: string[]) => ({
  companies: Object.fromEntries(
    ids.map((id) => [id, { since: '2026-12-02T10:00:00.000Z', by: 'adm' }]),
  ),
});

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    expect(error).toBeInstanceOf(ConflictException);
    return (error as ConflictException).getResponse()['code'];
  }
}

describe('BetaChannelService', () => {
  const original = {
    BETA_CHANNEL: process.env.BETA_CHANNEL,
    BETA_OPEN: process.env.BETA_OPEN,
  };
  afterEach(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  describe('na API de sempre', () => {
    beforeEach(() => delete process.env.BETA_CHANNEL);

    it('leva ao beta a empresa que está nele', async () => {
      const { prisma } = prismaWith(beta(['c-beta']));
      const service = new BetaChannelService(prisma as any);

      expect(await codeOf(service.assertChannel('c-beta'))).toBe(
        'WRONG_CHANNEL_BETA',
      );
    });

    it('deixa passar as outras empresas', async () => {
      const { prisma } = prismaWith(beta(['c-beta']));
      const service = new BetaChannelService(prisma as any);

      expect(await codeOf(service.assertChannel('c-outra'))).toBeNull();
    });

    it('sem a chave no banco, ninguém está no beta', async () => {
      const { prisma } = prismaWith(undefined);
      const service = new BetaChannelService(prisma as any);

      expect(await codeOf(service.assertChannel('c-1'))).toBeNull();
    });

    it('valor estranho na chave conta como lista vazia', async () => {
      const { prisma } = prismaWith({ companies: 'x' });
      const service = new BetaChannelService(prisma as any);

      expect(await codeOf(service.assertChannel('c-1'))).toBeNull();
    });
  });

  describe('na API do beta (BETA_CHANNEL=true)', () => {
    beforeEach(() => (process.env.BETA_CHANNEL = 'true'));

    it('leva ao endereço de sempre a empresa que não está no beta', async () => {
      const { prisma } = prismaWith(beta(['c-beta']));
      const service = new BetaChannelService(prisma as any);

      expect(await codeOf(service.assertChannel('c-outra'))).toBe(
        'WRONG_CHANNEL_STABLE',
      );
    });

    it('deixa passar a empresa do beta', async () => {
      const { prisma } = prismaWith(beta(['c-beta']));
      const service = new BetaChannelService(prisma as any);

      expect(await codeOf(service.assertChannel('c-beta'))).toBeNull();
    });
  });

  it('o administrador do sistema (sem empresa) entra nas duas', async () => {
    const { prisma } = prismaWith(beta(['c-beta']));
    const service = new BetaChannelService(prisma as any);

    process.env.BETA_CHANNEL = 'true';
    expect(await codeOf(service.assertChannel(null))).toBeNull();
    delete process.env.BETA_CHANNEL;
    expect(await codeOf(service.assertChannel(undefined))).toBeNull();
    expect(prisma.systemSetting.findUnique).not.toHaveBeenCalled();
  });

  it('guarda a lista por alguns segundos', async () => {
    const { prisma } = prismaWith(beta([]));
    const service = new BetaChannelService(prisma as any);

    await service.assertChannel('c-1');
    await service.assertChannel('c-2');

    expect(prisma.systemSetting.findUnique).toHaveBeenCalledTimes(1);
  });

  describe('setCompany', () => {
    beforeEach(() => {
      delete process.env.BETA_CHANNEL;
      process.env.BETA_OPEN = 'true';
    });

    it('antes da abertura do beta, não põe empresa nele', async () => {
      delete process.env.BETA_OPEN;
      const { prisma } = prismaWith(beta([]));
      const service = new BetaChannelService(prisma as any);

      expect(await codeOf(service.setCompany('c-1', true, 'adm'))).toBe(
        'BETA_NOT_OPEN',
      );
      expect(prisma.systemSetting.upsert).not.toHaveBeenCalled();
    });

    it('antes da abertura, tirar a empresa continua valendo', async () => {
      delete process.env.BETA_OPEN;
      const { prisma } = prismaWith(beta(['c-1']));
      const service = new BetaChannelService(prisma as any);

      expect((await service.setCompany('c-1', false, 'adm')).enabled).toBe(
        false,
      );
    });

    it('põe a empresa no beta e a recusa vale na hora', async () => {
      const { prisma, state } = prismaWith(beta([]));
      const service = new BetaChannelService(prisma as any);
      await service.assertChannel('c-1'); // lista em cache, vazia

      const status = await service.setCompany('c-1', true, 'adm-1');

      expect(status.enabled).toBe(true);
      expect((state.value as any).companies['c-1'].by).toBe('adm-1');
      expect(await codeOf(service.assertChannel('c-1'))).toBe(
        'WRONG_CHANNEL_BETA',
      );
    });

    it('ligar de novo não troca a data de entrada', async () => {
      const { prisma, state } = prismaWith(beta(['c-1']));
      const service = new BetaChannelService(prisma as any);

      await service.setCompany('c-1', true, 'outro');

      expect((state.value as any).companies['c-1']).toEqual({
        since: '2026-12-02T10:00:00.000Z',
        by: 'adm',
      });
    });

    it('tira a empresa do beta', async () => {
      const { prisma, state } = prismaWith(beta(['c-1', 'c-2']));
      const service = new BetaChannelService(prisma as any);

      const status = await service.setCompany('c-1', false, 'adm');

      expect(status).toEqual({
        enabled: false,
        since: null,
        betaApi: false,
        betaOpen: true,
      });
      expect(Object.keys((state.value as any).companies)).toEqual(['c-2']);
      expect(await codeOf(service.assertChannel('c-1'))).toBeNull();
    });

    it('empresa que não existe', async () => {
      const { prisma } = prismaWith(beta([]));
      const service = new BetaChannelService(prisma as any);

      await expect(
        service.setCompany('inexistente', true, 'adm'),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.systemSetting.upsert).not.toHaveBeenCalled();
    });
  });

  it('lista as empresas do beta com o nome', async () => {
    delete process.env.BETA_CHANNEL;
    delete process.env.BETA_OPEN;
    const { prisma } = prismaWith(beta(['c-1']));
    const service = new BetaChannelService(prisma as any);

    expect(await service.list()).toEqual({
      betaApi: false,
      betaOpen: false,
      companies: [
        {
          companyId: 'c-1',
          name: 'Empresa c-1',
          since: '2026-12-02T10:00:00.000Z',
          by: 'adm',
        },
      ],
    });
  });
});
