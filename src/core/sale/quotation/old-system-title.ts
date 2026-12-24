import { Prisma } from '@prisma/client';

type Db = Pick<
  Prisma.TransactionClient,
  'quotation' | 'receivable' | 'saleSeries'
>;

type Series = { code: string } | null;

/**
 * A série como aparece no título: "Venda 785-V1 - FACHADA". "LEG-V1" é a V1 de
 * lá, na empresa que já tinha documentos aqui.
 */
const inTitle = (series: Series) =>
  `-${series?.code.replace(/^LEG-?/, '') ?? ''} - `;

/**
 * Os títulos com que a O.S. já veio cobrada do sistema antigo (24/12/2026).
 *
 * A O.S. que veio aprovada de lá tem a cobrança no financeiro importado, num
 * título que a carga não liga à venda. Sem olhar esse título, reprocessar ou
 * faturar cobrava de novo, até a venda já paga.
 *
 * O que liga os dois é o número da venda no começo da referência do título, que
 * nenhuma tela muda. O título já ligado à venda, como o das ordens importadas
 * por planilha, também conta. O cliente fica fora: em várias contas o título
 * veio com outro.
 *
 * Lista vazia não garante que a venda ficou sem cobrança lá: a carga deixa de
 * fora a conta cancelada e, na empresa que já usava o Atrupe, os lançamentos
 * recentes.
 */
export async function oldSystemTitleIds(
  prisma: Db,
  quotationId: string,
): Promise<string[]> {
  const sale = await prisma.quotation.findUnique({
    where: { id: quotationId },
    select: {
      companyId: true,
      quotationNumber: true,
      series: { select: { code: true } },
      order: { select: { isImported: true } },
    },
  });
  // O orçamento importado em aberto e aprovado aqui é cobrado aqui
  if (!sale?.order?.isImported) return [];

  const { companyId, series } = sale;
  const number = `Venda ${sale.quotationNumber}`;
  const titles = await prisma.receivable.findMany({
    where: {
      companyId,
      isImported: true,
      OR: [
        { quotationId },
        { quotationId: null, reference: { startsWith: `${number}-` } },
      ],
    },
    select: { id: true, quotationId: true, reference: true },
  });

  // O mesmo número pode existir em duas séries: vale o título da desta venda
  const isOf = (title: { reference: string | null }, of: Series) =>
    title.reference?.startsWith(number + inTitle(of));
  const own = titles.filter(
    (title) => title.quotationId || isOf(title, series),
  );
  if (own.length || !titles.length) return own.map((title) => title.id);

  // O título com o nome de outra série só serve se a desta venda mudou de nome
  // aqui. Se algum título traz o nome dela, não mudou: a venda não tem título
  const sameName = await prisma.receivable.findFirst({
    where: {
      companyId,
      isImported: true,
      reference: { contains: inTitle(series) },
    },
    select: { id: true },
  });
  if (sameName) return [];

  // Mudou: vale o que não traz o nome de uma série que também veio de lá
  const others = await prisma.saleSeries.findMany({
    where: {
      companyId,
      // Com a empresa também aqui, não passa pelas vendas de todas
      quotation: { some: { companyId, order: { isImported: true } } },
    },
    select: { code: true },
  });
  return titles
    .filter((title) => !others.some((other) => isOf(title, other)))
    .map((title) => title.id);
}

/** A O.S. que já veio cobrada do sistema antigo: aqui não se cobra de novo. */
export async function billedInOldSystem(
  prisma: Db,
  quotationId: string,
): Promise<boolean> {
  return (await oldSystemTitleIds(prisma, quotationId)).length > 0;
}
