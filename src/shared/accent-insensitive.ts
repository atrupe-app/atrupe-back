import { Prisma } from '@prisma/client';

/**
 * Busca sem diferenciar acento (21/12/2026): "Ag" encontra "Água" e "grafica"
 * encontra "Gráfica". O `contains` do Prisma ignora maiúsculas, mas não
 * acentos, e a extensão `unaccent` do banco pede permissão que nem todo
 * ambiente dá; aqui a comparação tira os acentos dos dois lados com
 * `translate`, que todo PostgreSQL tem.
 */
const ACCENTED = 'áàâãäéèêëíìîïóòôõöúùûüçñ';
const PLAIN = 'aaaaaeeeeiiiiooooouuuucn';

/** O texto em minúsculas e sem acento, como a comparação do banco faz. */
export const withoutAccents = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/** O trecho para o LIKE, com os curingas do próprio texto escapados. */
export const likePattern = (text: string) =>
  `%${withoutAccents(text.trim()).replace(/[\\%_]/g, '\\$&')}%`;

/** A coluna em minúsculas e sem acento, para comparar com `likePattern`. */
export const plainColumn = (column: string) =>
  Prisma.sql`translate(lower(coalesce(${Prisma.raw(`"${column}"`)}, '')), ${ACCENTED}, ${PLAIN})`;

/** A busca só precisa do caminho sem acento quando o texto tem letra. */
export const hasLetters = (text: string) => /\p{L}/u.test(text);
