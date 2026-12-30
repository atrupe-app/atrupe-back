import { readFileSync } from 'fs';
import * as Handlebars from 'handlebars';
import { join } from 'path';
import { AiMorningEmailService } from './ai-morning-email.service';

describe('AiMorningEmailService', () => {
  // Terça-feira, 7h05 em São Paulo
  const now = new Date('2026-12-29T10:05:00Z');
  const env = { ...process.env };

  beforeEach(() => {
    process.env.APP_ENV = 'production';
    process.env.FRONTEND_URL = 'https://app.exemplo.com.br/';
  });
  afterAll(() => {
    process.env = env;
  });

  const notice = (key: string, title: string, detail?: string) => ({
    key,
    title,
    detail,
    tone: 'attention',
    count: 1,
    href: '/financeiro/a-receber',
    refs: ['a'],
    isNew: true,
  });

  function makeService(
    options: { items?: unknown[]; claimed?: number; employee?: unknown } = {},
  ) {
    const prisma = {
      aiMorningEmail: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ userId: 'user-1', companyId: 'company-1' }]),
        updateMany: jest
          .fn()
          .mockResolvedValue({ count: options.claimed ?? 1 }),
      },
      employee: {
        findFirst: jest.fn().mockResolvedValue(
          options.employee === undefined
            ? {
                id: 'employee-1',
                name: 'Ana',
                role: { id: 'role-1', isAdmin: false },
                user: { email: 'ana@exemplo.com.br', name: 'Ana' },
                company: { name: 'Gráfica <Teste>' },
              }
            : options.employee,
        ),
      },
    };
    const ai = {
      access: jest.fn().mockResolvedValue({ features: new Set(['x']) }),
    };
    const notices = {
      today: jest.fn().mockResolvedValue({
        items: options.items ?? [
          notice('receivables_overdue', '2 recebimentos atrasados'),
          notice('setup_clients', 'Cadastre os seus clientes'),
        ],
      }),
    };
    const beta = { assertChannel: jest.fn().mockResolvedValue(undefined) };
    const review = {
      assertNotUnderReview: jest.fn().mockResolvedValue(undefined),
    };
    const mail = { sendEmail: jest.fn().mockResolvedValue(undefined) };
    const service = new AiMorningEmailService(
      prisma as any,
      ai as any,
      notices as any,
      beta as any,
      review as any,
      mail as any,
    );
    return { service, prisma, ai, notices, beta, review, mail };
  }

  it('manda os avisos com o cargo de agora, sem os primeiros passos', async () => {
    const { service, ai, notices, mail } = makeService();

    expect(await service.sendAll(now)).toBe(1);

    const user = {
      userId: 'user-1',
      companyId: 'company-1',
      username: 'ana@exemplo.com.br',
      role: 'role-1',
      isAdmin: false,
      isSystemAdmin: false,
      employeeId: 'employee-1',
    };
    expect(ai.access).toHaveBeenCalledWith(user);
    expect(notices.today).toHaveBeenCalledWith(user, new Set(['x']), now);
    expect(mail.sendEmail).toHaveBeenCalledWith(
      'ana@exemplo.com.br',
      'Resumo de hoje no Atrupe: 1 aviso',
      'ai-morning-summary',
      expect.objectContaining({
        items: [
          {
            title: '2 recebimentos atrasados',
            detail: '',
            url: 'https://app.exemplo.com.br/financeiro/a-receber',
          },
        ],
        panelUrl: 'https://app.exemplo.com.br',
      }),
      [],
    );
  });

  it('procura só quem ainda não recebeu hoje, ativo e sem bloqueio total', async () => {
    const { service, prisma } = makeService();
    await service.sendAll(now);

    expect(prisma.aiMorningEmail.findMany.mock.calls[0][0].where).toEqual({
      OR: [{ lastSentOn: null }, { lastSentOn: { lt: '2026-12-29' } }],
      user: { isActive: true },
      company: { blockLevel: { not: 'FULL' } },
    });
  });

  it('a empresa da outra API não é reservada nem recebe daqui', async () => {
    const { service, prisma, beta, mail } = makeService();
    beta.assertChannel.mockRejectedValue(new Error('WRONG_CHANNEL_BETA'));

    expect(await service.sendAll(now)).toBe(0);
    expect(prisma.aiMorningEmail.updateMany).not.toHaveBeenCalled();
    expect(mail.sendEmail).not.toHaveBeenCalled();
  });

  it('sem conseguir a reserva do dia, outra API já mandou', async () => {
    const { service, mail } = makeService({ claimed: 0 });

    expect(await service.sendAll(now)).toBe(0);
    expect(mail.sendEmail).not.toHaveBeenCalled();
  });

  it('dia sem aviso não tem e-mail, e não tenta de novo', async () => {
    const { service, prisma, mail } = makeService({ items: [] });

    expect(await service.sendAll(now)).toBe(0);
    expect(mail.sendEmail).not.toHaveBeenCalled();
    expect(prisma.aiMorningEmail.updateMany).toHaveBeenCalledTimes(1);
  });

  it('o envio que falhou devolve a reserva, para a próxima hora', async () => {
    const { service, prisma, mail } = makeService();
    mail.sendEmail.mockRejectedValue(new Error('SMTP fora'));

    expect(await service.sendAll(now)).toBe(0);
    expect(prisma.aiMorningEmail.updateMany).toHaveBeenLastCalledWith({
      where: {
        userId: 'user-1',
        companyId: 'company-1',
        lastSentOn: '2026-12-29',
      },
      data: { lastSentOn: null },
    });
  });

  it('quem saiu da empresa não recebe', async () => {
    const { service, ai, mail } = makeService({ employee: null });

    expect(await service.sendAll(now)).toBe(0);
    expect(ai.access).not.toHaveBeenCalled();
    expect(mail.sendEmail).not.toHaveBeenCalled();
  });

  it('o modelo do e-mail monta com o que o serviço manda', async () => {
    const { service, mail } = makeService({
      items: [
        notice('receivables_overdue', '2 recebimentos atrasados'),
        notice('payables_overdue', '1 conta atrasada', 'Vencida há 3 dias.'),
      ],
    });
    await service.sendAll(now);

    const source = readFileSync(
      join(__dirname, '../mail/templates/ai-morning-summary.hbs'),
      'utf8',
    );
    // O mesmo modo do MailModule: um campo que falta derruba o envio
    const html = Handlebars.compile(source, { strict: true })(
      mail.sendEmail.mock.calls[0][3],
    );

    expect(html).toContain('Gráfica &lt;Teste&gt;');
    expect(html).toContain('2 recebimentos atrasados');
    expect(html.match(/class="detail"/g)).toHaveLength(1);
  });
});
