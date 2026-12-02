import { AccessGuardService } from './access-guard.service';

const make = (savedModes: Record<string, string> = {}) => {
  const blocks: any[] = [];
  const signals: any[] = [];
  const prisma = {
    systemSetting: {
      findUnique: jest.fn().mockResolvedValue({
        value: { modes: savedModes },
      }),
      upsert: jest.fn(),
    },
    accessSignal: {
      create: jest.fn(async ({ data }) => {
        signals.push(data);
        return data;
      }),
    },
    accessBlock: {
      create: jest.fn(async ({ data }) => {
        const row = { id: `b${blocks.length + 1}`, releasedAt: null, ...data };
        blocks.push(row);
        return row;
      }),
      count: jest.fn(
        async ({ where }) =>
          blocks.filter(
            (row) =>
              row.companyId === where.companyId &&
              row.releasedAt === null &&
              (where.userId === null
                ? row.userId === null
                : row.userId !== null && row.userId !== where.userId.not),
          ).length,
      ),
      findFirst: jest.fn(async ({ where }) => {
        const match = blocks.find(
          (row) =>
            row.releasedAt === null &&
            where.OR.some(
              (cond: any) =>
                (cond.userId && row.userId === cond.userId) ||
                (cond.companyId &&
                  row.companyId === cond.companyId &&
                  row.userId === null),
            ),
        );
        return match ? { id: match.id } : null;
      }),
      findUnique: jest.fn(async ({ where }) =>
        blocks.find((row) => row.id === where.id),
      ),
      update: jest.fn(async ({ where, data }) => {
        const row = blocks.find((item) => item.id === where.id);
        Object.assign(row, data);
        return row;
      }),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({ name: 'Ana', email: 'a@x' }),
      findMany: jest.fn().mockResolvedValue([{ name: 'Super', email: 's@x' }]),
    },
    company: { findUnique: jest.fn().mockResolvedValue({ name: 'Gráfica' }) },
    employee: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ user: { name: 'Dono', email: 'd@x' } }]),
    },
  };
  const mail = { sendEmail: jest.fn().mockResolvedValue(undefined) };
  const sessionAccess = {
    forgetUser: jest.fn(),
    isBlockedForAutomation: jest.fn(async (userId: string) =>
      blocks.some((row) => row.userId === userId && row.releasedAt === null),
    ),
  };
  const service = new AccessGuardService(
    prisma as any,
    mail as any,
    sessionAccess as any,
  );
  return { service, blocks, signals, mail, sessionAccess };
};

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('AccessGuardService', () => {
  it('o sinal em bloquear bloqueia o usuário e avisa administradores e Super Admin', async () => {
    const { service, blocks, signals, mail, sessionAccess } = make();
    const who = { userId: 'u1', companyId: 'c1' };

    await expect(
      service.report(who, 'TRAP', 'chamou /export/all', '/export/all'),
    ).resolves.toBe(true);
    await flush();

    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ userId: 'u1', companyId: 'c1' });
    expect(signals[0]).toMatchObject({ signal: 'TRAP', mode: 'block' });
    expect(sessionAccess.forgetUser).toHaveBeenCalledWith('u1');
    expect(await service.isBlocked(who)).toBe(true);
    const to = mail.sendEmail.mock.calls.map((call) => call[0]).sort();
    expect(to).toEqual(['d@x', 's@x']);
    expect(mail.sendEmail.mock.calls[0][2]).toBe('access-blocked');
  });

  it('o sinal em observar só registra', async () => {
    const { service, blocks, signals } = make();
    await expect(
      service.report(
        { userId: 'u1', companyId: 'c1' },
        'FAST_PAGING',
        '12 páginas',
        '/client',
      ),
    ).resolves.toBe(false);
    expect(blocks).toHaveLength(0);
    expect(signals[0]).toMatchObject({ mode: 'observe' });
  });

  it('o mesmo sinal da mesma pessoa é gravado uma vez por janela', async () => {
    const { service, signals } = make();
    const who = { userId: 'u1', companyId: 'c1' };
    await service.report(who, 'FAST_PAGING', 'a', '/client');
    await service.report(who, 'FAST_PAGING', 'b', '/client');
    expect(signals).toHaveLength(1);
  });

  it('o segundo usuário da mesma empresa bloqueia a empresa inteira', async () => {
    const { service, blocks } = make();
    await service.report({ userId: 'u1', companyId: 'c1' }, 'TRAP', 'a', '/x');
    await service.report({ userId: 'u2', companyId: 'c1' }, 'TRAP', 'b', '/x');
    await flush();
    expect(blocks.filter((row) => row.userId === null)).toHaveLength(1);
    // Um terceiro, que não disparou nada, também fica de fora
    expect(await service.isBlocked({ userId: 'u3', companyId: 'c1' })).toBe(
      true,
    );
  });

  it('o Super Admin desbloqueia', async () => {
    const { service, blocks } = make();
    const who = { userId: 'u1', companyId: 'c1' };
    await service.report(who, 'TRAP', 'a', '/x');
    await flush();
    await service.release(blocks[0].id, 'adm', 'conferido');
    expect(blocks[0]).toMatchObject({
      releasedById: 'adm',
      releaseNote: 'conferido',
    });
    expect(await service.isBlocked(who)).toBe(false);
  });

  it('o sinal desligado nem registra', async () => {
    const { service, signals } = make({ MANY_MODULES: 'off' });
    await service.report(
      { userId: 'u1', companyId: 'c1' },
      'MANY_MODULES',
      'a',
      '/x',
    );
    expect(signals).toHaveLength(0);
  });
});
