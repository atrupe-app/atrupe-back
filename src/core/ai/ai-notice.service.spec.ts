import { AiNoticeService } from './ai-notice.service';
import { noticeRef } from './ai-notice-ref';

describe('AiNoticeService', () => {
  const user = { userId: 'user-1', companyId: 'company-1' };
  // 29/12/2026, 10h em São Paulo
  const now = new Date('2026-12-29T13:00:00Z');

  const overdue = (...refs: string[]) => ({
    key: 'receivables_overdue',
    tone: 'attention',
    count: refs.length,
    title: `${refs.length} recebimentos atrasados`,
    href: '/financeiro/a-receber',
    refs,
  });
  const dueToday = {
    key: 'receivables_due_today',
    tone: 'info',
    count: 1,
    title: '1 recebimento vence hoje',
    href: '/financeiro/a-receber',
    refs: ['z'],
  };

  /** O banco de verdade fica de fora: uma linha por aviso, em memória. */
  function makeService(items: unknown[]) {
    const rows = new Map<string, any>();
    const emails = new Map<string, any>();
    const summary = jest.fn(async () => ({
      date: '2026-12-29',
      items,
      attention: 0,
    }));
    const prisma = {
      $transaction: (operations: Promise<unknown>[]) => Promise.all(operations),
      aiNoticeState: {
        findMany: jest.fn(async () => [...rows.values()]),
        upsert: jest.fn(async ({ where, create, update }: any) => {
          const { key } = where.userId_companyId_key;
          const row = rows.has(key)
            ? { ...rows.get(key), ...update }
            : { seenRefs: [], hiddenRefs: [], hiddenUntil: null, ...create };
          rows.set(key, row);
          return row;
        }),
      },
      aiMorningEmail: {
        findUnique: jest.fn(async () => emails.get('user-1') ?? null),
        upsert: jest.fn(async ({ create }: any) => {
          if (!emails.has('user-1')) emails.set('user-1', create);
        }),
        deleteMany: jest.fn(async () => emails.clear()),
      },
    };
    const service = new AiNoticeService(prisma as any, { summary } as any);
    const today = (at = now, current: unknown[] = items) => {
      summary.mockResolvedValue({
        date: '2026-12-29',
        items: current,
        attention: 0,
      });
      return service.today(user, new Set(), at);
    };
    return { service, prisma, today, emails };
  }

  it('o que pede ação chega como novo; o de acompanhar, não', async () => {
    const { today } = makeService([overdue('a', 'b'), dueToday]);

    const result = await today();

    expect(result.items.map((item) => [item.key, item.isNew])).toEqual([
      ['receivables_overdue', true],
      ['receivables_due_today', false],
    ]);
    expect(result.attention).toBe(1);
    expect(result.morningEmail).toBe(false);
  });

  it('visto deixa de ser novo, até entrar outro registro', async () => {
    const { service, today } = makeService([overdue('a', 'b')]);
    await service.mark(
      user,
      'seen',
      [{ key: 'receivables_overdue', refs: ['a', 'b'] }],
      now,
    );

    expect((await today()).items[0].isNew).toBe(false);
    // Um foi pago: nada de novo
    expect((await today(now, [overdue('b')])).items[0].isNew).toBe(false);
    // Outro venceu
    expect((await today(now, [overdue('b', 'c')])).items[0].isNew).toBe(true);
  });

  it('"Resolvido" some, e o registro que chega depois traz o aviso de volta', async () => {
    const { service, today } = makeService([overdue('a', 'b')]);
    await service.mark(
      user,
      'resolved',
      [{ key: 'receivables_overdue', refs: ['a', 'b'] }],
      now,
    );

    const hidden = await today();
    expect(hidden.items).toEqual([]);
    expect(hidden.attention).toBe(0);

    const back = await today(now, [overdue('a', 'b', 'c')]);
    expect(back.items[0]).toEqual(
      expect.objectContaining({ count: 3, isNew: true }),
    );
  });

  it('o resolvido que segue pendente volta depois de 7 dias', async () => {
    const { service, today } = makeService([overdue('a')]);
    await service.mark(
      user,
      'resolved',
      [{ key: 'receivables_overdue', refs: ['a'] }],
      now,
    );

    expect((await today(new Date('2027-01-05T12:59:00Z'))).items).toEqual([]);
    expect((await today(new Date('2027-01-05T13:00:00Z'))).items[0].isNew).toBe(
      true,
    );
  });

  it('o primeiro passo dispensado não volta sozinho', async () => {
    const setup = {
      ...dueToday,
      key: 'setup_fiscal',
      refs: [noticeRef('setup_fiscal')],
    };
    const { service, today } = makeService([setup]);
    await service.mark(
      user,
      'resolved',
      [{ key: 'setup_fiscal', refs: setup.refs }],
      now,
    );

    expect((await today(new Date('2027-06-01T13:00:00Z'))).items).toEqual([]);
  });

  it('"Lembrar amanhã" volta à meia-noite de São Paulo, como novo', async () => {
    const { service, today } = makeService([overdue('a')]);
    // 23h30 do dia 29 em São Paulo já é dia 30 em UTC
    const late = new Date('2026-12-30T02:30:00Z');
    await service.mark(
      user,
      'tomorrow',
      [{ key: 'receivables_overdue', refs: ['a'] }],
      late,
    );

    expect((await today(new Date('2026-12-30T02:59:00Z'))).items).toEqual([]);
    expect((await today(new Date('2026-12-30T03:00:00Z'))).items[0].isNew).toBe(
      true,
    );
  });

  it('"Desfazer" devolve o aviso, já visto', async () => {
    const { service, today } = makeService([overdue('a')]);
    const items = [{ key: 'receivables_overdue' as const, refs: ['a'] }];
    await service.mark(user, 'resolved', items, now);
    await service.mark(user, 'reopen', items, now);

    const result = await today();
    expect(result.items).toHaveLength(1);
    expect(result.items[0].isNew).toBe(false);
  });

  it('só grava na linha da própria pessoa, na empresa da sessão', async () => {
    const { service, prisma } = makeService([]);
    await service.mark(user, 'seen', [{ key: 'setup_clients', refs: ['a'] }]);

    expect(prisma.aiNoticeState.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId_companyId_key: { ...user, key: 'setup_clients' },
        },
      }),
    );
  });

  it('liga o e-mail a partir do próximo dia, e desliga', async () => {
    const { service, emails, today } = makeService([]);

    await service.setMorningEmail(user, true, now);
    expect(emails.get('user-1').lastSentOn).toBe('2026-12-29');
    expect((await today()).morningEmail).toBe(true);

    await service.setMorningEmail(user, false, now);
    expect((await today()).morningEmail).toBe(false);
  });
});
