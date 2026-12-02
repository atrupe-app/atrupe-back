import type { SchedulerRegistry } from '@nestjs/schedule';

/**
 * As rotinas agendadas rodam salvo `SCHEDULED_JOBS_ENABLED=false`.
 *
 * A API da versão beta (plano de 02/12/2026) divide o banco com a API de
 * sempre, que já roda as rotinas: renovação das parcelas da assinatura,
 * bloqueio por falta de pagamento, cupons, contingência da NFC-e. Com as duas
 * ligadas, cada rotina rodaria em dobro. Só o valor exato "false" desliga:
 * variável ausente ou com outro valor mantém o comportamento de sempre.
 */
export function scheduledJobsEnabled(
  value: string | undefined | null,
): boolean {
  return (
    String(value ?? '')
      .trim()
      .toLowerCase() !== 'false'
  );
}

/** Para as rotinas já registradas: cron, intervalos e timeouts. */
export function stopScheduledJobs(registry: SchedulerRegistry): number {
  const crons = registry.getCronJobs();
  crons.forEach((job) => job.stop());
  registry.getIntervals().forEach((name) => registry.deleteInterval(name));
  registry.getTimeouts().forEach((name) => registry.deleteTimeout(name));
  return crons.size;
}
