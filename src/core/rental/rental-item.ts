import { BadRequestException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  addDays,
  dayOf,
  rentalDaysOf,
  rentalEnd,
  todayOf,
} from './rental-product';

type Db = PrismaClient | Prisma.TransactionClient;

export const RENTAL_TAKEN = 'O período já está reservado';

type RentalProduct = {
  id: string;
  structure: string;
  rentalDays: number | null;
};

/**
 * O que o item do orçamento guarda da locação: o início, o fim calculado
 * pelos dias do período (da variação ou do produto) e os dias como foram
 * vendidos. O pagamento é o do orçamento, sem regra própria (Maicol,
 * 28/11/2026): quem continua renova a locação por novo prazo. O produto que
 * não é de locação limpa os campos.
 */
export async function rentalItemData(
  db: Db,
  product: RentalProduct,
  variationId: string | null | undefined,
  start: Date | string | null | undefined,
) {
  if (product.structure !== 'RENTAL' || !start) {
    return {
      rentalStart: null,
      rentalEnd: null,
      rentalDays: null,
    };
  }
  const variations = variationId
    ? await db.productVariation.findMany({
        where: { id: variationId, productId: product.id },
        select: { id: true, rentalDays: true },
      })
    : [];
  const days = rentalDaysOf({ ...product, variations }, variationId);
  const rentalStart = dayOf(new Date(start));
  if (Number.isNaN(rentalStart.getTime())) {
    throw new BadRequestException('Informe a data de início da locação');
  }
  return {
    rentalStart,
    rentalEnd: rentalEnd(rentalStart, days),
    rentalDays: days,
  };
}

/**
 * Renovar a locação (Maicol, 28/11/2026): novo prazo, igual ao anterior,
 * a partir do dia seguinte ao fim. O pagamento do orçamento novo é definido
 * como em toda venda. O item sem datas não leva nada.
 */
export function renewedRental(item: {
  rentalEnd: Date | null;
  rentalDays: number | null;
}) {
  if (!item.rentalEnd || !item.rentalDays) return {};
  const rentalStart = addDays(item.rentalEnd, 1);
  return {
    rentalStart,
    rentalEnd: rentalEnd(rentalStart, item.rentalDays),
    rentalDays: item.rentalDays,
  };
}

/**
 * Quem segura o bem (LC-8, ajustada em 16/11/2026): o orçamento em
 * Digitação não reserva; o Aguardando reserva até a proposta vencer; o
 * aprovado confirma. `today` é o dia de hoje, sem a hora.
 */
export const holdingQuotations = (
  companyId: string,
  today: Date,
): Prisma.QuotationWhereInput => ({
  companyId,
  isActive: true,
  OR: [
    { status: { in: ['APPROVED', 'PENDING_PAYMENT'] } },
    {
      status: 'DONE',
      OR: [{ dueDate: null }, { dueDate: { gte: endOfBrazilDay(today) } }],
    },
  ],
  // A O.S. cancelada deixa o orçamento aprovado: ela não segura o bem
  NOT: [{ order: { is: { status: 'CANCELED' } } }],
});

/**
 * O instante em que o dia `today` (meia-noite UTC do dia do Brasil) começa
 * em Brasília. A proposta concluída à noite vence no dia do Brasil, não no
 * dia em UTC: `dueDate` guarda a hora.
 */
const endOfBrazilDay = (today: Date) =>
  new Date(today.getTime() + 3 * 60 * 60 * 1000);

const RESERVATION_SELECT = {
  id: true,
  quantity: true,
  rentalStart: true,
  rentalEnd: true,
  variation: { select: { name: true } },
  quotation: {
    select: {
      id: true,
      quotationNumber: true,
      status: true,
      dueDate: true,
      client: { select: { name: true } },
    },
  },
} satisfies Prisma.QuotationProductSelect;

type ReservationRow = Prisma.QuotationProductGetPayload<{
  select: typeof RESERVATION_SELECT;
}>;

