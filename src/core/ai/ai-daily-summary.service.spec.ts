import { AiDailySummaryService } from './ai-daily-summary.service';
import { AiFiscalCheckDeniedError } from './ai-fiscal-check.service';
import { AiProposalDeniedError } from './ai-quotation-draft.service';

describe('AiDailySummaryService', () => {
  const user = { userId: 'user-1', companyId: 'company-1' };
  const now = new Date('2026-12-15T13:00:00Z');

  function makeService(
    options: {
      permissions?: boolean;
      overdue?: number;
      dueToday?: number;
      // Os cadastros da conta: a conta nova tem zero
      products?: number;
      clients?: number;
      quotations?: number;
    } = {},
  ) {
    const rows = (total: number, dueDate: string) =>
      Array.from({ length: total }, (_, index) => ({
        id: `parcela-${dueDate}-${index}`,
        dueDate: new Date(`${dueDate}T00:00:00.000Z`),
      }));
    const findMany = jest
      .fn()
      .mockResolvedValueOnce(rows(options.overdue ?? 0, '2026-12-10'))
      .mockResolvedValueOnce(rows(options.dueToday ?? 0, '2026-12-15'));
    const count = jest.fn().mockResolvedValue(450);
    const prisma = {
      receivableInstallment: { findMany, count },
      payableInstallment: { findMany, count },
      product: { count: jest.fn().mockResolvedValue(options.products ?? 10) },
      client: { count: jest.fn().mockResolvedValue(options.clients ?? 10) },
      quotation: {
        count: jest.fn().mockResolvedValue(options.quotations ?? 10),
      },
    };
    const abacService = {
      hasPermission: jest.fn().mockResolvedValue(options.permissions ?? true),
    };
    const lite = {
      followUpNotices: jest.fn().mockResolvedValue({
        due: { count: 3, refs: ['a', 'b', 'c'] },
        expiring: { count: 0, refs: [] },
      }),
      cashStatus: jest.fn().mockResolvedValue({
        today: '2026-12-15',
        accounts: [
          { name: 'Balcão', today: 'OPEN', forgottenOpenSince: '2026-12-12' },
        ],
        days: [],
      }),
    };
    const fiscal = {
      recentRejections: jest.fn().mockResolvedValue({
        rejections: [
          { date: '2026-12-14', environment: 'Produção' },
          { date: '2026-12-13', environment: 'Homologação' },
          { date: '2026-11-20', environment: 'Produção' },
        ],
      }),
      certificateStatus: jest.fn().mockResolvedValue({
        status: 'EXPIRING',
        expiresAt: '2026-12-25',
        daysLeft: 10,
      }),
    };
    const service = new AiDailySummaryService(
      prisma as any,
      abacService as any,
      lite as any,
      fiscal as any,
    );
    return { service, prisma, abacService, lite, fiscal, findMany, count };
  }

  it('só olha o que o plano tem', async () => {
    const { service, lite, fiscal, findMany } = makeService();

    const result = await service.summary(user, new Set(['ai_assistant']), now);

    expect(result.items).toEqual([]);
    expect(lite.followUpNotices).not.toHaveBeenCalled();
    expect(lite.cashStatus).not.toHaveBeenCalled();
    expect(fiscal.recentRejections).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
  });

  it('monta os avisos com a pergunta pronta para o assistente', async () => {
    const { service } = makeService();

    const result = await service.summary(
      user,
      new Set(['sales_follow_up', 'cash_control', 'nota_fiscal']),
      now,
    );

    expect(result.date).toBe('2026-12-15');
    expect(result.items.map((item) => item.key)).toEqual([
      'follow_up_due',
      'cash_forgotten_open',
      'invoice_rejections',
      'certificate_expiring',
    ]);
    expect(result.items[0]).toEqual(
      expect.objectContaining({
        title: '3 orçamentos para retomar hoje',
        ask: 'Quem devo retomar hoje?',
        refs: ['a', 'b', 'c'],
      }),
    );
    expect(result.items[1].title).toBe('Caixa Balcão aberto desde 12/12');
    // Só a recusa da produção dos últimos 7 dias
    expect(result.items[2]).toEqual(
      expect.objectContaining({
        count: 1,
        title: '1 nota recusada nos últimos 7 dias',
      }),
    );
    expect(result.items[3].title).toBe(
      'O certificado digital vence em 10 dias',
    );
    expect(result.attention).toBe(4);
  });

  it('conta as parcelas em aberto vencidas nos últimos 30 dias e as de hoje', async () => {
    const { service, findMany, count } = makeService({
      overdue: 2,
      dueToday: 1,
    });

    const result = await service.summary(
      user,
      new Set(['accounts_payable']),
      now,
    );

    expect(result.items).toEqual([
      expect.objectContaining({
        key: 'payables_overdue',
        title: '2 contas a pagar atrasadas',
        href: '/financeiro/a-pagar',
      }),
      expect.objectContaining({
        key: 'payables_due_today',
        title: '1 conta a pagar vence hoje',
        tone: 'attention',
      }),
    ]);
    // Cada parcela com a marca dela, para saber o que é novo
    expect(new Set(result.items[0].refs).size).toBe(2);
    expect(count).not.toHaveBeenCalled();
    expect(findMany.mock.calls[0][0]).toEqual({
      select: { id: true, dueDate: true },
      orderBy: { dueDate: 'desc' },
      take: 300,
      where: expect.objectContaining({
        payable: { companyId: 'company-1', status: { not: 'CANCELED' } },
        dueDate: {
          gte: new Date('2026-11-15T00:00:00.000Z'),
          lt: new Date('2026-12-15T00:00:00.000Z'),
        },
      }),
    });
  });

  it('acima do limite de marcas, a quantidade vem da contagem', async () => {
    const { service, count } = makeService({ overdue: 300 });

    const result = await service.summary(
      user,
      new Set(['accounts_receivable']),
      now,
    );

    expect(count).toHaveBeenCalledTimes(1);
    expect(result.items[0].title).toBe('450 recebimentos atrasados');
  });

  it('o certificado ganha outra marca na última semana e na véspera', async () => {
    const refsWith = async (daysLeft: number) => {
      const { service, fiscal } = makeService();
      fiscal.recentRejections.mockResolvedValue({ rejections: [] });
      fiscal.certificateStatus.mockResolvedValue({
        status: 'EXPIRING',
        expiresAt: '2026-12-25',
        daysLeft,
      });
      const { items } = await service.summary(
        user,
        new Set(['nota_fiscal']),
        now,
      );
      return items[0].refs[0];
    };
    const [month, stillMonth, week, day] = await Promise.all(
      [20, 10, 7, 1].map(refsWith),
    );

    expect(stillMonth).toBe(month);
    expect(new Set([month, week, day]).size).toBe(3);
  });

  it('sem a permissão do financeiro, o aviso não aparece', async () => {
    const { service, findMany } = makeService({ permissions: false });

    const result = await service.summary(
      user,
      new Set(['accounts_receivable']),
      now,
    );

    expect(result.items).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('a conta nova vê os primeiros passos, só os que a pessoa pode dar', async () => {
    const { service, abacService, prisma } = makeService({
      products: 0,
      clients: 0,
      quotations: 0,
    });
    abacService.hasPermission.mockImplementation(
      async (_user: unknown, _action: string, resource: string) =>
        resource !== 'register:client',
    );

    const result = await service.summary(
      user,
      new Set(['ai_assistant', 'sectors_configuration']),
      now,
    );

    // Sem produto, o primeiro orçamento ainda não aparece
    expect(result.items.map((item) => item.key)).toEqual(['setup_products']);
    expect(result.items[0]).toEqual(
      expect.objectContaining({
        tone: 'info',
        // A conta nasce sem produtos: eles entram ao ativar um setor
        href: '/configuracoes/empresa-e-sistema/setores',
      }),
    );
    expect(result.attention).toBe(0);
    expect(prisma.client.count).not.toHaveBeenCalled();
    expect(prisma.product.count).toHaveBeenCalledWith({
      where: { companyId: 'company-1' },
    });
  });

  it.each([
    ['sem a permissão de Setores', ['sectors_configuration'], false],
    ['sem Setores no plano', [], true],
  ])('conta sem produto, %s: só a frase', async (_case, features, edit) => {
    const { service, abacService } = makeService({ products: 0 });
    abacService.hasPermission.mockImplementation(
      async (_user: unknown, action: string, resource: string) =>
        resource === 'company_settings:sectors'
          ? edit && action === 'edit'
          : true,
    );

    const result = await service.summary(user, new Set(features), now);

    expect(result.items.map((item) => item.key)).toEqual(['setup_products']);
    expect(result.items[0].detail).toContain('Peça ao administrador');
    expect(result.items[0]).not.toHaveProperty('href');
    expect(result.items[0]).not.toHaveProperty('ask');
  });

  it('quem ativa setores vê o passo mesmo sem criar produto', async () => {
    const { service, abacService } = makeService({ products: 0 });
    abacService.hasPermission.mockImplementation(
      async (_user: unknown, _action: string, resource: string) =>
        resource === 'company_settings:sectors',
    );

    const result = await service.summary(
      user,
      new Set(['sectors_configuration']),
      now,
    );

    expect(result.items.map((item) => item.key)).toEqual(['setup_products']);
    expect(result.items[0].href).toBe(
      '/configuracoes/empresa-e-sistema/setores',
    );
  });

  it('o cliente de exemplo da conta nova não conta como cadastro', async () => {
    const { service, prisma } = makeService({ clients: 0 });

    const result = await service.summary(user, new Set(['ai_assistant']), now);

    expect(result.items.map((item) => item.key)).toEqual(['setup_clients']);
    expect(prisma.client.count).toHaveBeenCalledWith({
      where: { companyId: 'company-1', NOT: { name: 'Cliente Exemplo' } },
    });
  });

  it('com produto e sem orçamento, o passo é o primeiro orçamento', async () => {
    const { service } = makeService({ products: 4, quotations: 0 });

    const result = await service.summary(user, new Set(['ai_assistant']), now);

    expect(result.items.map((item) => item.key)).toEqual([
      'setup_first_quotation',
    ]);
  });

  it('sem certificado, o passo é configurar a nota', async () => {
    const { service, fiscal } = makeService();
    fiscal.certificateStatus.mockResolvedValue({ status: 'MISSING' });

    const result = await service.summary(user, new Set(['nota_fiscal']), now);

    expect(result.items.map((item) => item.key)).toEqual([
      'invoice_rejections',
      'setup_fiscal',
    ]);
  });

  it('consulta negada some em silêncio; as outras seguem', async () => {
    const { service, lite, fiscal } = makeService();
    lite.followUpNotices.mockRejectedValue(
      new AiProposalDeniedError('Seu perfil não pode consultar orçamentos.'),
    );
    fiscal.recentRejections.mockRejectedValue(
      new AiFiscalCheckDeniedError('sem permissão'),
    );

    const result = await service.summary(
      user,
      new Set(['sales_follow_up', 'nota_fiscal']),
      now,
    );

    expect(result.items.map((item) => item.key)).toEqual([
      'certificate_expiring',
    ]);
  });
});
