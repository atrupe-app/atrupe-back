import { JwtService } from '@nestjs/jwt';
import {
  DEFAULT_CONFIG,
  configOf,
  emptyTrail,
  isBrowserDirect,
  isTrap,
  signalsOf,
} from './access-signals';
import { AccessGuard, clientSignatureOf } from './access-guard.guard';

const get = (path: string, query: Record<string, unknown> = {}) => ({
  method: 'GET',
  path,
  query,
});

describe('sinais de acesso automatizado', () => {
  it('nascem bloqueando só a armadilha', () => {
    const modes = configOf(null).modes;
    expect(modes.TRAP).toBe('block');
    expect(
      Object.entries(modes)
        .filter(([signal]) => signal !== 'TRAP')
        .every(([, mode]) => mode === 'observe'),
    ).toBe(true);
  });

  it('a configuração salva fora do formato volta ao padrão', () => {
    const config = configOf({
      modes: { TRAP: 'talvez', FAST_PAGING: 'block' },
      pagingCount: -3,
      perMinute: 'muito',
    });
    expect(config.modes.TRAP).toBe('block');
    expect(config.modes.FAST_PAGING).toBe('block');
    expect(config.pagingCount).toBe(DEFAULT_CONFIG.pagingCount);
    expect(config.perMinute).toBe(DEFAULT_CONFIG.perMinute);
  });

  it('10 páginas seguidas em menos de 10 segundos', () => {
    let trail = emptyTrail();
    let found: { signal: string }[] = [];
    for (let page = 2; page <= 11; page++) {
      const result = signalsOf(
        trail,
        get('/client', { page: String(page) }),
        1_000 + page * 500,
        DEFAULT_CONFIG,
      );
      trail = result.trail;
      found = result.found;
    }
    expect(found.map((item) => item.signal)).toContain('FAST_PAGING');
  });

  it('a primeira página de várias telas não conta como paginar', () => {
    let trail = emptyTrail();
    let found: { signal: string }[] = [];
    for (let i = 0; i < 20; i++) {
      const result = signalsOf(
        trail,
        get('/client', { page: '1' }),
        1_000 + i * 100,
        DEFAULT_CONFIG,
      );
      trail = result.trail;
      found = result.found;
    }
    expect(found.map((item) => item.signal)).not.toContain('FAST_PAGING');
  });

  it('páginas no ritmo de uma pessoa não acendem nada', () => {
    let trail = emptyTrail();
    for (let page = 2; page <= 30; page++) {
      const result = signalsOf(
        trail,
        get('/client', { page: String(page) }),
        page * 4_000,
        DEFAULT_CONFIG,
      );
      trail = result.trail;
      expect(result.found.map((item) => item.signal)).not.toContain(
        'FAST_PAGING',
      );
    }
  });

  it('pedir mais de 100 por página', () => {
    const { found } = signalsOf(
      emptyTrail(),
      get('/product', { perPage: '9999' }),
      1_000,
      DEFAULT_CONFIG,
    );
    expect(found.map((item) => item.signal)).toContain('PAGE_ABOVE_LIMIT');
  });

  it('listagens de 3 módulos em 1 minuto', () => {
    let trail = emptyTrail();
    let found: { signal: string }[] = [];
    for (const [i, path] of ['/client', '/product', '/supplier'].entries()) {
      const result = signalsOf(
        trail,
        get(path, { page: '1' }),
        1_000 + i * 1_000,
        DEFAULT_CONFIG,
      );
      trail = result.trail;
      found = result.found;
    }
    expect(found.map((item) => item.signal)).toContain('MANY_MODULES');
  });

  it('a quarta exportação em 10 minutos', () => {
    let trail = emptyTrail();
    let found: { signal: string }[] = [];
    for (let i = 0; i < 4; i++) {
      const result = signalsOf(
        trail,
        get('/sale/quotation/export'),
        1_000 + i * 60_000,
        DEFAULT_CONFIG,
      );
      trail = result.trail;
      found = result.found;
    }
    expect(found.map((item) => item.signal)).toContain('MANY_EXPORTS');
  });

  it('as rotas da armadilha e as chamadas direto do navegador', () => {
    expect(isTrap('/export/all')).toBe(true);
    expect(isTrap('/client')).toBe(false);
    expect(isBrowserDirect('/production/task/abc/attachment/direct')).toBe(
      true,
    );
    expect(isBrowserDirect('/sale/order-file/abc/upload-link')).toBe(true);
    expect(isBrowserDirect('/financial/file/receivable/abc')).toBe(true);
    expect(isBrowserDirect('/sale/quotation')).toBe(false);
  });
});

