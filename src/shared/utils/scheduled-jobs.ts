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

/**
 * As rotinas que continuam na API do beta, com as outras desligadas. Só entra
 * aqui a que confere o canal da empresa antes de agir (BetaChannelService) e
 * reserva a vez no banco: cada API cuida das suas empresas, e nada sai em
 * dobro. Sem o e-mail da manhã na lista, a empresa do beta nunca o receberia,
 * porque a API de sempre recusa quem está no beta. O mesmo vale para o
 * "Compensar sozinho na data" (02/01/2027), que pega cada parcela uma vez só.
 */
export const JOBS_KEPT_ON_BETA: readonly string[] = [
  'ai-morning-email',
  'auto-compensate-provisioned',
];

/** Para as rotinas já registradas: cron (menos as de `keep`), intervalos e timeouts. */
export function stopScheduledJobs(
  registry: SchedulerRegistry,
  keep: readonly string[] = [],
): number {
  let stopped = 0;
  registry.getCronJobs().forEach((job, name) => {
    if (keep.includes(name)) return;
    job.stop();
    stopped += 1;
  });
  registry.getIntervals().forEach((name) => registry.deleteInterval(name));
  registry.getTimeouts().forEach((name) => registry.deleteTimeout(name));
  return stopped;
}
