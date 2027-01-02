import { FEE_CATEGORY_MISSING, FEE_SUPPLIER_REQUIRED } from './card-fee';

/**
 * As notas que o sistema escreve nas Observações do título quando a baixa
 * segue a regra do cartão parcelado (Maicol, 01/01/2027): todas as parcelas
 * baixadas de uma vez, e a provisionada que vira paga sozinha na data. O
 * que o sistema faz sozinho precisa estar explicado no próprio título.
 */
const brl = (cents: number) =>
  (cents / 100).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const AUTO_EXPLAINED =
  'e a taxa cadastrada na forma de pagamento sai como despesa. Quem faz isso é a opção "Compensar sozinho na data" da conta.';

const BY_HAND = 'pelo botão Compensar ou pela conciliação';

/** "1", "1 e 2", "1, 2 e 3" */
const listed = (numbers: number[]) =>
  numbers.length <= 1
    ? String(numbers[0] ?? '')
    : `${numbers.slice(0, -1).join(', ')} e ${numbers[numbers.length - 1]}`;

/** Todas as parcelas em aberto do título baixadas de uma vez. */
export function allSettledNote(input: {
  count: number;
  method: string;
  account: string;
  /** dd/MM/aaaa da baixa */
  day: string;
  provisioned: boolean;
  autoCompensate: boolean;
  /** A taxa da operadora lançada na hora, em centavos (conta que compensa) */
  fee?: number;
  /** dd/MM/aaaa em que a opção da conta foi ligada */
  since?: string | null;
  /**
   * As parcelas com data de antes de a opção ser ligada: essas o sistema
   * não compensa sozinho
   */
  notCovered?: number[];
}): string {
  const head = `Baixa de todas as parcelas: as ${input.count} parcelas em aberto foram recebidas juntas em ${input.method}, em ${input.day},`;
  if (!input.provisioned) {
    const fee =
      input.fee && input.fee > 0
        ? ` A taxa da operadora (${brl(input.fee)}) saiu como despesa.`
        : '';
    return `${head} e ficaram Pagas. O valor entrou na conta ${input.account} nessa data.${fee}`;
  }
  const kept = `${head} e ficaram Provisionadas na conta ${input.account}.`;
  if (!input.autoCompensate) {
    return `${kept} Cada parcela vira Paga quando for compensada, ${BY_HAND}.`;
  }
  const older = input.notCovered ?? [];
  if (!older.length) {
    return `${kept} Cada parcela vira Paga sozinha na data do vencimento dela, ${AUTO_EXPLAINED}`;
  }
  const since = `foi ligada em ${input.since} e vale dessa data em diante`;
  if (older.length >= input.count) {
    return `${kept} A opção "Compensar sozinho na data" da conta ${since}: estas parcelas são de antes, e cada uma vira Paga quando for compensada, ${BY_HAND}.`;
  }
  const rest =
    older.length === 1
      ? `a parcela ${older[0]}, que é de antes, vira Paga quando for compensada`
      : `as parcelas ${listed(older)}, que são de antes, viram Pagas quando forem compensadas`;
  return `${kept} Cada parcela vira Paga sozinha na data do vencimento dela, ${AUTO_EXPLAINED} A opção ${since}: ${rest}, ${BY_HAND}.`;
}

/**
 * A baixa de todas as parcelas que parou no meio (outra pessoa baixou uma
 * delas, ou o pedido caiu): as Observações dizem o que entrou e o que ficou
 * em aberto, como na baixa inteira.
 */
export function partlySettledNote(input: {
  /** As parcelas que entraram, na ordem */
  settled: number[];
  /** A parcela em que a baixa parou, com as que vinham depois */
  left: number[];
  method: string;
  account: string;
  /** dd/MM/aaaa da baixa */
  day: string;
  provisioned: boolean;
  /** Por que a baixa parou */
  reason: string;
}): string {
  const one = input.settled.length === 1;
  const received = one
    ? `a parcela ${listed(input.settled)} foi recebida`
    : `as parcelas ${listed(input.settled)} foram recebidas`;
  const state = input.provisioned
    ? one
      ? 'ficou Provisionada'
      : 'ficaram Provisionadas'
    : one
      ? 'ficou Paga'
      : 'ficaram Pagas';
  const reason = input.reason.replace(/\.$/, '');
  const why = reason ? ` (${reason})` : '';
  const open =
    input.left.length === 1
      ? 'Ela continua em aberto.'
      : `As parcelas ${listed(input.left)} continuam em aberto.`;
  return `Baixa de todas as parcelas interrompida: ${received} em ${input.method}, em ${input.day}, e ${state} na conta ${input.account}. A parcela ${input.left[0]} não foi baixada${why}. ${open}`;
}

