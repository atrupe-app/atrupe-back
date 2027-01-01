/**
 * Dinheiro gravado é centavo inteiro (01/01/2027). O preço por m², o desconto
 * em % e a comissão em % dão fração de centavo (R$ 91,354437). Gravada, a
 * fração fazia a soma das linhas diferir do total em 1 centavo, e a baixa
 * pelo mesmo valor que a tela mostra acusava uma diferença de R$ 0,004.
 *
 * O preço por unidade pode ter fração (R$ 0,008537 por mm²); o total de uma
 * linha, de um item, de uma venda ou de uma parcela, não.
 */
export const wholeCents = (value: number | null | undefined): number =>
  Math.round(value || 0);

/** O mesmo, sem mexer no campo que não veio (nulo ou indefinido). */
export const wholeCentsOrSame = <T extends number | null | undefined>(
  value: T,
): T =>
  (value === null || value === undefined ? value : Math.round(value)) as T;

/**
 * As parcelas em centavos inteiros, fechando com `total` (sem ele, com a soma
 * delas): cada uma é arredondada e a diferença fica na última. R$ 100,00 em
 * 3 vezes saem 33,33 + 33,33 + 33,34.
 */
export function wholeInstallments(values: number[], total?: number): number[] {
  if (!values.length) return [];
  const target = wholeCents(
    total ?? values.reduce((sum, value) => sum + (value || 0), 0),
  );
  const rounded = values.map(wholeCents);
  const difference = target - rounded.reduce((sum, value) => sum + value, 0);
  rounded[rounded.length - 1] += difference;
  return rounded;
}
