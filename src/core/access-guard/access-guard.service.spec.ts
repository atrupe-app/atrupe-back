import { AccessGuardService } from './access-guard.service';

/** Confere uma linha contra o `where` que o serviço usa. */
const matches = (row: any, where: any): boolean =>
  Object.entries(where).every(([key, value]: [string, any]) => {
    if (key === 'OR') return value.some((cond: any) => matches(row, cond));
    if (value && typeof value === 'object' && 'not' in value) {
      return row[key] !== value.not;
    }
    return row[key] === value;
  });

const make = (savedModes: Record<string, string> = {}) => {
  const blocks: any[] = [];
  const signals: any[] = [];
  const listed: any[] = [];
  // A trava do banco: uma transação de cada vez
  let queue: Promise<unknown> = Promise.resolve();
  const prisma: any = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn((run: (tx: any) => Promise<unknown>) => {
      const result = queue.then(() => run(prisma));
      queue = result.catch(() => undefined);
      return result;
    }),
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
        const row = {
          id: `b${blocks.length + 1}`,
          releasedAt: null,
          definitive: false,
          triggeredByUserId: null,
          ...data,
        };
        blocks.push(row);
        return row;
      }),
      count: jest.fn(
        async ({ where }) => blocks.filter((row) => matches(row, where)).length,
      ),
      findFirst: jest.fn(
        async ({ where }) => blocks.find((row) => matches(row, where)) ?? null,
      ),
      findMany: jest.fn(async ({ where }) =>
        blocks.filter((row) => matches(row, where)),
      ),
      findUnique: jest.fn(async ({ where }) =>
        blocks.find((row) => row.id === where.id),
      ),
      updateMany: jest.fn(async ({ where, data }) => {
        const rows = blocks.filter((row) => matches(row, where));
        rows.forEach((row) => Object.assign(row, data));
        return { count: rows.length };
      }),
    },
    accessBlacklist: {
      create: jest.fn(async ({ data }) => {
        const row = { id: `l${listed.length + 1}`, removedAt: null, ...data };
        listed.push(row);
        return row;
      }),
      findFirst: jest.fn(
        async ({ where }) => listed.find((row) => matches(row, where)) ?? null,
      ),
      findUnique: jest.fn(async ({ where }) =>
        listed.find((row) => row.id === where.id),
      ),
      update: jest.fn(async ({ where, data }) => {
        const row = listed.find((item) => item.id === where.id);
        Object.assign(row, data);
        return row;
      }),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({ name: 'Ana', email: 'a@x' }),
      findMany: jest.fn().mockResolvedValue([{ name: 'Super', email: 's@x' }]),
    },
    company: {
      findUnique: jest.fn().mockResolvedValue({ id: 'c1', name: 'Gráfica' }),
    },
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
  return { service, blocks, signals, listed, mail, sessionAccess };
};

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('AccessGuardService', () => {
  it('o sinal em bloquear bloqueia a empresa e avisa administradores e Super Admin', async () => {
    const { service, blocks, signals, mail, sessionAccess } = make();
    const who = { userId: 'u1', companyId: 'c1' };

    await expect(
      service.report(who, 'TRAP', 'chamou /export/all', '/export/all'),
    ).resolves.toBe(true);
    await flush();

    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      userId: null,
      companyId: 'c1',
      triggeredByUserId: 'u1',
    });
    expect(signals[0]).toMatchObject({ signal: 'TRAP', mode: 'block' });
    expect(sessionAccess.forgetUser).toHaveBeenCalledWith('u1');
    // Qualquer pessoa da empresa fica de fora, não só quem disparou
    expect(await service.isBlocked({ userId: 'u3', companyId: 'c1' })).toBe(
      true,
    );
    const to = mail.sendEmail.mock.calls.map((call) => call[0]).sort();
    expect(to).toEqual(['d@x', 's@x']);
    expect(mail.sendEmail.mock.calls[0][2]).toBe('access-blocked');
    expect(mail.sendEmail.mock.calls[0][3].text).toContain('WhatsApp');
  });

  it('o sinal em observar só registra', async () => {
    const { service, blocks, signals } = make();
    await expect(
      service.report(
        { userId: 'u1', companyId: 'c1' },
        'PAGE_ABOVE_LIMIT',
        '9999 registros por página',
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

  it('com a empresa já bloqueada, um segundo usuário não abre outro bloqueio', async () => {
    const { service, blocks } = make();
    await service.report({ userId: 'u1', companyId: 'c1' }, 'TRAP', 'a', '/x');
    await service.report({ userId: 'u2', companyId: 'c1' }, 'TRAP', 'b', '/x');
    await flush();
    expect(blocks).toHaveLength(1);
  });

  it('requisições no mesmo instante abrem um bloqueio só e avisam uma vez', async () => {
    const { service, blocks, mail } = make();
    const who = { userId: 'u1', companyId: 'c1' };
    const results = await Promise.all(
      [601, 602, 603].map((n) =>
        service.report(who, 'VOLUME', `${n} requisições em 1 minuto`, '/x'),
      ),
    );
    await flush();
    expect(results).toEqual([true, true, true]);
    expect(blocks).toHaveLength(1);
    // Um administrador e um Super Admin
    expect(mail.sendEmail).toHaveBeenCalledTimes(2);
  });

  it('liberar um bloqueio encerra os outros em aberto da mesma empresa, e só dela', async () => {
    const { service, blocks } = make();
    const open = (id: string, companyId: string) => ({
      id,
      companyId,
      userId: null,
      triggeredByUserId: 'u1',
      signal: 'VOLUME',
      detail: 'a',
      releasedAt: null,
    });
    blocks.push(open('b1', 'c1'), open('b2', 'c1'), open('b3', 'c2'));

    await service.release('b1', 'adm', 'conferido');

    expect(blocks[0].releasedAt).toBeInstanceOf(Date);
    expect(blocks[1]).toMatchObject({
      releasedById: 'adm',
      releaseNote: 'conferido',
    });
    expect(blocks[2].releasedAt).toBeNull();
    expect(await service.isBlocked({ userId: 'u1', companyId: 'c1' })).toBe(
      false,
    );
    expect(await service.isBlocked({ userId: 'u2', companyId: 'c2' })).toBe(
      true,
    );
  });

  it('o navegador controlado por programa já nasce bloqueando', async () => {
    const { service, blocks } = make();
    await service.report(
      { userId: 'u1', companyId: 'c1' },
      'AUTOMATED_BROWSER',
      'HeadlessChrome',
      '/client',
    );
    expect(blocks).toHaveLength(1);
  });

  it('o Super Admin libera a primeira vez', async () => {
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

  it('não existe bloqueio definitivo: a segunda vez é igual à primeira e libera sem motivo', async () => {
    const { service, blocks, mail } = make();
    const who = { userId: 'u1', companyId: 'c1' };
    await service.report(who, 'TRAP', 'a', '/x');
    await flush();
    await service.release(blocks[0].id, 'adm', null);
    mail.sendEmail.mockClear();

    await expect(
      service.report({ userId: 'u2', companyId: 'c1' }, 'TRAP', 'b', '/x'),
    ).resolves.toBe(true);
    await flush();
    expect(blocks[1].definitive).toBe(false);
    expect(await service.blockOf(who)).toBe(true);
    expect(mail.sendEmail.mock.calls[0][3].text).not.toContain('definitiv');
    expect(mail.sendEmail.mock.calls[0][3].text).toContain('WhatsApp');

    await service.release(blocks[1].id, 'adm', null);
    expect(blocks[1]).toMatchObject({ releasedById: 'adm' });
    expect(blocks[1].releasedAt).toBeInstanceOf(Date);
    expect(await service.isBlocked(who)).toBe(false);
  });

  it('a empresa na lista negra não acessa, mesmo sem bloqueio em vigor, até sair da lista', async () => {
    const { service, listed } = make();
    const who = { userId: 'u1', companyId: 'c1' };
    expect(await service.isBlocked(who)).toBe(false);

    const entry = await service.addToBlacklist('c1', 'adm', 'copiou as telas');
    expect(entry).toMatchObject({ companyId: 'c1', createdById: 'adm' });
    expect(await service.isBlocked(who)).toBe(true);
    // Pôr de novo não cria outra entrada
    await service.addToBlacklist('c1', 'adm2', null);
    expect(listed).toHaveLength(1);

    await service.removeFromBlacklist(entry.id, 'adm');
    expect(listed[0]).toMatchObject({ removedById: 'adm' });
    expect(listed[0].removedAt).toBeInstanceOf(Date);
    expect(await service.isBlocked(who)).toBe(false);
  });

  it('liberar o bloqueio não tira a empresa da lista negra', async () => {
    const { service, blocks } = make();
    const who = { userId: 'u1', companyId: 'c1' };
    await service.report(who, 'TRAP', 'a', '/x');
    await flush();
    await service.addToBlacklist('c1', 'adm', null);
    await service.release(blocks[0].id, 'adm', null);
    expect(await service.isBlocked(who)).toBe(true);
  });

  it('quem não tem empresa é bloqueado sozinho', async () => {
    const { service, blocks } = make();
    await service.report({ userId: 'u9', companyId: null }, 'TRAP', 'a', '/x');
    expect(blocks[0]).toMatchObject({ userId: 'u9', companyId: null });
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
