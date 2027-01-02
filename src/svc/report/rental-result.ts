/**
 * O resultado da locação por bem (área 14, LC-7 e §4.8; Maicol, 01/01/2027),
 * sem banco. Dinheiro em centavos.
 *
 *   resultado = recebido no período − custo do patrimônio no período
 *
 * O recebido é o do financeiro, nas datas das parcelas, sem repartir pelos
 * meses da locação. O custo é o do cadastro do patrimônio: a depreciação e
 * os custos dele (aluguel do terreno, energia, manutenção).
 */

const DAY = 86_400_000;

export type Period = { days: number; months: number | null };

/** O custo de um mês no período: mês inteiro cheio; senão, pelos dias. */
export const costInPeriod = (monthly: number, period: Period) =>
  period.months !== null
    ? monthly * period.months
    : Math.round((monthly * period.days) / 30);

/**
 * A parte de um item no que a venda recebeu: o valor dele sobre o total da
 * venda com o frete. A venda só com a locação fica inteira com o painel.
 */
export const receivedShareOf = (
  received: number,
  itemValue: number,
  saleValue: number,
) => (saleValue > 0 ? Math.round((received * itemValue) / saleValue) : 0);

/**
 * Os dias do período em que o bem esteve alugado. Duas locações no mesmo dia
 * (dois anúncios no painel de LED) contam o dia uma vez. Datas sem hora, em
 * UTC, com o primeiro e o último dia dentro.
 */
export function occupiedDaysOf(
  rentals: { start: Date; end: Date }[],
  start: Date,
  end: Date,
) {
  const first = start.getTime();
  const last = end.getTime();
  const spans = rentals
    .map((rental) => [
      Math.max(rental.start.getTime(), first),
      Math.min(rental.end.getTime(), last),
    ])
    .filter(([from, to]) => to >= from)
    .sort((a, b) => a[0] - b[0]);
  let days = 0;
  let next = -Infinity;
  for (const [from, to] of spans) {
    const begin = Math.max(from, next);
    if (to < begin) continue;
    days += Math.round((to - begin) / DAY) + 1;
    next = to + DAY;
  }
  return days;
}

/**
 * A ocupação de referência no período (LC-7): a média mensal do patrimônio,
 * quando ela está em dias do mês. Só no bem único: nas peças iguais a média
 * soma os dias de todas.
 */
export const referenceDaysOf = (
  monthlyProductivity: number | null,
  single: boolean,
  period: Period,
) =>
  single &&
  monthlyProductivity !== null &&
  monthlyProductivity > 0 &&
  monthlyProductivity <= 31
    ? Math.round(
        Math.min(
          period.days,
          period.months !== null
            ? monthlyProductivity * period.months
            : (monthlyProductivity * period.days) / 30,
        ),
      )
    : null;
