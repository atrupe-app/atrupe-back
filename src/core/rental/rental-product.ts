/**
 * O produto de locação (área 14 do openspec). Sem regra de preço própria: o
 * produto tem um período (dias) e um valor; com variações, cada variação é
 * um período (Diária, Bissemana, Mês), como P, M e G.
 */

export type RentalSpot = {
  address: string;
  face: string;
  lit: boolean;
  artSize: string;
};

const text = (value: unknown) =>
  typeof value === 'string' ? value.trim() : '';

/** O ponto gravado, sempre com os quatro campos; vazio vira nulo. */
export function parseSpot(value: unknown): RentalSpot | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const spot = {
    address: text(raw.address),
    face: text(raw.face),
    lit: raw.lit === true,
    artSize: text(raw.artSize),
  };
  return spot.address || spot.face || spot.artSize || spot.lit ? spot : null;
}

type RentalSource = {
  rentalDays: number | null;
  variations?: { id: string; rentalDays: number | null }[];
};

/**
 * Os dias do período vendido: os da variação escolhida; sem variação, os do
 * produto. O que não foi informado vale 1 dia (a diária).
 */
export function rentalDaysOf(
  product: RentalSource,
  variationId?: string | null,
) {
  const variation = variationId
    ? product.variations?.find((item) => item.id === variationId)
    : undefined;
  const days = variation ? variation.rentalDays : product.rentalDays;
  return days && days > 0 ? days : 1;
}

const DAY = 24 * 60 * 60 * 1000;

/** O dia, sem a hora, em UTC: a locação conta dias inteiros. */
export const dayOf = (date: Date) =>
  new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );

/**
 * O dia de hoje no Brasil, sem a hora. Pelo relógio em UTC, a locação que
 * termina hoje sairia da lista às 21h, três horas antes de o dia acabar.
 */
export const todayOf = (now: Date = new Date()) => {
  const [year, month, day] = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .format(now)
    .split('-')
    .map(Number);
  return new Date(Date.UTC(year, month - 1, day));
};

export const addDays = (date: Date, days: number) =>
  new Date(dayOf(date).getTime() + days * DAY);

/**
 * O fim da locação: o dia de início e o de fim contam. A bissemana que
 * começa em 01/12 termina em 14/12. A quantidade do item é a quantidade
 * comum (1 outdoor, 14 peças): não estica o período.
 */
export const rentalEnd = (start: Date, days: number) =>
  addDays(start, Math.max(days, 1) - 1);
