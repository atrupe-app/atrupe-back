import { Prisma } from '@prisma/client';

type Db = Pick<Prisma.TransactionClient, 'quotation' | 'receivable'>;

/**
 * Os títulos com que a O.S. já veio cobrada do sistema antigo (24/12/2026).
 *
 * A O.S. que veio aprovada de lá tem a cobrança no financeiro importado, num
 * título que a carga não liga à venda. Sem olhar esse título, reprocessar ou
 * faturar cobrava de novo, até a venda já paga.
 *
 * O que liga os dois é o número da venda no começo do texto do título
 * ("Venda 785-V1 - FACHADA [643]"). Ele vem na descrição, que o financeiro
 * deixa editar, e na referência, que nenhuma tela muda. O título já ligado à
 * venda, como o das ordens importadas por planilha, também conta. O cliente
 * fica fora: em várias contas o título veio com outro.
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

  const prefix = `Venda ${sale.quotationNumber}-`;
  const titles = await prisma.receivable.findMany({
    where: {
      companyId: sale.companyId,
      isImported: true,
      OR: [
        { quotationId },
        { quotationId: null, description: { startsWith: prefix } },
        { quotationId: null, reference: { startsWith: prefix } },
      ],
    },
    select: {
      id: true,
      quotationId: true,
      description: true,
      reference: true,
    },
  });
  if (!titles.length) return [];

  // O mesmo número pode existir em duas séries: vale o título da série desta
  // venda. "LEG-V1" é a V1 de lá, na empresa que já tinha documentos aqui
  const isOf = (
    title: { description: string | null; reference: string | null },
    series: { code: string } | null,
  ) => {
    const name = `${prefix}${series?.code.replace(/^LEG-?/, '') ?? ''} `;
    return (
      title.description?.startsWith(name) || title.reference?.startsWith(name)
    );
  };
  const own = titles.filter(
    (title) => title.quotationId || isOf(title, sale.series),
  );
  if (own.length) return own.map((title) => title.id);

  // A série pode ter mudado de nome aqui: sem o título com o nome dela, vale
  // o que não for de outra venda de mesmo número
  const others = await prisma.quotation.findMany({
    where: {
      companyId: sale.companyId,
      quotationNumber: sale.quotationNumber,
      id: { not: quotationId },
      order: { isImported: true },
    },
    select: { series: { select: { code: true } } },
  });
  return titles
    .filter((title) => !others.some(({ series }) => isOf(title, series)))
    .map((title) => title.id);
}

/** A O.S. que já veio cobrada do sistema antigo: aqui não se cobra de novo. */
export async function billedInOldSystem(
  prisma: Db,
  quotationId: string,
): Promise<boolean> {
  return (await oldSystemTitleIds(prisma, quotationId)).length > 0;
}
