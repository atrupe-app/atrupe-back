import { ConflictException, NotFoundException } from '@nestjs/common';
import { BETA_SETTING_KEY, BetaChannelService } from './beta-channel.service';

function prismaWith(value: unknown) {
  // `calls` guarda a ordem: a linha criada (insert), travada (lock), lida
  // (read) e gravada (update)
  const state = { value, calls: [] as string[] };
  const systemSetting = {
    findUnique: jest.fn(async () => {
      state.calls.push('read');
      return state.value === undefined
        ? null
        : { key: BETA_SETTING_KEY, value: state.value };
    }),
    update: jest.fn(async ({ data }) => {
      state.calls.push('update');
      state.value = data.value;
      return { key: BETA_SETTING_KEY, value: state.value };
    }),
  };
  const tx = {
    $executeRaw: jest.fn(async () => {
      state.calls.push('insert');
      if (state.value === undefined) state.value = { companies: {} };
      return 0;
    }),
    $queryRaw: jest.fn(async () => {
      state.calls.push('lock');
      return [{ id: 's-1' }];
    }),
    systemSetting,
    deliverySchedule: {
      updateMany: jest.fn(async () => {
        state.calls.push('agenda');
        return { count: 0 };
      }),
    },
  };
  const prisma = {
    systemSetting,
    $transaction: jest.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
    company: {
      findUnique: jest.fn(async ({ where }) =>
        where.id === 'inexistente' ? null : { id: where.id },
      ),
      findMany: jest.fn(async ({ where }) =>
        where.id.in.map((id: string) => ({ id, name: `Empresa ${id}` })),
      ),
    },
  };
  return { prisma, state, tx };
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

  describe('antes de recusar, confere a lista no banco', () => {
    let now = 1_000_000;
    beforeEach(() => {
      now = 1_000_000;
      jest.spyOn(Date, 'now').mockImplementation(() => now);
    });
    afterEach(() => jest.restoreAllMocks());

    it('na API do beta, entra a empresa que acabou de aceitar pela outra API', async () => {
      process.env.BETA_CHANNEL = 'true';
      const { prisma, state } = prismaWith(beta([]));
      const service = new BetaChannelService(prisma as any);
      // A lista entra no cache sem a empresa
      expect(await codeOf(service.assertChannel('c-1'))).toBe(
        'WRONG_CHANNEL_STABLE',
      );

      // A API de sempre grava o aceite; dois segundos depois, o login no beta
      state.value = beta(['c-1']);
      now += 2_000;

      expect(await codeOf(service.assertChannel('c-1'))).toBeNull();
      expect(prisma.systemSetting.findUnique).toHaveBeenCalledTimes(2);
    });

    it('na API de sempre, entra a empresa que o Super Admin tirou do beta', async () => {
      delete process.env.BETA_CHANNEL;
      const { prisma, state } = prismaWith(beta(['c-1']));
      const service = new BetaChannelService(prisma as any);
      expect(await codeOf(service.assertChannel('c-1'))).toBe(
        'WRONG_CHANNEL_BETA',
      );

      state.value = beta([]);
      now += 2_000;

      expect(await codeOf(service.assertChannel('c-1'))).toBeNull();
    });

    it('quem insiste no endereço errado não lê o banco a cada requisição', async () => {
      process.env.BETA_CHANNEL = 'true';
      const { prisma } = prismaWith(beta([]));
      const service = new BetaChannelService(prisma as any);

      await codeOf(service.assertChannel('c-1'));
      now += 200;
      await codeOf(service.assertChannel('c-1'));
      await codeOf(service.assertChannel('c-1'));

      expect(prisma.systemSetting.findUnique).toHaveBeenCalledTimes(1);
    });

    it('a empresa que continua fora do beta segue recusada na API do beta', async () => {
      process.env.BETA_CHANNEL = 'true';
      const { prisma } = prismaWith(beta(['c-2']));
      const service = new BetaChannelService(prisma as any);

      await codeOf(service.assertChannel('c-1'));
      now += 5_000;

      expect(await codeOf(service.assertChannel('c-1'))).toBe(
        'WRONG_CHANNEL_STABLE',
      );
      expect(prisma.systemSetting.findUnique).toHaveBeenCalledTimes(2);
    });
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
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('trava a linha da lista antes de ler e grava na mesma transação', async () => {
      const { prisma, state } = prismaWith(beta(['c-2']));
      const service = new BetaChannelService(prisma as any);

      await service.setCompany('c-1', true, 'adm');

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      // A agenda da versão anterior sai da lista antes da gravação, na
      // mesma transação (09/12/2026)
      expect(state.calls.slice(0, 5)).toEqual([
        'insert',
        'lock',
        'read',
        'agenda',
        'update',
      ]);
      expect(Object.keys((state.value as any).companies).sort()).toEqual([
        'c-1',
        'c-2',
      ]);
    });

    it('sem a chave no banco, a primeira empresa cria a lista', async () => {
      const { prisma, state } = prismaWith(undefined);
      const service = new BetaChannelService(prisma as any);

      const status = await service.setCompany('c-1', true, 'adm');

      expect(status.enabled).toBe(true);
      expect(Object.keys((state.value as any).companies)).toEqual(['c-1']);
    });

    it('na entrada, a agenda da versão anterior sai da lista, na mesma transação', async () => {
      const { prisma, tx } = prismaWith(beta([]));
      const service = new BetaChannelService(prisma as any);

      await service.setCompany('c-1', true, 'adm');

      expect(tx.deliverySchedule.updateMany).toHaveBeenCalledTimes(1);
      expect(tx.deliverySchedule.updateMany).toHaveBeenCalledWith({
        where: {
          isActive: true,
          OR: [
            { companyId: 'c-1' },
            { quotation: { companyId: 'c-1' } },
            { order: { quotation: { companyId: 'c-1' } } },
          ],
        },
        data: { isActive: false },
      });
    });

    it('a empresa que já está no beta, ou que sai dele, não mexe na agenda', async () => {
      const { prisma, tx } = prismaWith(beta(['c-1']));
      const service = new BetaChannelService(prisma as any);

      await service.setCompany('c-1', true, 'adm');
      await service.setCompany('c-1', false, 'adm');

      expect(tx.deliverySchedule.updateMany).not.toHaveBeenCalled();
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
      expect(prisma.$transaction).not.toHaveBeenCalled();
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