const toReservation = (row: ReservationRow) => ({
  id: row.id,
  quotationId: row.quotation.id,
  quotationNumber: row.quotation.quotationNumber,
  client: row.quotation.client?.name ?? null,
  period: row.variation?.name ?? null,
  quantity: row.quantity,
  start: row.rentalStart,
  end: row.rentalEnd,
  // Confirmada pelo aprovado; a do Aguardando vale até a proposta vencer
  confirmed: row.quotation.status !== 'DONE',
  validUntil: row.quotation.status === 'DONE' ? row.quotation.dueDate : null,
});

export type RentalReservation = ReturnType<typeof toReservation>;

/**
 * As locações do produto que seguram o bem e cruzam o período. Sem o
 * período, todas as que ainda não terminaram. `exceptItemId` tira da conta o
 * próprio item que está sendo editado.
 */
export async function rentalReservations(
  db: Db,
  input: {
    companyId: string;
    productId: string;
    start?: Date | null;
    end?: Date | null;
    exceptItemId?: string | null;
    now?: Date;
  },
): Promise<RentalReservation[]> {
  const today = todayOf(input.now ?? new Date());
  const rows = await db.quotationProduct.findMany({
    where: {
      productId: input.productId,
      ...(input.exceptItemId && { id: { not: input.exceptItemId } }),
      rentalStart: { not: null, ...(input.end && { lte: input.end }) },
      rentalEnd: { gte: input.start ?? today },
      quotation: holdingQuotations(input.companyId, today),
    },
    select: RESERVATION_SELECT,
    orderBy: { rentalStart: 'asc' },
  });
  return rows.map(toReservation);
}

const formatDay = (date: Date | null) =>
  date
    ? `${String(date.getUTCDate()).padStart(2, '0')}/${String(
        date.getUTCMonth() + 1,
      ).padStart(2, '0')}/${date.getUTCFullYear()}`
    : '';

/**
 * O bem único não aluga o mesmo período duas vezes (LITE): o item `itemId`
 * do orçamento `quotationId`, com o período `start`..`end`, recusa quando
 * outro item do mesmo orçamento ou outra venda que segura o bem cruza o
 * período. Vale antes de gravar a edição do item já concluído ou aprovado.
 */
export async function assertPeriodFree(
  db: Db,
  input: {
    companyId: string;
    quotationId: string;
    itemId?: string | null;
    productId: string;
    productName?: string | null;
    start: Date;
    end: Date;
    now?: Date;
  },
) {
  const twin = await db.quotationProduct.findFirst({
    where: {
      quotationId: input.quotationId,
      productId: input.productId,
      ...(input.itemId && { id: { not: input.itemId } }),
      rentalStart: { not: null, lte: input.end },
      rentalEnd: { gte: input.start },
    },
    select: { id: true },
  });
  if (twin) {
    throw new BadRequestException(
      `${RENTAL_TAKEN}: ${input.productName ?? ''} aparece duas vezes neste orçamento no mesmo período.`,
    );
  }
  const taken = (
    await rentalReservations(db, {
      companyId: input.companyId,
      productId: input.productId,
      start: input.start,
      end: input.end,
      exceptItemId: input.itemId,
      now: input.now,
    })
  ).filter((reservation) => reservation.quotationId !== input.quotationId);
  if (taken.length) {
    const first = taken[0];
    throw new BadRequestException(
      `${RENTAL_TAKEN}: ${input.productName ?? ''} está ${
        first.confirmed ? 'locado' : 'reservado'
      } de ${formatDay(first.start)} a ${formatDay(first.end)}, no orçamento ${
        first.quotationNumber ?? ''
      }${first.client ? ` (${first.client})` : ''}.`,
    );
  }
}

const SINGLE_RENTAL_WHERE = {
  product: { structure: 'RENTAL', rentalSingle: true },
} satisfies Prisma.QuotationProductWhereInput;

/**
 * Trava, até o fim da transação, os bens únicos do orçamento: duas
 * aprovações (ou conclusões) ao mesmo tempo com o mesmo bem esperam uma a
 * outra, e a segunda já vê a primeira gravada. Em ordem, para não travar em
 * círculo.
 */
