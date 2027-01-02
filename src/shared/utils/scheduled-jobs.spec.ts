import { readFileSync } from 'fs';
import { join } from 'path';
import {
  JOBS_KEPT_ON_BETA,
  scheduledJobsEnabled,
  stopScheduledJobs,
} from './scheduled-jobs';

describe('scheduledJobsEnabled', () => {
  it.each([
    [undefined, true],
    [null, true],
    ['', true],
    ['true', true],
    ['qualquer', true],
    ['false', false],
    [' FALSE ', false],
  ])('%p → %p', (value, expected) => {
    expect(scheduledJobsEnabled(value as string | undefined)).toBe(expected);
  });
});

describe('stopScheduledJobs', () => {
  it('para os cron e apaga intervalos e timeouts', () => {
    const cobranca = { stop: jest.fn() };
    const bloqueio = { stop: jest.fn() };
    const registry = {
      getCronJobs: () =>
        new Map([
          ['cobranca', cobranca],
          ['bloqueio', bloqueio],
        ]),
      getIntervals: () => ['intervalo'],
      getTimeouts: () => ['timeout'],
      deleteInterval: jest.fn(),
      deleteTimeout: jest.fn(),
    };

    expect(stopScheduledJobs(registry as any)).toBe(2);
    expect(cobranca.stop).toHaveBeenCalled();
    expect(bloqueio.stop).toHaveBeenCalled();
    expect(registry.deleteInterval).toHaveBeenCalledWith('intervalo');
    expect(registry.deleteTimeout).toHaveBeenCalledWith('timeout');
  });
});

describe('as rotinas que continuam no beta', () => {
  it('a rotina da lista segue ligada, e a conta é só das paradas', () => {
    const resumo = { stop: jest.fn() };
    const compensar = { stop: jest.fn() };
    const cobranca = { stop: jest.fn() };
    const registry = {
      getCronJobs: () =>
        new Map([
          ['ai-morning-email', resumo],
          ['auto-compensate-provisioned', compensar],
          ['cobranca', cobranca],
        ]),
      getIntervals: () => [],
      getTimeouts: () => [],
      deleteInterval: jest.fn(),
      deleteTimeout: jest.fn(),
    };

    expect(stopScheduledJobs(registry as any, JOBS_KEPT_ON_BETA)).toBe(1);
    expect(resumo.stop).not.toHaveBeenCalled();
    expect(compensar.stop).not.toHaveBeenCalled();
    expect(cobranca.stop).toHaveBeenCalled();
  });

  // Cada uma confere o canal da empresa e reserva a vez no banco
  const kept: Record<string, string> = {
    'ai-morning-email': '../../core/ai/ai-morning-email.service.ts',
    'auto-compensate-provisioned':
      '../../core/financial/receivable/auto-compensate.service.ts',
  };

  it('só o e-mail da manhã e o compensar sozinho na data', () => {
    expect([...JOBS_KEPT_ON_BETA]).toEqual(Object.keys(kept));
  });

  it.each(Object.entries(kept))(
    '%s confere o canal da empresa antes de agir',
    (name, file) => {
      const source = readFileSync(join(__dirname, file), 'utf8');
      // O nome é o elo entre a lista e a rotina: trocado lá, ela pararia aqui
      expect(source).toContain(`name: '${name}'`);
      expect(source).toContain('betaChannel.assertChannel(companyId)');
    },
  );
});
