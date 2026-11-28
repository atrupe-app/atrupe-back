import { addDays, dayOf } from './rental-product';
import { MONTHLY_FROM_DAYS } from './rental-item';

/**
 * A cobrança mensal da locação longa (LC-12; aprovada pelo Maicol em
 * 28/11/2026): uma parcela a cada 30 dias de locação, com a parte do valor
 * daquele trecho e o vencimento no início dele. Só a locação marcada para
 * cobrar todo mês vai em parcelas; os outros itens do orçamento (a impressão
 * da lona, a instalação, o frete, a locação curta) vão na entrada.
 * Valores em centavos.
 */

export type BillingItem = {
  id: string;
  name: string;
  /** O valor do item no orçamento, com o desconto dele */
  value: number;
  rentalStart: Date | null;
  rentalDays: number | null;
  rentalMonthly: boolean;
};

export type RentalInstallment = {
  itemId: string;
  name: string;
  number: number;
  of: number;
  from: Date;
  to: Date;
  dueDate: Date;
  amount: number;
};

export type RentalPlan = {
  /** O que não é locação mensal: vai na entrada */
  downPayment: number;
  installments: RentalInstallment[];
  total: number;
};

const isMonthly = (item: BillingItem) =>
  item.rentalMonthly &&
  !!item.rentalStart &&
  (item.rentalDays ?? 0) > MONTHLY_FROM_DAYS;

/** As parcelas de um item: a última leva a sobra do arredondamento. */
export function itemInstallments(
  item: BillingItem,
  amount: number,
): RentalInstallment[] {
  if (!isMonthly(item)) return [];
  const days = item.rentalDays as number;
  const start = dayOf(item.rentalStart as Date);
  const count = Math.ceil(days / 30);
  const list: RentalInstallment[] = [];
  let left = amount;
  for (let index = 0; index < count; index += 1) {
    const offset = index * 30;
    const block = Math.min(30, days - offset);
    const from = addDays(start, offset);
    const value =
      index === count - 1 ? left : Math.round((amount * block) / days);
    left -= value;
    list.push({
      itemId: item.id,
      name: item.name,
      number: index + 1,
      of: count,
      from,
      to: addDays(from, block - 1),
      dueDate: from,
      amount: value,
    });
  }
  return list;
}

/**
 * O plano do orçamento. `total` é o que o cliente paga (itens, frete,
 * desconto e comissão já na conta): cada item leva a sua parte dele, na
 * proporção do valor do item. Nulo quando nenhuma locação cobra todo mês.
 */
export function rentalPlan(
  items: BillingItem[],
  total: number,
): RentalPlan | null {
  const monthly = items.filter(isMonthly);
  const sum = items.reduce((acc, item) => acc + item.value, 0);
  if (!monthly.length || sum <= 0 || total <= 0) return null;
  const installments = monthly.flatMap((item) =>
    itemInstallments(item, Math.round((total * item.value) / sum)),
  );
  const inInstallments = installments.reduce(
    (acc, installment) => acc + installment.amount,
    0,
  );
  return {
    downPayment: Math.max(total - inInstallments, 0),
    installments: installments.sort(
      (a, b) => a.dueDate.getTime() - b.dueDate.getTime(),
    ),
    total,
  };
}