export async function lockRentalProducts(
  tx: Prisma.TransactionClient,
  quotationId: string,
) {
  const rows = await tx.quotationProduct.findMany({
    where: { quotationId, ...SINGLE_RENTAL_WHERE },
    select: { productId: true },
  });
  const ids = [
    ...new Set(rows.map((row) => row.productId).filter(Boolean)),
  ].sort() as string[];
  for (const id of ids) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`rental:${id}`}))`;
  }
}

/**
 * O bem único não aluga o mesmo período duas vezes (LITE): confere os itens
 * de locação do orçamento antes de ele ir para o cliente e antes de ser
 * aprovado. Dois itens do mesmo orçamento com o mesmo bem no mesmo período
 * também recusam. O bem único sem o início não reserva nada: recusa, para
 * não ser alugado duas vezes.
 */
export async function assertRentalFree(
  db: Db,
  quotationId: string,
  now = new Date(),
) {
  const items = await db.quotationProduct.findMany({
    where: { quotationId, ...SINGLE_RENTAL_WHERE },
    select: {
      id: true,
      productId: true,
      rentalStart: true,
      rentalEnd: true,
      product: { select: { name: true } },
      quotation: { select: { companyId: true } },
    },
  });
  for (const item of items) {
    if (!item.productId) continue;
    if (!item.rentalStart || !item.rentalEnd) {
      throw new BadRequestException(
        `Informe o início da locação de ${item.product?.name ?? 'o item'}: o bem único só é reservado com o período.`,
      );
    }
    await assertPeriodFree(db, {
      companyId: item.quotation.companyId,
      quotationId,
      itemId: item.id,
      productId: item.productId,
      productName: item.product?.name,
      start: item.rentalStart,
      end: item.rentalEnd,
      now,
    });
  }
}

/** Avisa com esta antecedência que a locação vai vencer. */
export const RENEWAL_WARNING_DAYS = 15;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * As locações em andamento (Maicol, 28/11/2026): as vendas aprovadas com
 * item de locação que ainda não terminou, das que vencem primeiro às que
 * vencem depois. A locação termina sozinha na data do fim e sai da lista;
 * não há "concluir". `sellerId` limita às vendas do vendedor que não vê as
 * dos outros.
 */
export async function ongoingRentals(
  db: Db,
  input: { companyId: string; sellerId?: string; now?: Date },
) {
  const today = todayOf(input.now ?? new Date());
  const rows = await db.quotationProduct.findMany({
    where: {
      rentalStart: { not: null },
      rentalEnd: { gte: today },
      product: { structure: 'RENTAL' },
      quotation: {
        companyId: input.companyId,
        isActive: true,
        status: 'APPROVED',
        ...(input.sellerId && { sellerId: input.sellerId }),
        // A O.S. cancelada não está em andamento
        NOT: [{ order: { is: { status: 'CANCELED' } } }],
      },
    },
    select: {
      id: true,
      quantity: true,
      description: true,
      rentalStart: true,
      rentalEnd: true,
      rentalDays: true,
      imageUrl: true,
      product: { select: { name: true, imageUrl: true } },
      variation: { select: { name: true } },
      quotation: {
        select: {
          id: true,
          quotationNumber: true,
          client: { select: { name: true } },
          seller: { select: { name: true } },
          order: { select: { id: true } },
        },
      },
    },
    orderBy: { rentalEnd: 'asc' },
  });
  return rows.map((row) => {
    const end = row.rentalEnd as Date;
    const start = row.rentalStart as Date;
    // Dias que faltam, contando hoje
    const daysLeft = Math.round((end.getTime() - today.getTime()) / DAY_MS) + 1;
    const started = start <= today;
    return {
      id: row.id,
      name: row.description || row.product?.name || 'Locação',
      // A imagem do item no orçamento ou, sem ela, a do produto
      imageUrl: row.imageUrl || row.product?.imageUrl || null,
      period: row.variation?.name ?? null,
      quantity: row.quantity,
      client: row.quotation.client?.name ?? null,
      seller: row.quotation.seller?.name ?? null,
      quotationId: row.quotation.id,
      quotationNumber: row.quotation.quotationNumber,
      orderId: row.quotation.order?.id ?? null,
      start,
      end,
      days: row.rentalDays,
      daysLeft,
      started,
      expiring: started && daysLeft <= RENEWAL_WARNING_DAYS,
    };
  });
}
