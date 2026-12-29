import { AtendimentoAvisosCron } from './atendimento-avisos.cron';

const CONFIGURED = {
  CHATWOOT_URL: 'http://atendimento-chatwoot:3000',
  CHATWOOT_PLATFORM_TOKEN: 'token',
  SUPPORT_BOT_SECRET: 'segredo',
};

describe('AtendimentoAvisosCron', () => {
  const saved = { ...process.env };
  const make = (remindWaiting: jest.Mock) => {
    const cron = new AtendimentoAvisosCron({ remindWaiting } as any);
    const logger = (cron as any).logger;
    logger.log = jest.fn();
    logger.warn = jest.fn();
    return { cron, logger };
  };

  beforeEach(() => {
    Object.assign(process.env, CONFIGURED);
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  it('confere a cada 5 minutos', () => {
    const metadata = Reflect.getMetadata(
      'SCHEDULE_CRON_OPTIONS',
      AtendimentoAvisosCron.prototype.handleCron,
    );
    expect(metadata).toMatchObject({
      cronTime: '*/5 * * * *',
      name: 'atendimento-avisos',
    });
  });

  it('sem o atendimento configurado neste ambiente, não faz nada', async () => {
    delete process.env.CHATWOOT_PLATFORM_TOKEN;
    const remind = jest.fn();
    await make(remind).cron.handleCron();
    expect(remind).not.toHaveBeenCalled();
  });

  it('registra os lembretes e não derruba a rotina quando o serviço falha', async () => {
    const ok = make(
      jest.fn().mockResolvedValue({ lembrados: 2, encerrados: 1 }),
    );
    await ok.cron.handleCron();
    expect(ok.logger.log).toHaveBeenCalledWith(
      expect.stringContaining('2 conversa(s)'),
    );

    const falha = make(jest.fn().mockRejectedValue(new Error('fora')));
    await expect(falha.cron.handleCron()).resolves.toBeUndefined();
    expect(falha.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('fora'),
    );
    // A trava solta depois da falha: a próxima volta roda.
    await falha.cron.handleCron();
    expect((falha.cron as any).atendimento.remindWaiting).toHaveBeenCalledTimes(
      2,
    );
  });
});
