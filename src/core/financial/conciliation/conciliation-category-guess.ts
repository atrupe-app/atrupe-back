/**
 * A categoria provável pelo texto do banco ou da fatura (CX-7.9): só para a
 * despesa que a empresa ainda não classificou. É sugestão, a pessoa confere;
 * depois de lançada, vale a categoria lembrada.
 *
 * Cada regra aponta para o começo do nome de uma categoria do plano de contas
 * padrão. A empresa que renomeou ou apagou a categoria fica sem a sugestão.
 */
const RULES: [RegExp, string][] = [
  // Anúncio vem antes de sistema: "google ads" não é "google"
  [
    /\b(google ?ads|adwords|facebk|facebook|meta ?ads|instagram|tiktok ?ads|linkedin ?ads)\b/,
    'marketing',
  ],
  [
    /\b(pedagio|sem ?parar|conectcar|veloe|autopista|ecovias|ecorodovias|arteris|ccr)\b/,
    'pedagio',
  ],
  [/\b(estacionamento|estapar|parking|zona azul)\b/, 'estacionamento'],
  [/\b(lava ?jato|lava ?rapido|lavacao)\b/, 'lavacao'],
  [/\b(pneus?|borracharia)\b/, 'pneus'],
  [
    /\b(auto ?posto|posto|combustiveis|combustivel|shell|ipiranga|petrobras)\b/,
    'combustivel',
  ],
  [
    /\b(google|microsoft|msft|adobe|openai|chatgpt|anthropic|claude|canva|aws|amazon web|dropbox|zoom|github|notion|figma|hostinger|hostgator|godaddy|locaweb|registro br|cloudflare|digitalocean)\b/,
    'sistemas',
  ],
  [/\b(vivo|claro|tim|telefonica)\b/, 'telefone'],
  [
    /\b(uber|99 ?app|99 ?pop|latam|gol linhas|azul linhas|hotel|hoteis|pousada|booking|airbnb|decolar|localiza|movida|unidas)\b/,
    'despesas de viagem',
  ],
  [
    /\b(restaurante|lanchonete|padaria|panificadora|pizzaria|churrascaria|hamburgueria|burger|ifood|cafeteria)\b/,
    'alimentacao',
  ],
  [/\b(papelaria|kalunga)\b/, 'material de escritorio'],
  [/\b(anuidade|tarifa)\b/, 'tarifas bancarias'],
  [/\b(juros|encargos|mora)\b/, 'juros pagos'],
  [/\biof\b/, 'iof'],
];

/** Minúsculas, sem acento e sem pontuação: o texto e o nome da categoria. */
export const plain = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** O começo do nome da categoria provável, ou nulo sem palpite. */
export const guessCategory = (memo: string): string | null => {
  // Só o nome da loja: o resto do texto da fatura ("cartão final…") não conta
  const store = plain(memo.split('·')[0]);
  return RULES.find(([pattern]) => pattern.test(store))?.[1] ?? null;
};
