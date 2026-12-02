import { scheduledJobsEnabled, stopScheduledJobs } from './scheduled-jobs';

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
