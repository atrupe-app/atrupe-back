import { matchScore, normalizeText } from '../../ai/ai-text-match';

/**
 * O nome que vem no extrato (área 11 §8.4, AC-1 e AC-2; Maicol, 28/11/2026).
 * O valor e a data continuam mandando: o nome só desempata quando dois
 * títulos têm o mesmo valor. Vale primeiro a memória (o texto do banco que
 * a empresa já conciliou com aquele cliente ou fornecedor) e depois o nome
 * parecido com o do cliente ou fornecedor do título.
 */

/** O texto do banco sem o que muda a cada vez: números, datas, pontuação. */
export const memoKey = (memo: string) =>
  normalizeText(memo)
    .replace(/[0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);

// As palavras do banco, que aparecem em qualquer extrato: "Pix - Recebido"
// não diz quem pagou e não pode virar memória
const BANK_WORDS = new Set([
  'pix',
  'ted',
  'doc',
  'tef',
  'recebido',
  'recebida',
  'enviado',
  'enviada',
  'transf',
  'transferencia',
  'pagamento',
  'pagto',
  'pgto',
  'boleto',
  'deposito',
  'tarifa',
  'credito',
  'debito',
  'outra',
  'outros',
  'conta',
  'banco',
  'cobranca',
  'liquidacao',
  'titulo',
  'compra',
  'cartao',
  'saque',
  'estorno',
  'qrcode',
  'qr',
  'code',
  'via',
  'para',
  'from',
  'dest',
  'rem',
  'cpf',
  'cnpj',
]);

/**
 * A chave só serve com alguma palavra de verdade: "pix" sozinho, ou só as
 * palavras do banco, não diz nada.
 */
export const usefulMemoKey = (memo: string) => {
  const key = memoKey(memo);
  const words = key.split(' ').filter((word) => word.length >= 3);
  const ownWords = words.filter((word) => !BANK_WORDS.has(word));
  return words.length >= 2 && ownWords.length >= 1 ? key : null;
};

export type NamedCandidate = {
  /** client:<id> ou supplier:<id>; nulo no lançamento sem pessoa */
  party: string | null;
  partyName: string | null;
};

/** Quanto do nome do cliente ou fornecedor aparece no texto do banco. */
export const nameScore = (memo: string, partyName: string | null) =>
  partyName && memo ? matchScore(partyName, { name: memo }) : 0;

const NAME_MATCH = 0.45;

/**
 * Põe na frente o título da pessoa lembrada, depois o de nome parecido; no
 * empate, o mais perto da data (a ordem que já vinha).
 */
export function rankByName<T extends { candidate: NamedCandidate }>(
  memo: string,
  options: T[],
  remembered: string | null,
): (T & { reason: 'MEMORY' | 'NAME' | null })[] {
  return options
    .map((option, index) => {
      const fromMemory = !!remembered && option.candidate.party === remembered;
      const score = nameScore(memo, option.candidate.partyName);
      return {
        ...option,
        index,
        weight: fromMemory ? 2 : score >= NAME_MATCH ? 1 + score / 10 : 0,
        reason: fromMemory
          ? ('MEMORY' as const)
          : score >= NAME_MATCH
            ? ('NAME' as const)
            : null,
      };
    })
    .sort((a, b) => b.weight - a.weight || a.index - b.index)
    .map(({ index: _index, weight: _weight, ...rest }) => rest as never);
}
