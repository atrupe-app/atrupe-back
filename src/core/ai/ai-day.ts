const DAY_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
});

/** O dia de São Paulo, como "2026-12-29". */
export const saoPauloDay = (now: Date) => DAY_FORMAT.format(now);

/**
 * A meia-noite de São Paulo que abre o dia seguinte. O Brasil não tem horário
 * de verão desde 2019: a diferença é sempre de 3 horas.
 */
export const nextSaoPauloMidnight = (now: Date) =>
  new Date(
    new Date(`${saoPauloDay(now)}T03:00:00.000Z`).getTime() +
      24 * 60 * 60 * 1000,
  );
