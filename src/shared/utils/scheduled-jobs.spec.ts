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
    const cobranca = { stop: jest.fn() };
    const registry = {
      getCronJobs: () =>
        new Map([
          ['ai-morning-email', resumo],
          ['cobranca', cobranca],
        ]),
      getIntervals: () => [],
      getTimeouts: () => [],
      deleteInterval: jest.fn(),
      deleteTimeout: jest.fn(),
    };

    expect(stopScheduledJobs(registry as any, JOBS_KEPT_ON_BETA)).toBe(1);
    expect(resumo.stop).not.toHaveBeenCalled();
    expect(cobranca.stop).toHaveBeenCalled();
  });

  it('só o e-mail da manhã, que confere o canal e reserva o dia', () => {
    expect(JOBS_KEPT_ON_BETA).toEqual(['ai-morning-email']);
    const source = readFileSync(
      join(__dirname, '../../core/ai/ai-morning-email.service.ts'),
      'utf8',
    );
    // O nome é o elo entre a lista e a rotina: trocado lá, ela pararia aqui
    expect(source).toContain("name: 'ai-morning-email'");
    expect(source).toContain('betaChannel.assertChannel(companyId)');
  });
});
