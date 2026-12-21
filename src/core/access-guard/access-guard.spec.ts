import { JwtService } from '@nestjs/jwt';
import {
  DEFAULT_CONFIG,
  configOf,
  numbersOutOfRange,
  emptyTrail,
  isBrowserDirect,
  isScreenTrap,
  isTrap,
  signalsOf,
} from './access-signals';
import { AccessGuard, clientSignatureOf } from './access-guard.guard';

const get = (path: string, query: Record<string, unknown> = {}) => ({
  method: 'GET',
  path,
  query,
});

/** Números pequenos, para os testes de cada sinal não dependerem dos de fábrica. */
const SMALL = {
  ...DEFAULT_CONFIG,
  pagingCount: 10,
  pagingSeconds: 10,
  perMinute: 300,
  modulesCount: 3,
  modulesSeconds: 60,
  exportsCount: 3,
  exportsMinutes: 10,
};

describe('sinais de acesso automatizado', () => {
  it('nascem bloqueando todos, menos os que o uso normal dispara ou que ainda se calibram', () => {
    const modes = configOf(null).modes;
    const observing = Object.entries(modes)
      .filter(([, mode]) => mode !== 'block')
      .map(([signal]) => signal)
      .sort();
    expect(observing).toEqual([
      'NO_CLIENT_SIGNATURE',
      'PAGE_ABOVE_LIMIT',
      'SCREEN_TRAP',
    ]);
  });

  it('o uso normal não acende os sinais de volume com os números de fábrica', () => {
    // O que a homologação registrou em 10 e 11/12/2026, com folga: o sistema
    // carregando 50 páginas de uma listagem, uma tela que lista 6 módulos e
    // 400 requisições em um minuto
    let trail = emptyTrail();
    const seen = new Set<string>();
    let now = 1_000;
    const ask = (path: string, query: Record<string, unknown> = {}) => {
      const result = signalsOf(trail, get(path, query), now, DEFAULT_CONFIG);
      trail = result.trail;
      result.found.forEach((item) => seen.add(item.signal));
      now += 100;
    };
    for (let page = 1; page <= 50; page++) {
      ask('/material', { page: String(page), limit: '100' });
    }
    for (const module of [
      'sector',
      'product',
      'bank',
      'client',
      'sale',
      'profile',
    ]) {
      ask(`/${module}`, { page: '1', limit: '50' });
    }
    for (let index = 0; index < 344; index++) ask('/sale/quotation/1');
    for (let index = 0; index < 10; index++)
      ask('/sale/quotation/1/result/export');
    expect(Array.from(seen)).toEqual([]);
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

  it('o número fora da faixa é apontado pelo nome, com a faixa', () => {
    expect(
      numbersOutOfRange({
        ...DEFAULT_CONFIG,
        modulesCount: 200,
        pagingCount: 5000,
        perMinute: 1200,
      }),
    ).toEqual([
      'Páginas rápidas: quantas páginas (de 2 a 1.000)',
      'Vários módulos: quantos módulos (de 2 a 100)',
    ]);
    expect(numbersOutOfRange({ ...DEFAULT_CONFIG, perMinute: 1200 })).toEqual(
      [],
    );
    expect(numbersOutOfRange({ modes: {} })).toEqual([]);
  });

  it('10 páginas seguidas em menos de 10 segundos', () => {
    let trail = emptyTrail();
    let found: { signal: string }[] = [];
    for (let page = 2; page <= 11; page++) {
      const result = signalsOf(
        trail,
        get('/client', { page: String(page) }),
        1_000 + page * 500,
        SMALL,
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
        SMALL,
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
        SMALL,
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
      SMALL,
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
        SMALL,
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
        SMALL,
      );
      trail = result.trail;
      found = result.found;
    }
    expect(found.map((item) => item.signal)).toContain('MANY_EXPORTS');
  });

  it('as telas-armadilha do site', () => {
    expect(isScreenTrap('/exportacao-completa')).toBe(true);
    expect(isScreenTrap('/documentacao-interna/regras-de-calculo/pdf')).toBe(
      true,
    );
    expect(isScreenTrap('/exportacao-completamente')).toBe(false);
    expect(isScreenTrap('/vendas/orcamentos')).toBe(false);
    expect(isScreenTrap(undefined)).toBe(false);
    expect(DEFAULT_CONFIG.modes.SCREEN_TRAP).toBe('observe');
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
      blockOf: jest.fn().mockResolvedValue(false),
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

  const contextOf = (
    url: string,
    headers: Record<string, string>,
    body?: unknown,
  ) =>
    ({
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => ({
          method: body ? 'POST' : 'GET',
          url,
          originalUrl: url,
          headers,
          query: {},
          body,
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
    access.blockOf.mockResolvedValue(true);
    const token = tokenOf({ sub: 'u1', companyId: 'c1' });
    await expect(
      guard.canActivate(
        contextOf('/client', { authorization: `Bearer ${token}` }),
      ),
    ).rejects.toMatchObject({ status: 423 });
  });

  it('o navegador controlado por programa bloqueia na primeira tela', async () => {
    const { guard, access } = make();
    const token = tokenOf({ sub: 'u1', companyId: 'c1' });
    await expect(
      guard.canActivate(
        contextOf('/client', {
          authorization: `Bearer ${token}`,
          'x-user-agent':
            'Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/120.0 Safari/537.36',
        }),
      ),
    ).rejects.toMatchObject({ status: 423 });
    expect(access.report).toHaveBeenCalledWith(
      { userId: 'u1', companyId: 'c1' },
      'AUTOMATED_BROWSER',
      expect.stringContaining('HeadlessChrome'),
      '/client',
    );
  });

  it('o navegador que se declara automatizado ao abrir a tela bloqueia', async () => {
    const { guard, access } = make();
    const token = tokenOf({ sub: 'u1', companyId: 'c1' });
    await expect(
      guard.canActivate(
        contextOf(
          '/signup-protection/page-view',
          { authorization: `Bearer ${token}` },
          { path: '/clientes', automation: true },
        ),
      ),
    ).rejects.toMatchObject({ status: 423 });
    expect(access.report).toHaveBeenCalledWith(
      expect.anything(),
      'AUTOMATED_BROWSER',
      expect.stringContaining('/clientes'),
      '/signup-protection/page-view',
    );
  });

  it('a tela-armadilha aberta num navegador comum registra, sem recusar', async () => {
    const { guard, access } = make();
    const token = tokenOf({ sub: 'u1', companyId: 'c1' });
    await expect(
      guard.canActivate(
        contextOf(
          '/signup-protection/page-view',
          {
            authorization: `Bearer ${token}`,
            'x-user-agent':
              'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36',
          },
          { path: '/exportacao-completa', automation: false },
        ),
      ),
    ).resolves.toBe(true);
    expect(access.report).toHaveBeenCalledWith(
      expect.anything(),
      'SCREEN_TRAP',
      expect.stringContaining('/exportacao-completa'),
      '/signup-protection/page-view',
    );
  });

  it('a tela-armadilha em "bloquear" recusa', async () => {
    const { guard } = make({ SCREEN_TRAP: 'block' });
    const token = tokenOf({ sub: 'u1', companyId: 'c1' });
    await expect(
      guard.canActivate(
        contextOf(
          '/signup-protection/page-view',
          { authorization: `Bearer ${token}` },
          {
            path: '/documentacao-interna/regras-de-calculo',
            automation: false,
          },
        ),
      ),
    ).rejects.toMatchObject({ status: 423 });
  });

  it('um navegador comum não acende o sinal', async () => {
    const { guard, access } = make();
    const token = tokenOf({ sub: 'u1', companyId: 'c1' });
    await expect(
      guard.canActivate(
        contextOf(
          '/signup-protection/page-view',
          {
            authorization: `Bearer ${token}`,
            'x-user-agent':
              'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36',
          },
          { path: '/clientes', automation: false },
        ),
      ),
    ).resolves.toBe(true);
    expect(access.report).not.toHaveBeenCalled();
  });

  it('as contas dos testes automáticos ficam fora dos sinais, mas não do bloqueio', async () => {
    const previousExempt = process.env.ACCESS_GUARD_EXEMPT_USERS;
    process.env.ACCESS_GUARD_EXEMPT_USERS = 'e2e-1, e2e-2';
    const { guard, access } = make();
    const token = tokenOf({ sub: 'e2e-2', companyId: 'c1' });
    const context = contextOf('/export/all', {
      authorization: `Bearer ${token}`,
      'x-user-agent': 'HeadlessChrome/120.0',
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(access.report).not.toHaveBeenCalled();

    access.blockOf.mockResolvedValue(true);
    await expect(guard.canActivate(context)).rejects.toMatchObject({
      status: 423,
    });
    process.env.ACCESS_GUARD_EXEMPT_USERS = previousExempt;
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