/**
 * O cartão parcelado recebido no balcão (Maicol, 02/01/2027): o caixa recebe
 * o valor cheio e o título ganha uma parcela por mês.
 */
export function counterCardNote(input: {
  count: number;
  /** O valor recebido no cartão, em centavos */
  amount: number;
  method: string;
  account: string;
  /** dd/MM/aaaa da venda */
  day: string;
  /** Falso na conta da operadora: o valor vai cheio no fechamento do caixa */
  provisioned: boolean;
  autoCompensate: boolean;
}): string {
  const head = `Cartão em ${input.count} parcelas: ${brl(input.amount)} recebidos em ${input.method}, em ${input.day}. O caixa recebeu o valor cheio, e as ${input.count} parcelas, uma a cada vencimento,`;
  if (!input.provisioned) {
    return `${head} ficaram Pagas. O valor vai cheio para a conta ${input.account} no fechamento do caixa e sai dela quando a operadora depositar (liquidação do cartão).`;
  }
  const kept = `${head} ficaram Provisionadas na conta ${input.account}.`;
  return input.autoCompensate
    ? `${kept} Cada parcela vira Paga sozinha na data do vencimento dela, ${AUTO_EXPLAINED}`
    : `${kept} Cada parcela vira Paga quando for compensada, ${BY_HAND}.`;
}

/** Uma parcela provisionada na conta que compensa sozinha na data. */
export const autoProvisionedNote = (input: {
  installmentNumber: number;
  method: string;
  account: string;
}) =>
  `Parcela ${input.installmentNumber} provisionada em ${input.method}, na conta ${input.account}. Ela vira Paga sozinha na data do vencimento, ${AUTO_EXPLAINED}`;

/**
 * A parcela provisionada com data de antes de a opção ser ligada na conta:
 * o sistema não mexe no que é de antes, e ela espera o Compensar.
 */
export const autoNotCoveredNote = (input: {
  installmentNumber: number;
  method: string;
  account: string;
  /** dd/MM/aaaa em que a opção da conta foi ligada */
  since: string;
}) =>
  `Parcela ${input.installmentNumber} provisionada em ${input.method}, na conta ${input.account}. A opção "Compensar sozinho na data" da conta foi ligada em ${input.since} e vale dessa data em diante: esta parcela é de antes, e vira Paga quando for compensada, ${BY_HAND}.`;

/** A parcela que o sistema compensou sozinho. */
export function autoCompensatedNote(input: {
  installmentNumber: number;
  /** dd/MM/aaaa em que ficou paga */
  day: string;
  amount: number;
  account: string;
  fee: number;
}): string {
  const fee =
    input.fee > 0
      ? ` A taxa da operadora (${brl(input.fee)}) saiu como despesa.`
      : '';
  return `Parcela ${input.installmentNumber} compensada sozinha em ${input.day}: ${brl(input.amount)} na conta ${input.account}.${fee}`;
}

/** O começo da nota da parcela que não deu para compensar: vale de marca. */
export const autoSkippedMark = (installmentNumber: number) =>
  `Parcela ${installmentNumber} não foi compensada sozinha`;

/**
 * A parcela que o sistema não conseguiu compensar sozinho, com o motivo e o
 * que fazer. Escrita uma vez só por parcela (`autoSkippedMark`).
 */
export function autoSkippedNote(input: {
  installmentNumber: number;
  method: string;
  reason: string;
}): string {
  const why =
    input.reason === FEE_SUPPLIER_REQUIRED
      ? `a forma de pagamento ${input.method} tem taxa cadastrada, mas não tem o fornecedor que fica com a taxa (a operadora). Cadastre o fornecedor na forma de pagamento`
      : input.reason === FEE_CATEGORY_MISSING
        ? 'o plano de contas não tem a categoria "Tarifa de Cartão de Crédito" (em Despesas Financeiras). Crie a categoria'
        : input.reason.replace(/\.$/, '');
  return `${autoSkippedMark(input.installmentNumber)}: ${why}. Ela continua Provisionada: o sistema tenta de novo no dia seguinte, ou compense pelo botão Compensar.`;
}