describe('AccessGuard', () => {
  const secret = 'segredo-de-teste';
  const jwt = new JwtService({ secret });
  let previous: string | undefined;
  let previousClient: string | undefined;

  beforeAll(() => {
    previous = process.env.JWT_SECRET;
    previousClient = process.env.CLIENT_SIGNATURE_SECRET;
    process.env.JWT_SECRET = secret;
  });
  afterAll(() => {
    process.env.JWT_SECRET = previous;
    process.env.CLIENT_SIGNATURE_SECRET = previousClient;
  });

  const make = (modes: Record<string, string> = {}) => {
    const access = {
      isBlocked: jest.fn().mockResolvedValue(false),
      getConfig: jest
        .fn()
        .mockResolvedValue(
          configOf({ modes: { ...DEFAULT_CONFIG.modes, ...modes } }),
        ),
      trailOf: jest.fn().mockReturnValue(emptyTrail()),
      keepTrail: jest.fn(),
      report: jest.fn(async (_who, signal) => {
        const config = configOf({
          modes: { ...DEFAULT_CONFIG.modes, ...modes },
        });
        return config.modes[signal] === 'block';
      }),
    };
    return { guard: new AccessGuard(access as any), access };
  };

  const contextOf = (url: string, headers: Record<string, string>) =>
    ({
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'GET',
          url,
          originalUrl: url,
          headers,
          query: {},
        }),
      }),
    }) as any;

  const tokenOf = (claims: object) => jwt.sign(claims);

  it('a armadilha com um login válido bloqueia', async () => {
    const { guard, access } = make();
    const token = tokenOf({ sub: 'u1', companyId: 'c1' });
    await expect(
      guard.canActivate(
        contextOf('/export/all', { authorization: `Bearer ${token}` }),
      ),
    ).rejects.toMatchObject({ status: 423 });
    expect(access.report).toHaveBeenCalledWith(
      { userId: 'u1', companyId: 'c1' },
      'TRAP',
      expect.any(String),
      '/export/all',
    );
  });

  it('token forjado não bloqueia ninguém', async () => {
    const { guard, access } = make();
    const forged = new JwtService({ secret: 'outro' }).sign({ sub: 'vitima' });
    await expect(
      guard.canActivate(
        contextOf('/export/all', { authorization: `Bearer ${forged}` }),
      ),
    ).resolves.toBe(true);
    expect(access.report).not.toHaveBeenCalled();
  });

  it('o Super Admin fica fora dos freios', async () => {
    const { guard, access } = make();
    const token = tokenOf({ sub: 'adm', isSystemAdmin: true });
    await expect(
      guard.canActivate(
        contextOf('/export/all', { authorization: `Bearer ${token}` }),
      ),
    ).resolves.toBe(true);
    expect(access.report).not.toHaveBeenCalled();
  });

  it('quem está bloqueado recebe 423 em qualquer rota', async () => {
    const { guard, access } = make();
    access.isBlocked.mockResolvedValue(true);
    const token = tokenOf({ sub: 'u1', companyId: 'c1' });
    await expect(
      guard.canActivate(
        contextOf('/client', { authorization: `Bearer ${token}` }),
      ),
    ).rejects.toMatchObject({ status: 423 });
  });

  it('sem a assinatura do sistema acende o sinal; com ela, não', async () => {
    process.env.CLIENT_SIGNATURE_SECRET = 'segredo-do-site';
    const { guard, access } = make();
    const token = tokenOf({ sub: 'u1', companyId: 'c1' });

    await guard.canActivate(
      contextOf('/client', { authorization: `Bearer ${token}` }),
    );
    expect(access.report).toHaveBeenCalledWith(
      expect.anything(),
      'NO_CLIENT_SIGNATURE',
      expect.any(String),
      '/client',
    );

    access.report.mockClear();
    await guard.canActivate(
      contextOf('/client', {
        authorization: `Bearer ${token}`,
        'x-atrupe-client': clientSignatureOf(token, 'segredo-do-site'),
      }),
    );
    expect(access.report).not.toHaveBeenCalledWith(
      expect.anything(),
      'NO_CLIENT_SIGNATURE',
      expect.anything(),
      expect.anything(),
    );

    // O anexo enviado direto do navegador não leva a assinatura
    access.report.mockClear();
    await guard.canActivate(
      contextOf('/production/task/t1/attachment/direct', {
        authorization: `Bearer ${token}`,
      }),
    );
    expect(access.report).not.toHaveBeenCalled();
    delete process.env.CLIENT_SIGNATURE_SECRET;
  });

  it('sinal em observar não recusa', async () => {
    process.env.CLIENT_SIGNATURE_SECRET = 'segredo-do-site';
    const { guard } = make();
    const token = tokenOf({ sub: 'u1', companyId: 'c1' });
    await expect(
      guard.canActivate(
        contextOf('/client', { authorization: `Bearer ${token}` }),
      ),
    ).resolves.toBe(true);
    delete process.env.CLIENT_SIGNATURE_SECRET;
  });
});
