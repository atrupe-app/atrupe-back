import { Injectable } from '@nestjs/common';
import { saleCompanyWhere } from '../../core/financial/utils/installment-list-filter';
import { PrismaService } from 'nestjs-prisma';
import { PaymentStatus, Prisma } from '@prisma/client';
import { ReportMenuDto } from './dto/menu.dto';
import {
  SalesReportFilterDto,
  SalesReportSummaryResponse,
  SalesEvolutionDataPoint,
  SalesEvolutionResponse,
  ApprovedRejectedDataPoint,
  OriginChartDataPoint,
  TopProductItem,
  TopClientItem,
  SalesTableDataResponse,
  SaleRecordItem,
  SalesClientGroup,
  SalesSellerGroup,
  SalePhase,
} from './dto/sales-report.dto';
import {
  ProductSoldItem,
  ProductsSoldResponse,
} from './dto/products-report.dto';
import {
  FinancialReportFilterDto,
  AdvancedFinancialReportFilterDto,
} from './dto/financial-report.dto';
import { CashFlowReportFilterDto } from './dto/cash-flow-report.dto';
import { DfcReportFilterDto } from './dto/dfc-report.dto';
import { CommissionReportFilterDto } from './dto/commission-report.dto';
import { QuotationService } from '../../core/sale/quotation/quotation.service';
import { OrderService } from '../../core/sale/order/order.service';
import {
  parseProjectDayBoundary,
  toProjectDateKey,
} from '../../core/fiscal/utils/project-date.util';
import {
  materialUnitCode,
  resolveCommercialQuantity,
} from '../../core/fiscal/utils/commercial-quantity.util';
import {
  beforeCalendarDayWhere,
  calendarDateBR,
  calendarDayKey,
  calendarDayOf,
  calendarDayWhere,
  DayRange,
  inCalendarDays,
  isBeforeDay,
  shiftDay,
  todayKey,
} from '../../core/financial/utils/calendar-day';
import { installmentValueOf } from '../../core/financial/utils/installment-value';
import { PayableService } from '../../core/financial/payable/payable.service';
import { ReceivableService } from '../../core/financial/receivable/receivable.service';
import { startOfMonth, format, differenceInHours } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import {
  KindTotals,
  SALE_KINDS,
  SaleKind,
  kindTotalsOf,
  snapshotStages,
  soldItemCost,
  soldItemUnknownCostValue,
  soldItemOf,
  splitByKind,
} from '../../core/sale/quotation/item-origin';

// Origin colors for chart - known origins get fixed colors
const ORIGIN_COLORS: Record<string, string> = {
  WhatsApp: '#039855',
  Balcão: '#F97066',
  Instagram: '#475467',
  Site: '#F79009',
  'E-mail': '#6172F3',
  'Venda Direta': '#EE46BC',
  Indicação: '#15B79E',
  Telefone: '#7A5AF8',
  Facebook: '#1877F2',
  LinkedIn: '#0A66C2',
  Outros: '#FDB022',
};

// Fallback palette for origins not in the map above
const FALLBACK_COLORS = [
  '#F97066',
  '#6172F3',
  '#EE46BC',
  '#15B79E',
  '#7A5AF8',
  '#F79009',
  '#0EA5E9',
  '#84CC16',
  '#D946EF',
  '#F43F5E',
  '#14B8A6',
  '#A855F7',
];

function getOriginColor(name: string, index: number): string {
  return ORIGIN_COLORS[name] || FALLBACK_COLORS[index % FALLBACK_COLORS.length];
}

// dd/MM/aaaa em ordem de calendário: o texto puro ordena pelo dia do mês
const dayOrder = (date?: string | null) =>
  (date || '').split('/').reverse().join('-');

// Pedidos da tabela e do PDF/Excel de vendas, com o necessário para Nº da
// O.S., cidade do cliente e data de entrega.
const SALES_ORDER_INCLUDE = {
  deliverySchedule: { select: { scheduledDate: true } },
  quotation: {
    include: {
      client: {
        select: {
          id: true,
          name: true,
          address: {
            where: { ownerType: 'CLIENT' },
            select: { city: true, type: true },
          },
        },
      },
      seller: { select: { id: true, name: true } },
      series: { select: { code: true } },
      deliveryInfo: {
        select: {
          estimatedDate: true,
          value: true,
          clientAddress: { select: { city: true } },
        },
      },
      // Desconto, comissão e taxas entram no valor exibido — ver
      // computeQuotationCompositeValue.
      quotationPayment: {
        select: {
          discountTotal: true,
          downPaymentAdditionalFee: true,
          commission: { select: { type: true, totalCommission: true } },
          quotationInstallment: { select: { additionalFee: true } },
        },
      },
    },
  },
} satisfies Prisma.OrderInclude;

type SalesOrderRow = Prisma.OrderGetPayload<{
  include: typeof SALES_ORDER_INCLUDE;
}>;

// A ordem das parcelas nos relatórios: só os campos que a parcela a receber
// e a parcela a pagar têm em comum, para servir às duas consultas.
type FinancialOrderBy = Partial<
  Record<
    'id' | 'createdAt' | 'amount' | 'paidDate' | 'dueDate',
    Prisma.SortOrder
  >
>;

/**
 * Data de entrega da O.S.: a da agenda quando existe agendamento (reagendar
 * pela Agenda de Entrega só altera ela) e, sem agendamento, a previsão do
 * orçamento.
 */
function resolveDeliveryDate(order: SalesOrderRow): Date | null {
  return (
    order.deliverySchedule?.scheduledDate ??
    order.quotation.deliveryInfo?.estimatedDate ??
    null
  );
}

/**
 * Cidade do endereço principal do cliente; sem endereço cadastrado, a do
 * endereço de entrega do orçamento.
 */
function resolveClientCity(order: SalesOrderRow): string | null {
  const addresses = order.quotation.client?.address ?? [];
  const main =
    addresses.find((a) => a.type === 'Principal' && a.city) ??
    addresses.find((a) => a.city);
  return (
    main?.city || order.quotation.deliveryInfo?.clientAddress?.city || null
  );
}

/** Nº da O.S. no formato das telas de venda: número-série (ex.: 123-VD). */
function formatOsNumber(quotation: SalesOrderRow['quotation']): string {
  return `${quotation.quotationNumber || ''}-${quotation.series?.code || ''}`;
}

/** dd/MM/yyyy no fuso da operação — a agenda grava a data com horário. */
function formatProjectDate(date: Date | null): string | null {
  if (!date) return null;
  const [year, month, day] = toProjectDateKey(date).split('-');
  return `${day}/${month}/${year}`;
}

/**
 * As datas do financeiro nos relatórios seguem a regra de `calendar-day.ts`
 * (31/12/2026): o dia vira à meia-noite de Brasília, e não às 21h.
 */

/** O where de "a data do campo cai nos dias do período". */
const inDays = (field: string, days: DayRange): Record<string, any> =>
  calendarDayWhere(field, days) ?? {};

/** O mês (AAAA-MM) do dia de calendário da data. */
const calendarMonth = (date: Date) => calendarDayKey(date).slice(0, 7);

/**
 * O dia (AAAA-MM-DD) ou o mês (AAAA-MM) como data local, para o date-fns
 * escrever o rótulo igual em qualquer fuso do servidor.
 */
function labelDate(key: string): Date {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day || 1);
}

/** O primeiro e o último dia do mês do dia informado. */
const monthStartOf = (day: string) => `${day.slice(0, 7)}-01`;
function monthEndOf(day: string): string {
  const [year, month] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

/** O mês tantos meses depois (ou antes) do mês informado (AAAA-MM). */
function shiftMonth(month: string, months: number): string {
  const [year, index] = month.split('-').map(Number);
  return new Date(Date.UTC(year, index - 1 + months, 1))
    .toISOString()
    .slice(0, 7);
}

/** Quantos meses de calendário vão de um mês (AAAA-MM) a outro. */
function monthsBetween(from: string, to: string): number {
  const [fromYear, fromMonth] = from.split('-').map(Number);
  const [toYear, toMonth] = to.split('-').map(Number);
  return (toYear - fromYear) * 12 + (toMonth - fromMonth);
}

/** O mês (AAAA-MM) de um instante, no fuso da operação. */
const projectMonth = (date: Date) => toProjectDateKey(date).slice(0, 7);

/** Entrega mais próxima primeiro; O.S. sem data de entrega vão para o fim. */
function sortByDeliveryDate(orders: SalesOrderRow[]): SalesOrderRow[] {
  const time = (order: SalesOrderRow) =>
    resolveDeliveryDate(order)?.getTime() ?? Infinity;
  return [...orders].sort((a, b) => {
    const diff = time(a) - time(b);
    return Number.isNaN(diff) ? 0 : diff;
  });
}

/**
 * O percentual de comissão de uma venda: o guardado nela na aprovação
 * (31/12/2026), para a mudança do perfil não alterar as comissões passadas.
 * A venda sem ele usa o do perfil do vendedor.
 */
export const commissionPercentOf = (
  order: { sellerCommissionPercent?: number | null } | null | undefined,
  profilePercent?: number | null,
) => order?.sellerCommissionPercent ?? profilePercent ?? 0;

/**
 * A receita do item repartida pelas linhas de cobrança (Maicol, 27/11/2026):
 * cada linha vai para o setor dela, na proporção do valor (o desconto do
 * item segue junto). A linha sem setor vai para o setor do produto. O setor
 * que trabalha sem cobrar não recebe nada: é intencional. Sem linhas, ou com
 * todas zeradas, o item inteiro fica no setor do produto.
 */
export function chargeShares(
  value: number,
  items: {
    totalValue: number | null;
    productItem?: { sectorId: string | null } | null;
  }[],
  fallbackSectorId: string | null,
): { sectorId: string; value: number }[] {
  const lines = (items ?? []).filter((item) => (item.totalValue ?? 0) > 0);
  const total = lines.reduce((sum, item) => sum + (item.totalValue ?? 0), 0);
  if (!lines.length || total <= 0) {
    return fallbackSectorId ? [{ sectorId: fallbackSectorId, value }] : [];
  }
  const shares = new Map<string, number>();
  for (const item of lines) {
    const sectorId = item.productItem?.sectorId ?? fallbackSectorId;
    if (!sectorId) continue;
    shares.set(
      sectorId,
      (shares.get(sectorId) ?? 0) + (value * (item.totalValue ?? 0)) / total,
    );
  }
  return [...shares].map(([sectorId, share]) => ({ sectorId, value: share }));
}

/** O item vendido, com o que a repartição por setor precisa. */
export type SectorShareItem = {
  finalValue?: number | null;
  totalValue?: number | null;
  /** O custo do item sem composição, gravado na aprovação */
  ownCost?: number | null;
  /** O material de venda direta */
  materialId?: string | null;
  items: {
    totalValue: number | null;
    productItem?: { sectorId: string | null } | null;
  }[];
  product?: { sectorId: string | null; isOutsourced?: boolean | null } | null;
  material?: { sectorId: string | null } | null;
  snapshot?: { data: unknown } | null;
  lines?: {
    kind: string;
    price: number | null;
    cost?: number | null;
    /** O setor escolhido no terceirizado avulso */
    sectorId?: string | null;
    resolved?: unknown;
    process?: { sectorId: string | null } | null;
    product?: { sectorId: string | null } | null;
  }[];
};

/** A venda e o custo de uma parte. */
export type SectorPortion = { value: number; cost: number };

/**
 * A parte de um setor num item vendido: o total e, dentro dele, o que é
 * material e o que é terceirizado. O resto é o trabalho do setor (máquina e
 * mão de obra). O setor vazio (`''`) junta o que não tem setor: entra nos
 * totais gerais, em nenhum setor.
 */
export type SectorShare = SectorPortion & {
  sectorId: string;
  material: SectorPortion;
  outsourced: SectorPortion;
  /**
   * Quanto da venda desta parte está sem custo conhecido (02/01/2027); só
   * vem quando há
   */
  unknown?: number;
};

/**
 * A venda e o custo do item repartidos pelos setores (Maicol, 01/01/2027).
 * O setor do produto diz onde ele é vendido; o resultado vai para o setor de
 * cada etapa: "caso eu tenha uma etapa da CNC, o custo e o preço de venda
 * vão para a CNC... um produto pode passar por diversos setores, mas tenho
 * que escolher um para fazer a venda".
 *
 * A venda:
 * - A linha acrescentada dentro do item vai para o setor dela: o processo,
 *   para o setor do processo; o item pronto, para os setores das etapas dele
 *   (sem composição, para o setor do produto dele); o terceirizado avulso,
 *   para o setor escolhido nele ou, sem escolha, o do produto do item.
 * - O resto do item vai pelas etapas do retrato (ORC-10), no peso da venda
 *   de cada etapa: vale para o item montado na hora e para o produto com a
 *   composição liberada.
 * - Sem etapas com venda (produto sem composição, material de venda direta,
 *   LITE) e no produto de várias cobranças, vale a regra das linhas de
 *   cobrança (27/11/2026), que a empresa já repartiu por setor.
 *
 * O custo é o gravado na venda: o de cada etapa fica no setor dela; o do
 * item sem composição (terceirizado e material), no setor do cadastro; o da
 * linha acrescentada, no setor dela. O que não tem setor próprio fica no
 * setor do produto.
 *
 * Em cada setor a venda e o custo saem separados por natureza, como no
 * legado: o material e o terceirizado à parte do trabalho do setor, pelo
 * tipo de cada recurso da etapa. O que não se sabe do que é feito (o produto
 * sem composição) conta como trabalho do setor.
 */
export function sectorSharesOf(qp: SectorShareItem): SectorShare[] {
  const shares = new Map<string, SectorShare>();
  const add = (
    sectorId: string | null | undefined,
    kind: SaleKind,
    value: number,
    cost: number,
    // Quanto dessa venda está sem custo conhecido
    unknown = 0,
  ) => {
    if (!value && !cost) return;
    const id = sectorId ?? '';
    let row = shares.get(id);
    if (!row) {
      row = {
        sectorId: id,
        value: 0,
        cost: 0,
        material: { value: 0, cost: 0 },
        outsourced: { value: 0, cost: 0 },
      };
      shares.set(id, row);
    }
    row.value += value;
    row.cost += cost;
    if (unknown > 0) row.unknown = (row.unknown ?? 0) + unknown;
    const part =
      kind === 'MATERIAL'
        ? row.material
        : kind === 'OUTSOURCED'
          ? row.outsourced
          : null;
    if (part) {
      part.value += value;
      part.cost += cost;
    }
  };
  /** Um valor, ou um custo, de um setor repartido por natureza. */
  const addSplit = (
    sectorId: string | null | undefined,
    totals: KindTotals,
    value: number,
    cost: number,
  ) => {
    const values = splitByKind(value, totals, 'sale');
    const costs = splitByKind(cost, totals, 'cost');
    SALE_KINDS.forEach((kind) =>
      add(sectorId, kind, values[kind], costs[kind]),
    );
  };

  const fallback = qp.product?.sectorId ?? qp.material?.sectorId ?? null;
  // A natureza do item sem composição: o material de venda direta, o produto
  // terceirizado ou, sem saber do que é feito, o trabalho do setor
  const ownKind: SaleKind =
    qp.materialId || qp.material
      ? 'MATERIAL'
      : qp.product?.isOutsourced
        ? 'OUTSOURCED'
        : 'WORK';
  // A venda pelo peso de cada etapa; falso quando nenhuma tem setor e venda
  const valueByStages = (amount: number, data: unknown) => {
    const stages = snapshotStages(data).filter(
      (stage) => stage.sectorId && stage.sale > 0,
    );
    const sale = stages.reduce((sum, stage) => sum + stage.sale, 0);
    if (!(sale > 0)) return false;
    stages.forEach((stage) =>
      addSplit(stage.sectorId, stage.kinds, (amount * stage.sale) / sale, 0),
    );
    return true;
  };
  // O custo de cada etapa no setor dela (sem setor, no indicado)
  const costByStages = (data: unknown, home: string | null) =>
    snapshotStages(data).forEach((stage) =>
      addSplit(stage.sectorId ?? home, stage.kinds, 0, stage.cost),
    );

  let rest = qp.finalValue ?? qp.totalValue ?? 0;
  for (const line of qp.lines ?? []) {
    const price = Math.max(0, line.price ?? 0);
    const cost = Math.max(0, line.cost ?? 0);
    if (line.kind === 'PART') {
      const part = { stages: line.resolved };
      const home = line.product?.sectorId ?? fallback;
      const staged = snapshotStages(part).filter((stage) => stage.sectorId);
      // O item pronto com composição: as etapas dele, cada uma no setor
      // dela; o que sobrar do custo da linha fica no setor do produto dele
      if (price > 0) {
        if (valueByStages(price, part)) rest -= price;
        else if (line.product?.sectorId) {
          addSplit(home, kindTotalsOf(line.resolved), price, 0);
          rest -= price;
        }
      }
      if (staged.length) {
        costByStages(part, home);
        const inStages = snapshotStages(part).reduce(
          (sum, stage) => sum + stage.cost,
          0,
        );
        add(home, 'WORK', 0, Math.max(0, cost - inStages));
      } else {
        addSplit(home, kindTotalsOf(line.resolved), 0, cost);
      }
      continue;
    }
    if (line.kind === 'LOOSE') {
      // O terceirizado avulso: no setor escolhido; sem ele, no do produto
      // do item. O avulso lançado sozinho e sem setor não entra em nenhum
      const home = line.sectorId ?? fallback;
      add(home, 'OUTSOURCED', price, cost);
      rest -= price;
      continue;
    }
    const home = line.kind === 'PROCESS' ? line.process?.sectorId : null;
    const kinds = kindTotalsOf(line.resolved);
    if (home && price > 0) {
      addSplit(home, kinds, price, 0);
      rest -= price;
    }
    addSplit(home ?? fallback, kinds, 0, cost);
  }
  rest = Math.max(0, rest);

  const charged = (qp.items ?? []).filter(
    (item) => (item.totalValue ?? 0) > 0,
  ).length;
  if (!(charged <= 1 && valueByStages(rest, qp.snapshot?.data))) {
    // Com várias cobranças e composição, cada cobrança leva a proporção de
    // natureza do item inteiro; sem composição, a natureza do item
    const kinds = snapshotStages(qp.snapshot?.data).reduce<KindTotals | null>(
      (total, stage) => {
        const sum = total ?? kindTotalsOf(null);
        SALE_KINDS.forEach((kind) => {
          sum[kind].sale += stage.kinds[kind].sale;
          sum[kind].cost += stage.kinds[kind].cost;
        });
        return sum;
      },
      null,
    );
    const shared = chargeShares(rest, qp.items, fallback);
    // O item sem retrato e sem custo gravado (02/01/2027): a venda dele vai
    // marcada como sem custo conhecido, na mesma repartição
    const unknown = soldItemUnknownCostValue(qp);
    const unknownOf = (value: number) =>
      rest > 0 ? (unknown * value) / rest : 0;
    for (const share of shared) {
      if (kinds) addSplit(share.sectorId, kinds, share.value, 0);
      else {
        add(share.sectorId, ownKind, share.value, 0, unknownOf(share.value));
      }
    }
    // Sem setor nenhum: fica fora dos setores, só nos totais gerais
    if (!shared.length) add(null, ownKind, rest, 0, unknownOf(rest));
  }
  costByStages(qp.snapshot?.data, fallback);
  if (!qp.snapshot) add(fallback, ownKind, 0, qp.ownCost ?? 0);

  return [...shares.values()];
}

/** Os relatórios com o custo das vendas: só com a trava do resultado. */
export type ReportCostOptions = { withCost?: boolean };

@Injectable()
export class ReportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly quotationService: QuotationService,
    private readonly orderService: OrderService,
    private readonly payableService: PayableService,
    private readonly receivableService: ReceivableService,
  ) {}

  async menu(companyId: string): Promise<ReportMenuDto> {
    const quotations = await this.quotationService.count(companyId);
    const orders = await this.orderService.count(companyId);
    const payable = await this.payableService.count(companyId);
    const receivable = await this.receivableService.count(companyId);
    return {
      sales: { quotations, orders },
      financial: { receivable, payable },
      production: { followUp: 0, production: 0 },
    };
  }

  // ============== SALES REPORT METHODS ==============

  /**
   * Perdas por motivo (24/10/2026): os orçamentos rejeitados e as vendas
   * canceladas no período, agrupados pelo motivo informado. Sem motivo (START
   * ou registro antigo) entra como "Sem motivo". Valor em centavos, como o
   * orçamento.
   */
  async getLossesByReason(companyId: string, filters: SalesReportFilterDto) {
    const { startDate, endDate } = this.getDateRange(filters);
    const base = this.getSalesQuotationFilters(companyId, filters);
    const group = (
      rows: {
        reason: { id: string; reason: string } | null;
        value: number;
      }[],
    ) => {
      const map = new Map<
        string,
        { id: string | null; reason: string; count: number; value: number }
      >();
      for (const row of rows) {
        const key = row.reason?.id ?? 'none';
        const entry = map.get(key) ?? {
          id: row.reason?.id ?? null,
          reason: row.reason?.reason ?? 'Sem motivo',
          count: 0,
          value: 0,
        };
        entry.count += 1;
        entry.value += Math.round(row.value || 0);
        map.set(key, entry);
      }
      return [...map.values()].sort((a, b) => b.count - a.count);
    };

    const [rejected, canceled] = await Promise.all([
      this.prisma.quotation.findMany({
        where: {
          ...base,
          isActive: true,
          status: 'REJECTED',
          updatedAt: { gte: startDate, lte: endDate },
        },
        select: {
          totalValue: true,
          reasons: { select: { id: true, reason: true } },
        },
      }),
      this.prisma.order.findMany({
        where: {
          status: 'CANCELED',
          canceledAt: { gte: startDate, lte: endDate },
          quotation: base,
        },
        select: {
          cancelReason: { select: { id: true, reason: true } },
          quotation: { select: { totalValue: true } },
        },
      }),
    ]);

    return {
      rejections: group(
        rejected.map((q) => ({ reason: q.reasons, value: q.totalValue })),
      ),
      cancellations: group(
        canceled.map((o) => ({
          reason: o.cancelReason,
          value: o.quotation?.totalValue ?? 0,
        })),
      ),
    };
  }

  /**
   * O filtro chega como 'YYYY-MM-DD' e `new Date()` lia isso como meia-noite
   * UTC. Com `lte` na meia-noite, o último dia do período ficava inteiro de
   * fora — uma venda aprovada em 31/08 não aparecia no relatório de agosto.
   * `parseProjectDayBoundary` monta início/fim do dia no fuso da operação.
   */
  private getDateRange(filters: SalesReportFilterDto) {
    // Sem período: os últimos seis meses, pelos meses de Brasília
    const today = todayKey();
    const startDate = filters.startDate
      ? (parseProjectDayBoundary(filters.startDate, 'start') ??
        new Date(filters.startDate))
      : parseProjectDayBoundary(
          `${shiftMonth(today.slice(0, 7), -5)}-01`,
          'start',
        );
    const endDate = filters.endDate
      ? (parseProjectDayBoundary(filters.endDate, 'end') ??
        new Date(filters.endDate))
      : parseProjectDayBoundary(monthEndOf(today), 'end');
    return { startDate, endDate };
  }

  private getSalesQuotationFilters(
    companyId: string,
    filters: SalesReportFilterDto,
  ) {
    return {
      companyId,
      ...(filters.sellerId && { sellerId: filters.sellerId }),
      ...(filters.originId && { contactSourceId: filters.originId }),
      ...(filters.clientId && { clientId: filters.clientId }),
      ...(filters.serieId && { seriesId: filters.serieId }),
      // Só as vendas da empresa (CNPJ) escolhida no filtro (LL-1)
      ...(saleCompanyWhere(filters.subCompanyId, companyId)
        ? { AND: [saleCompanyWhere(filters.subCompanyId, companyId)!] }
        : {}),
    };
  }

  /**
   * A ordem das vendas no banco. Termina sempre no `id`: com datas ou
   * valores iguais o banco devolvia as linhas em qualquer ordem, e ao trocar
   * de página uma venda repetia e outra faltava.
   */
  private getSalesOrderBy(
    orderBy?: SalesReportFilterDto['orderBy'],
  ): Prisma.OrderOrderByWithRelationInput[] {
    const first: Prisma.OrderOrderByWithRelationInput =
      orderBy === 'valueDesc'
        ? { quotation: { totalValue: 'desc' } }
        : orderBy === 'valueAsc'
          ? { quotation: { totalValue: 'asc' } }
          : { quotation: { approvedAt: 'desc' } };
    return [first, { id: 'asc' }];
  }

  /**
   * Filtro de pedidos da tabela e do PDF/Excel de vendas. O período vale para
   * a data de aprovação ou, com `periodBy=deliveryDate`, para a data de
   * entrega — mesma regra de `resolveDeliveryDate`: agenda quando há
   * agendamento, senão a previsão do orçamento.
   */
  private getSalesPeriodWhere(
    companyId: string,
    filters: SalesReportFilterDto,
  ): Prisma.OrderWhereInput {
    const { startDate, endDate } = this.getDateRange(filters);
    const range = { gte: startDate, lte: endDate };
    const quotationFilters = this.getSalesQuotationFilters(companyId, filters);

    if (filters.periodBy !== 'deliveryDate') {
      return { quotation: { ...quotationFilters, approvedAt: range } };
    }

    return {
      quotation: quotationFilters,
      OR: [
        { deliverySchedule: { is: { scheduledDate: range } } },
        {
          deliverySchedule: { is: null },
          quotation: { deliveryInfo: { is: { estimatedDate: range } } },
        },
      ],
    };
  }

  /**
   * Calcula o valor composto de um orçamento, incluindo entrega, comissão e taxas.
   * Fórmula igual ao frontend (QuotationsData.tsx).
   */
  private computeQuotationCompositeValue(q: {
    totalValue: number;
    deliveryInfo?: { value: number | null } | null;
    quotationPayment?: {
      discountTotal?: number | null;
      downPaymentAdditionalFee?: number | null;
      commission?: {
        type: string | null;
        totalCommission: number | null;
      } | null;
      quotationInstallment?: { additionalFee: number | null }[];
    } | null;
  }): number {
    const itemsValue = q.totalValue || 0;
    const deliveryValue = q.deliveryInfo?.value ?? 0;
    const payment = q.quotationPayment;
    const commissionValue =
      payment?.commission?.type === 'ADD'
        ? (payment?.commission?.totalCommission ?? 0)
        : 0;
    const installmentsAdditionalFee =
      payment?.quotationInstallment?.reduce(
        (acc, inst) => acc + (inst?.additionalFee ?? 0),
        0,
      ) ?? 0;
    const downPaymentAdditionalFee = payment?.downPaymentAdditionalFee ?? 0;
    const totalAdditionalFee =
      installmentsAdditionalFee + downPaymentAdditionalFee;
    const discountTotal = payment?.discountTotal ?? 0;

    return (
      itemsValue +
      deliveryValue +
      commissionValue +
      totalAdditionalFee -
      discountTotal
    );
  }

  private readonly quotationValueSelect = {
    totalValue: true,
    deliveryInfo: { select: { value: true } },
    quotationPayment: {
      select: {
        discountTotal: true,
        downPaymentAdditionalFee: true,
        commission: {
          select: { type: true, totalCommission: true },
        },
        quotationInstallment: {
          select: { additionalFee: true },
        },
      },
    },
  };

  /**
   * Ordena os pedidos pelo que o banco não consegue ordenar: a data de
   * entrega (vem da agenda ou da previsão) e o valor exibido (que só existe
   * depois de somar entrega/comissão/taxas e tirar o desconto).
   */
  private sortSalesOrders(
    orders: SalesOrderRow[],
    orderBy?: SalesReportFilterDto['orderBy'],
  ): SalesOrderRow[] {
    if (orderBy === 'deliveryDate') return sortByDeliveryDate(orders);
    if (orderBy === 'valueDesc' || orderBy === 'valueAsc') {
      const direction = orderBy === 'valueDesc' ? -1 : 1;
      return [...orders].sort(
        (a, b) =>
          (this.computeQuotationCompositeValue(a.quotation) -
            this.computeQuotationCompositeValue(b.quotation)) *
          direction,
      );
    }
    return orders;
  }

  /**
   * Total do período inteiro (não só da página), base da porcentagem da
   * tabela — a mesma que o PDF usa.
   */
  private async getSalesPeriodTotal(
    where: Prisma.OrderWhereInput,
  ): Promise<number> {
    const orders = await this.prisma.order.findMany({
      where,
      select: { quotation: { select: this.quotationValueSelect } },
    });
    return orders.reduce(
      (sum, o) => sum + this.computeQuotationCompositeValue(o.quotation),
      0,
    );
  }

  async getSalesReportSummary(
    companyId: string,
    filters: SalesReportFilterDto,
  ): Promise<SalesReportSummaryResponse> {
    const { startDate, endDate } = this.getDateRange(filters);

    // Approved orders (approved quotations, excluding canceled)
    const approvedOrders = await this.prisma.order.findMany({
      where: {
        status: { not: 'CANCELED' },
        quotation: {
          ...this.getSalesQuotationFilters(companyId, filters),
          approvedAt: { gte: startDate, lte: endDate },
        },
      },
      include: {
        quotation: {
          select: {
            ...this.quotationValueSelect,
            approvedAt: true,
            createdAt: true,
            seller: {
              select: {
                sellerProfile: {
                  select: { commission: true },
                },
              },
            },
          },
        },
      },
    });

    const approvedTotal = approvedOrders.reduce(
      (sum, o) => sum + this.computeQuotationCompositeValue(o.quotation),
      0,
    );
    const approvedCount = approvedOrders.length;

    // Commission total (seller profile percentage * compositeValue)
    const commission = approvedOrders.reduce((sum, o) => {
      const sellerCommission = commissionPercentOf(
        o,
        o.quotation.seller?.sellerProfile?.commission,
      );
      const value = this.computeQuotationCompositeValue(o.quotation);
      return sum + (value * sellerCommission) / 100;
    }, 0);

    // Average approval time
    let totalHours = 0;
    let countWithApproval = 0;
    approvedOrders.forEach((o) => {
      if (o.quotation.approvedAt) {
        totalHours += differenceInHours(
          o.quotation.approvedAt,
          o.quotation.createdAt,
        );
        countWithApproval++;
      }
    });
    const avgHours =
      countWithApproval > 0 ? Math.round(totalHours / countWithApproval) : 0;
    const approvalTime = `${Math.floor(avgHours / 24)}d ${avgHours % 24}h`;

    // Rejected quotations
    const rejectedQuotations = await this.prisma.quotation.findMany({
      where: {
        ...this.getSalesQuotationFilters(companyId, filters),
        status: 'REJECTED',
        updatedAt: { gte: startDate, lte: endDate },
      },
      select: this.quotationValueSelect,
    });

    const rejectedTotal = rejectedQuotations.reduce(
      (sum, q) => sum + this.computeQuotationCompositeValue(q),
      0,
    );
    const rejectedCount = rejectedQuotations.length;

    // Awaiting response (DONE quotations created in the period, still within due date)
    const now = new Date();
    const awaitingQuotations = await this.prisma.quotation.findMany({
      where: {
        ...this.getSalesQuotationFilters(companyId, filters),
        status: 'DONE',
        approvedAt: null,
        createdAt: { gte: startDate, lte: endDate },
        OR: [{ dueDate: null }, { dueDate: { gte: now } }],
      },
      select: this.quotationValueSelect,
    });

    const noResponseTotal = awaitingQuotations.reduce(
      (sum, q) => sum + this.computeQuotationCompositeValue(q),
      0,
    );
    const noResponseCount = awaitingQuotations.length;

    // Expired quotations (DONE, dueDate already passed, filtered by dueDate in period)
    const expiredQuotations = await this.prisma.quotation.findMany({
      where: {
        ...this.getSalesQuotationFilters(companyId, filters),
        status: 'DONE',
        approvedAt: null,
        dueDate: { lt: now, gte: startDate, lte: endDate },
      },
      select: this.quotationValueSelect,
    });

    const expiredTotal = expiredQuotations.reduce(
      (sum, q) => sum + this.computeQuotationCompositeValue(q),
      0,
    );
    const expiredCount = expiredQuotations.length;

    // Canceled orders
    const canceledOrders = await this.prisma.order.findMany({
      where: {
        status: 'CANCELED',
        quotation: {
          ...this.getSalesQuotationFilters(companyId, filters),
          approvedAt: { gte: startDate, lte: endDate },
        },
      },
      include: {
        quotation: {
          select: this.quotationValueSelect,
        },
      },
    });

    const canceledTotal = canceledOrders.reduce(
      (sum, o) => sum + this.computeQuotationCompositeValue(o.quotation),
      0,
    );
    const canceledCount = canceledOrders.length;

    // Average ticket
    const averageTicket = approvedCount > 0 ? approvedTotal / approvedCount : 0;

    return {
      approvedTotal,
      approvedCount,
      rejectedTotal,
      rejectedCount,
      noResponseTotal,
      noResponseCount,
      expiredTotal,
      expiredCount,
      canceledTotal,
      canceledCount,
      averageTicket,
      commission,
      approvalTime,
    };
  }

  /**
   * A evolução das vendas, por dia, por mês ou por ano conforme o tamanho do
   * período. Os dias e os meses são os de Brasília, os mesmos do filtro
   * (31/12/2026): pelo relógio do servidor, o fim do último dia já era o
   * mês seguinte. O gráfico por mês ganhava um mês a mais no fim, com as
   * vendas dele, e a venda aprovada depois das 21h caía no dia seguinte.
   */
  async getSalesEvolution(
    companyId: string,
    filters: SalesReportFilterDto,
  ): Promise<SalesEvolutionResponse> {
    const { startDate, endDate } = this.getDateRange(filters);
    const startDay = toProjectDateKey(startDate);
    const endDay = toProjectDateKey(endDate);
    // Conta até o dia seguinte ao fim: um mês inteiro ainda sai por dia, e
    // dois meses inteiros já saem por mês (a escolha que a tela já fazia)
    const monthsDiff = monthsBetween(
      startDay.slice(0, 7),
      shiftDay(endDay, 1).slice(0, 7),
    );

    if (monthsDiff <= 1) {
      return this.getSalesEvolutionDaily(
        companyId,
        filters,
        startDate,
        endDate,
      );
    }
    const firstMonth = startDay.slice(0, 7);
    const lastMonth = endDay.slice(0, 7);
    return monthsDiff <= 12
      ? this.getSalesEvolutionMonthly(companyId, filters, firstMonth, lastMonth)
      : this.getSalesEvolutionYearly(companyId, filters, firstMonth, lastMonth);
  }

  private async getSalesEvolutionDaily(
    companyId: string,
    filters: SalesReportFilterDto,
    startDate: Date,
    endDate: Date,
  ): Promise<SalesEvolutionResponse> {
    const orders = await this.fetchEvolutionOrders(
      companyId,
      filters,
      startDate,
      endDate,
    );

    // Por dia (AAAA-MM-DD)
    const dailyData: Record<string, { approved: number; count: number }> = {};

    orders.forEach((order) => {
      if (order.quotation.approvedAt) {
        const day = toProjectDateKey(order.quotation.approvedAt);
        if (!dailyData[day]) {
          dailyData[day] = { approved: 0, count: 0 };
        }
        dailyData[day].approved += this.computeQuotationCompositeValue(
          order.quotation,
        );
        dailyData[day].count += 1;
      }
    });

    const data: SalesEvolutionDataPoint[] = Object.entries(dailyData)
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      .filter(([_, d]) => d.approved > 0)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, d]) => ({
        day: format(labelDate(day), 'd/MMM', { locale: ptBR }),
        approved: d.approved,
        count: d.count,
      }));

    return { mode: 'daily', data, yearlyData: [] };
  }

  /** As vendas dos meses inteiros, do primeiro ao último (AAAA-MM). */
  private fetchEvolutionMonths(
    companyId: string,
    filters: SalesReportFilterDto,
    firstMonth: string,
    lastMonth: string,
  ) {
    return this.fetchEvolutionOrders(
      companyId,
      filters,
      parseProjectDayBoundary(`${firstMonth}-01`, 'start'),
      parseProjectDayBoundary(monthEndOf(`${lastMonth}-01`), 'end'),
    );
  }

  private async getSalesEvolutionMonthly(
    companyId: string,
    filters: SalesReportFilterDto,
    firstMonth: string,
    lastMonth: string,
  ): Promise<SalesEvolutionResponse> {
    // Expand to full months
    const orders = await this.fetchEvolutionMonths(
      companyId,
      filters,
      firstMonth,
      lastMonth,
    );

    // Pre-populate all months in range (AAAA-MM)
    const monthlyData: Record<string, { approved: number; count: number }> = {};
    for (
      let month = firstMonth;
      month <= lastMonth;
      month = shiftMonth(month, 1)
    ) {
      monthlyData[month] = { approved: 0, count: 0 };
    }

    orders.forEach((order) => {
      if (order.quotation.approvedAt) {
        const month = projectMonth(order.quotation.approvedAt);
        if (monthlyData[month]) {
          monthlyData[month].approved += this.computeQuotationCompositeValue(
            order.quotation,
          );
          monthlyData[month].count += 1;
        }
      }
    });

    const data: SalesEvolutionDataPoint[] = Object.entries(monthlyData)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, d]) => ({
        day: format(labelDate(month), 'MMM/yy', { locale: ptBR }),
        approved: d.approved,
        count: d.count,
      }));

    return { mode: 'monthly', data, yearlyData: [] };
  }

  private async getSalesEvolutionYearly(
    companyId: string,
    filters: SalesReportFilterDto,
    firstMonth: string,
    lastMonth: string,
  ): Promise<SalesEvolutionResponse> {
    // Expand each year to full months (rule 2)
    const orders = await this.fetchEvolutionMonths(
      companyId,
      filters,
      firstMonth,
      lastMonth,
    );

    const [startYear, startMonth] = firstMonth.split('-').map(Number);
    const [endYear, endMonth] = lastMonth.split('-').map(Number);

    // Month labels (Jan-Dec)
    const monthLabels = Array.from({ length: 12 }, (_, i) => {
      const d = new Date(2024, i, 1);
      return format(d, 'MMM', { locale: ptBR }).replace(/^./, (c) =>
        c.toUpperCase(),
      );
    });

    // Build per-year data
    const yearlyData = [];
    for (let year = startYear; year <= endYear; year++) {
      const yearStartMonth = year === startYear ? startMonth - 1 : 0;
      const yearEndMonth = year === endYear ? endMonth - 1 : 11;

      const months = monthLabels
        .map((label, monthIdx) => {
          if (monthIdx < yearStartMonth || monthIdx > yearEndMonth) {
            return null;
          }
          return { month: label, approved: 0, count: 0 };
        })
        .filter(Boolean) as {
        month: string;
        approved: number;
        count: number;
      }[];

      yearlyData.push({ year, data: months });
    }

    // Aggregate orders into yearly buckets
    orders.forEach((order) => {
      if (order.quotation.approvedAt) {
        const [year, month] = projectMonth(order.quotation.approvedAt)
          .split('-')
          .map(Number);
        const monthLabel = monthLabels[month - 1];

        const yearEntry = yearlyData.find((y) => y.year === year);
        if (yearEntry) {
          const monthEntry = yearEntry.data.find((m) => m.month === monthLabel);
          if (monthEntry) {
            monthEntry.approved += this.computeQuotationCompositeValue(
              order.quotation,
            );
            monthEntry.count += 1;
          }
        }
      }
    });

    return { mode: 'yearly', data: [], yearlyData };
  }

  private async fetchEvolutionOrders(
    companyId: string,
    filters: SalesReportFilterDto,
    startDate: Date,
    endDate: Date,
  ) {
    return this.prisma.order.findMany({
      where: {
        status: { not: 'CANCELED' },
        quotation: {
          ...this.getSalesQuotationFilters(companyId, filters),
          approvedAt: { gte: startDate, lte: endDate },
        },
      },
      include: {
        quotation: {
          select: {
            ...this.quotationValueSelect,
            approvedAt: true,
          },
        },
      },
    });
  }

  async getApprovedRejected(
    companyId: string,
    filters: SalesReportFilterDto,
  ): Promise<ApprovedRejectedDataPoint[]> {
    // O mês de cada orçamento é o de Brasília, como no filtro
    const monthLabelOf = (month: string) =>
      format(labelDate(month), 'MMM', { locale: ptBR });
    const thisMonth = todayKey().slice(0, 7);

    // Get filter period for due date/rejection checks
    const { startDate: filterStart, endDate: filterEnd } =
      this.getDateRange(filters);

    const quotations = await this.prisma.quotation.findMany({
      where: {
        ...this.getSalesQuotationFilters(companyId, filters),
        OR: [
          { approvedAt: { gte: filterStart, lte: filterEnd } },
          { updatedAt: { gte: filterStart, lte: filterEnd } },
          { dueDate: { gte: filterStart, lte: filterEnd } },
        ],
      },
      include: {
        order: { select: { id: true, status: true } },
      },
    });

    // Pre-populate all 6 months to ensure they all appear
    const monthlyData: Record<
      string,
      {
        monthIndex: number;
        approved: number;
        canceled: number;
        expired: number;
        rejected: number;
      }
    > = {};

    for (let i = 5; i >= 0; i--) {
      const monthKey = monthLabelOf(shiftMonth(thisMonth, -i));
      const monthIndex = 5 - i;
      monthlyData[monthKey] = {
        monthIndex,
        approved: 0,
        canceled: 0,
        expired: 0,
        rejected: 0,
      };
    }

    quotations.forEach((q) => {
      if (q.order) {
        if (q.order.status === 'CANCELED') {
          if (
            q.approvedAt &&
            q.approvedAt >= filterStart &&
            q.approvedAt <= filterEnd
          ) {
            const month = monthLabelOf(projectMonth(q.approvedAt));
            if (monthlyData[month]) monthlyData[month].canceled++;
          }
        } else {
          if (
            q.approvedAt &&
            q.approvedAt >= filterStart &&
            q.approvedAt <= filterEnd
          ) {
            const month = monthLabelOf(projectMonth(q.approvedAt));
            if (monthlyData[month]) monthlyData[month].approved++;
          }
        }
      } else if (q.status === 'REJECTED') {
        // Check if rejection is within filter period
        if (
          q.updatedAt &&
          q.updatedAt >= filterStart &&
          q.updatedAt <= filterEnd
        ) {
          const month = monthLabelOf(projectMonth(q.updatedAt));
          if (monthlyData[month]) monthlyData[month].rejected++;
        }
      } else if (q.dueDate && q.dueDate < new Date() && !q.approvedAt) {
        // Check if due date is within filter period
        if (q.dueDate >= filterStart && q.dueDate <= filterEnd) {
          const month = monthLabelOf(projectMonth(q.dueDate));
          if (monthlyData[month]) monthlyData[month].expired++;
        }
      }
    });

    return Object.entries(monthlyData)
      .sort(([, a], [, b]) => a.monthIndex - b.monthIndex)
      .map(([label, data]) => ({
        label: label.charAt(0).toUpperCase() + label.slice(1),
        approved: data.approved,
        canceled: data.canceled,
        expired: data.expired,
        rejected: data.rejected,
      }));
  }

  async getQuotationsOrigin(
    companyId: string,
    filters: SalesReportFilterDto,
  ): Promise<OriginChartDataPoint[]> {
    const { startDate, endDate } = this.getDateRange(filters);

    const quotationsWithOrigin = await this.prisma.quotation.groupBy({
      by: ['contactSourceId'],
      where: {
        ...this.getSalesQuotationFilters(companyId, filters),
        createdAt: { gte: startDate, lte: endDate },
        ...(filters.originId ? {} : { NOT: { contactSourceId: null } }),
      },
      _count: true,
    });

    // Fetch origin names
    const originIds = quotationsWithOrigin
      .map((q) => q.contactSourceId)
      .filter(Boolean) as string[];
    const origins = await this.prisma.contactSource.findMany({
      where: { id: { in: originIds } },
    });

    const originMap = new Map(origins.map((o) => [o.id, o.name]));

    return quotationsWithOrigin.map((q, index) => {
      const name = originMap.get(q.contactSourceId!) || 'Outros';
      return {
        name,
        value: q._count,
        color: getOriginColor(name, index),
      };
    });
  }

  async getOrdersOrigin(
    companyId: string,
    filters: SalesReportFilterDto,
  ): Promise<OriginChartDataPoint[]> {
    const { startDate, endDate } = this.getDateRange(filters);

    const ordersWithOrigin = await this.prisma.order.findMany({
      where: {
        status: { not: 'CANCELED' },
        quotation: {
          ...this.getSalesQuotationFilters(companyId, filters),
          approvedAt: { gte: startDate, lte: endDate },
          ...(filters.originId ? {} : { NOT: { contactSourceId: null } }),
        },
      },
      include: {
        quotation: {
          select: { contactSourceId: true },
        },
      },
    });

    // Group by origin
    const originCounts: Record<string, number> = {};
    ordersWithOrigin.forEach((o) => {
      const sourceId = o.quotation.contactSourceId;
      if (sourceId) {
        originCounts[sourceId] = (originCounts[sourceId] || 0) + 1;
      }
    });

    // Fetch origin names
    const originIds = Object.keys(originCounts);
    const origins = await this.prisma.contactSource.findMany({
      where: { id: { in: originIds } },
    });

    const originMap = new Map(origins.map((o) => [o.id, o.name]));

    return originIds.map((id, index) => {
      const name = originMap.get(id) || 'Outros';
      return {
        name,
        value: originCounts[id],
        color: getOriginColor(name, index),
      };
    });
  }

  async getTopProducts(
    companyId: string,
    filters: SalesReportFilterDto,
    limit = 10,
  ): Promise<TopProductItem[]> {
    const { startDate, endDate } = this.getDateRange(filters);

    const orderProducts = await this.prisma.quotationProduct.findMany({
      where: {
        quotation: {
          ...this.getSalesQuotationFilters(companyId, filters),
          approvedAt: { gte: startDate, lte: endDate },
          order: { status: { not: 'CANCELED' } },
        },
      },
      include: {
        product: { select: { id: true, name: true } },
        // O material de venda direta entra como ele mesmo (ORG-1)
        material: { select: { name: true } },
        materialVariation: { select: { brand: true, color: true } },
      },
    });

    // Aggregate by product (o material e o item montado, cada um como é)
    const productTotals: Record<
      string,
      { name: string; type: string; value: number }
    > = {};

    orderProducts.forEach((qp) => {
      const sold = soldItemOf(qp);
      if (!productTotals[sold.key]) {
        productTotals[sold.key] = {
          name: sold.name,
          type: sold.type,
          value: 0,
        };
      }
      productTotals[sold.key].value += qp.finalValue ?? qp.totalValue ?? 0;
    });

    return Object.values(productTotals)
      .sort((a, b) => b.value - a.value)
      .slice(0, limit);
  }

  async getTopClients(
    companyId: string,
    filters: SalesReportFilterDto,
    limit = 10,
  ): Promise<TopClientItem[]> {
    const { startDate, endDate } = this.getDateRange(filters);

    const orders = await this.prisma.order.findMany({
      where: {
        status: { not: 'CANCELED' },
        quotation: {
          ...this.getSalesQuotationFilters(companyId, filters),
          approvedAt: { gte: startDate, lte: endDate },
          ...(filters.clientId ? {} : { NOT: { clientId: null } }),
        },
      },
      include: {
        quotation: {
          select: {
            ...this.quotationValueSelect,
            clientId: true,
            client: { select: { name: true } },
          },
        },
      },
    });

    // Aggregate by client
    const clientTotals: Record<string, { name: string; value: number }> = {};

    orders.forEach((o) => {
      const clientId = o.quotation.clientId;
      if (clientId) {
        if (!clientTotals[clientId]) {
          clientTotals[clientId] = {
            name: o.quotation.client?.name || 'Cliente',
            value: 0,
          };
        }
        clientTotals[clientId].value += this.computeQuotationCompositeValue(
          o.quotation,
        );
      }
    });

    return Object.values(clientTotals)
      .sort((a, b) => b.value - a.value)
      .slice(0, limit);
  }

  async getSalesBySeller(
    companyId: string,
    filters: SalesReportFilterDto,
    limit = 8,
  ): Promise<{ name: string; value: number; count: number }[]> {
    const { startDate, endDate } = this.getDateRange(filters);

    // Todo orçamento tem vendedor (sellerId é obrigatório): não há o que
    // excluir por vendedor vazio, e o Prisma recusa `sellerId: null` (500)
    const orders = await this.prisma.order.findMany({
      where: {
        status: { not: 'CANCELED' },
        quotation: {
          ...this.getSalesQuotationFilters(companyId, filters),
          approvedAt: { gte: startDate, lte: endDate },
        },
      },
      include: {
        quotation: {
          select: {
            sellerId: true,
            seller: { select: { name: true } },
            ...this.quotationValueSelect,
          },
        },
      },
    });

    const sellerTotals: Record<
      string,
      { name: string; value: number; count: number }
    > = {};

    orders.forEach((order) => {
      const sellerId = order.quotation.sellerId || 'unknown';

      if (!sellerTotals[sellerId]) {
        sellerTotals[sellerId] = {
          name: order.quotation.seller?.name || 'Nao informado',
          value: 0,
          count: 0,
        };
      }

      sellerTotals[sellerId].value += this.computeQuotationCompositeValue(
        order.quotation,
      );
      sellerTotals[sellerId].count += 1;
    });

    return Object.values(sellerTotals)
      .sort((a, b) => b.value - a.value)
      .slice(0, limit);
  }

  /**
   * O vendido por vendedor e por mês (AAAA-MM, no horário de São Paulo),
   * para a meta de vendas: a mesma conta de "Vendas por vendedor", com as
   * vendas aprovadas no intervalo e fora as canceladas.
   */
  async getMonthlySalesBySeller(
    companyId: string,
    range: { start: Date; end: Date; sellerId?: string },
  ): Promise<{ sellerId: string; month: string; sold: number }[]> {
    const orders = await this.prisma.order.findMany({
      where: {
        status: { not: 'CANCELED' },
        quotation: {
          companyId,
          ...(range.sellerId && { sellerId: range.sellerId }),
          approvedAt: { gte: range.start, lte: range.end },
        },
      },
      select: {
        quotation: {
          select: {
            sellerId: true,
            approvedAt: true,
            ...this.quotationValueSelect,
          },
        },
      },
    });

    const totals = new Map<
      string,
      { sellerId: string; month: string; sold: number }
    >();
    for (const { quotation } of orders) {
      if (!quotation.sellerId || !quotation.approvedAt) continue;
      const month = toProjectDateKey(quotation.approvedAt).slice(0, 7);
      const key = `${quotation.sellerId}|${month}`;
      const row = totals.get(key) ?? {
        sellerId: quotation.sellerId,
        month,
        sold: 0,
      };
      row.sold += this.computeQuotationCompositeValue(quotation);
      totals.set(key, row);
    }
    return [...totals.values()];
  }

  /**
   * O vendido em cada dia (AAAA-MM-DD, horário de São Paulo), para o gráfico
   * da meta: a mesma conta de `getMonthlySalesBySeller`.
   */
  async getDailySales(
    companyId: string,
    range: { start: Date; end: Date; sellerId?: string },
  ): Promise<Map<string, number>> {
    const orders = await this.prisma.order.findMany({
      where: {
        status: { not: 'CANCELED' },
        quotation: {
          companyId,
          ...(range.sellerId && { sellerId: range.sellerId }),
          approvedAt: { gte: range.start, lte: range.end },
        },
      },
      select: {
        quotation: {
          select: { approvedAt: true, ...this.quotationValueSelect },
        },
      },
    });
    const days = new Map<string, number>();
    for (const { quotation } of orders) {
      if (!quotation.approvedAt) continue;
      const day = toProjectDateKey(quotation.approvedAt);
      days.set(
        day,
        (days.get(day) ?? 0) + this.computeQuotationCompositeValue(quotation),
      );
    }
    return days;
  }

  async getSalesTableData(
    companyId: string,
    filters: SalesReportFilterDto,
  ): Promise<SalesTableDataResponse & { pagination: any }> {
    const page = filters.page || 1;
    const limit = filters.limit || 10;
    const groupBy = filters.groupBy || 'client';
    const orderBy = filters.orderBy || 'approvedDate';

    // A venda cancelada aparece na lista, com a etapa "cancelada", mas não é
    // venda: fica fora da quantidade e dos totais, como nos cards, nos
    // gráficos e no PDF. Somada aqui, o total da tabela passava o do card
    const whereClause = this.getSalesPeriodWhere(companyId, filters);
    const liveWhere: Prisma.OrderWhereInput = {
      AND: [whereClause, { status: { not: 'CANCELED' } }],
    };
    const isLive = (record: { phase: SalePhase }) =>
      record.phase !== 'cancelada';

    // As linhas da lista (com as canceladas) e as vendas de fato
    const [rowCount, totalCount] = await Promise.all([
      this.prisma.order.count({ where: whereClause }),
      this.prisma.order.count({ where: liveWhere }),
    ]);

    // Determine order
    const orderByClause = this.getSalesOrderBy(orderBy);

    // When grouped, we need ALL records to build complete groups,
    // then paginate at the group level.
    // When ungrouped, paginate at the record level.
    const isGrouped = groupBy === 'client' || groupBy === 'seller';
    // Entrega e valor exibido não existem como coluna no banco, então essas
    // ordenações (e a paginação junto) são feitas em memória.
    const sortInMemory = orderBy !== 'approvedDate';
    const paginateInQuery = !isGrouped && !sortInMemory;

    const fetchedOrders = await this.prisma.order.findMany({
      where: whereClause,
      include: SALES_ORDER_INCLUDE,
      orderBy: orderByClause,
      ...(paginateInQuery && { take: limit, skip: (page - 1) * limit }),
    });
    const orders = this.sortSalesOrders(fetchedOrders, orderBy);

    // Com todos os pedidos em mãos o total sai deles; paginando no banco,
    // é preciso somar o período à parte.
    const periodTotal = paginateInQuery
      ? await this.getSalesPeriodTotal(liveWhere)
      : orders
          .filter((o) => o.status !== 'CANCELED')
          .reduce(
            (sum, o) => sum + this.computeQuotationCompositeValue(o.quotation),
            0,
          );

    // Map to SaleRecordItem
    const mapToRecord = (order: SalesOrderRow): SaleRecordItem => {
      const q = order.quotation;
      const phase: SalePhase =
        order.status === 'CANCELED'
          ? 'cancelada'
          : order.status === 'FINISHED'
            ? 'entregue'
            : order.status === 'IN_PRODUCTION' ||
                order.status === 'COMPLETED' ||
                order.status === 'DELIVERY'
              ? 'em-producao'
              : 'aguardando';

      return {
        id: order.id,
        osNumber: formatOsNumber(q),
        clientName: q.client?.name || 'Cliente não informado',
        clientCity: resolveClientCity(order),
        serviceDescription: q.description || '',
        approvedDate: formatProjectDate(q.approvedAt),
        deliveryDate: formatProjectDate(resolveDeliveryDate(order)),
        dueDate: q.dueDate ? format(q.dueDate, 'dd/MM/yyyy') : '-',
        value: this.computeQuotationCompositeValue(q),
        phase,
        phasePercentage:
          phase === 'entregue' ? 100 : phase === 'em-producao' ? 50 : 0,
      };
    };

    if (groupBy === 'client') {
      // Group ALL records by client
      const recordsByClient: Record<
        string,
        { clientId: string; clientName: string; records: SaleRecordItem[] }
      > = {};

      orders.forEach((order) => {
        const record = mapToRecord(order);
        const clientId = order.quotation.clientId || 'no-client';
        const clientName = record.clientName;

        if (!recordsByClient[clientId]) {
          recordsByClient[clientId] = { clientId, clientName, records: [] };
        }
        recordsByClient[clientId].records.push(record);
      });

      const allGroups: SalesClientGroup[] = Object.values(recordsByClient).map(
        (g) => ({
          clientId: g.clientId,
          clientName: g.clientName,
          count: g.records.filter(isLive).length,
          total: g.records.filter(isLive).reduce((sum, r) => sum + r.value, 0),
          records: g.records,
        }),
      );

      // Paginate at the group level
      const totalGroups = allGroups.length;
      const groups = allGroups.slice((page - 1) * limit, page * limit);
      const pagination = {
        page,
        totalPages: Math.ceil(totalGroups / limit),
        totalRecords: totalGroups,
      };

      return {
        grouped: true,
        groups,
        totalCount,
        totalValue: periodTotal,
        pagination,
      };
    } else if (groupBy === 'seller') {
      // Group ALL records by seller
      const recordsBySeller: Record<
        string,
        { sellerId: string; sellerName: string; records: SaleRecordItem[] }
      > = {};

      orders.forEach((order) => {
        const record = mapToRecord(order);
        const sellerId = order.quotation.sellerId || 'no-seller';
        const seller = order.quotation.seller;
        const sellerName = seller?.name || 'Vendedor não informado';

        if (!recordsBySeller[sellerId]) {
          recordsBySeller[sellerId] = { sellerId, sellerName, records: [] };
        }
        recordsBySeller[sellerId].records.push(record);
      });

      const allGroups: SalesSellerGroup[] = Object.values(recordsBySeller).map(
        (g) => ({
          sellerId: g.sellerId,
          sellerName: g.sellerName,
          count: g.records.filter(isLive).length,
          total: g.records.filter(isLive).reduce((sum, r) => sum + r.value, 0),
          records: g.records,
        }),
      );

      // Paginate at the group level
      const totalGroups = allGroups.length;
      const groups = allGroups.slice((page - 1) * limit, page * limit);
      const pagination = {
        page,
        totalPages: Math.ceil(totalGroups / limit),
        totalRecords: totalGroups,
      };

      return {
        grouped: true,
        groups,
        totalCount,
        totalValue: periodTotal,
        pagination,
      };
    } else {
      const pageOrders = paginateInQuery
        ? orders
        : orders.slice((page - 1) * limit, page * limit);
      const records = pageOrders.map(mapToRecord);
      const pagination = {
        page,
        totalPages: Math.ceil(rowCount / limit),
        totalRecords: rowCount,
      };
      return {
        grouped: false,
        records,
        totalCount,
        totalValue: periodTotal,
        pagination,
      };
    }
  }

  async getSalesReportPdfData(
    companyId: string,
    filters: SalesReportFilterDto,
  ) {
    // Get company info
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      include: {
        address: true,
      },
    });

    // Get all orders for the period (no pagination for PDF)
    const fetchedOrders = await this.prisma.order.findMany({
      where: {
        ...this.getSalesPeriodWhere(companyId, filters),
        status: { not: 'CANCELED' },
      },
      include: SALES_ORDER_INCLUDE,
      orderBy: this.getSalesOrderBy(filters.orderBy),
    });
    const orders = this.sortSalesOrders(fetchedOrders, filters.orderBy);

    // Calculate total value
    const totalValue = orders.reduce(
      (sum, o) => sum + this.computeQuotationCompositeValue(o.quotation),
      0,
    );

    // Group by selected dimension
    const groupsMap: Record<
      string,
      {
        clientId: string;
        clientName: string;
        records: any[];
        total: number;
      }
    > = {};

    orders.forEach((order) => {
      const q = order.quotation;
      const groupId =
        filters.groupBy === 'seller'
          ? q.sellerId || 'no-seller'
          : filters.groupBy === 'none'
            ? 'all-sales'
            : q.clientId || 'no-client';
      const groupName =
        filters.groupBy === 'seller'
          ? q.seller?.name || 'Vendedor não informado'
          : filters.groupBy === 'none'
            ? 'Vendas'
            : q.client?.name || 'Cliente não informado';
      const clientName = q.client?.name || 'Cliente não informado';

      if (!groupsMap[groupId]) {
        groupsMap[groupId] = {
          clientId: groupId,
          clientName: groupName,
          records: [],
          total: 0,
        };
      }

      const phase =
        order.status === 'FINISHED'
          ? 'Entregue'
          : order.status === 'IN_PRODUCTION' ||
              order.status === 'COMPLETED' ||
              order.status === 'DELIVERY'
            ? 'Em produção'
            : 'Fase atual';

      const value = this.computeQuotationCompositeValue(q);
      const percentage =
        totalValue > 0
          ? parseFloat(((value / totalValue) * 100).toFixed(1))
          : 0;

      groupsMap[groupId].records.push({
        id: order.id,
        osNumber: formatOsNumber(q),
        clientName,
        clientCity: resolveClientCity(order),
        description: q.description || 'Descrição do serviço',
        approvedDate: formatProjectDate(q.approvedAt),
        deliveryDate: formatProjectDate(resolveDeliveryDate(order)),
        phase,
        value,
        percentage,
      });

      groupsMap[groupId].total += value;
    });

    const groups = Object.values(groupsMap).map((g) => ({
      ...g,
      count: g.records.length,
      percentage:
        totalValue > 0
          ? parseFloat(((g.total / totalValue) * 100).toFixed(1))
          : 0,
    }));

    // Get first address from array
    const companyAddress = company?.address?.[0];

    return {
      company: {
        name: company?.name,
        cnpj: company?.cnpj,
        logoUrl: company?.logoUrl,
        headerImageUrl: company?.headerImageUrl,
        email: company?.email,
        siteUrl: company?.siteUrl,
        phone: company?.phone,
        address: companyAddress
          ? {
              street: companyAddress.street,
              number: companyAddress.number,
              neighborhood: companyAddress.neighborhood,
              city: companyAddress.city,
              state: companyAddress.state,
            }
          : undefined,
        socialNetworks: {
          instagram: company?.instagram,
          facebook: company?.facebook,
          linkedin: company?.linkedin,
        },
      },
      sellerName: filters.sellerId ? 'Vendedor' : undefined,
      totalValue,
      totalPercentage: 100,
      groups,
    };
  }

  // ============== SECTOR REPORT ==============

  async getSectorResults(
    companyId: string,
    filters: SalesReportFilterDto,
    { withCost = false }: ReportCostOptions = {},
  ): Promise<{
    sectors: {
      id: string;
      name: string;
      icon: string;
      value: number;
      isActive: boolean;
      // O custo gravado nas vendas e o que sobra (01/01/2027): só com a
      // base de custos e a permissão do resultado da venda
      cost?: number;
      result?: number;
      // A venda e o custo separados por natureza, como no legado: o
      // trabalho do setor (máquina e mão de obra), o material e o
      // terceirizado
      work?: SectorPortion;
      material?: SectorPortion;
      outsourced?: SectorPortion;
      // Quanto da venda do setor está sem custo conhecido (02/01/2027): a
      // tela mostra um traço no custo que não se sabe e avisa o valor
      unknownCostValue?: number;
    }[];
    generalTotal: number;
    generalCost?: number;
    generalResult?: number;
    generalUnknownCostValue?: number;
    generalWork?: SectorPortion;
    generalMaterial?: SectorPortion;
    generalOutsourced?: SectorPortion;
  }> {
    const { startDate, endDate } = this.getDateRange(filters);

    // Todos os setores, ativos ou não: a venda fica no setor em que foi feita,
    // mesmo que ele seja inativado depois (Maicol, 27/11/2026). Antes, a venda
    // do setor inativo entrava no total geral e em nenhum setor
    const companySectors = await this.prisma.companySector.findMany({
      where: { companyId },
      select: { id: true, name: true, icon: true, color: true, isActive: true },
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
    });

    const orderProducts = await this.prisma.quotationProduct.findMany({
      where: {
        quotation: {
          companyId,
          approvedAt: { gte: startDate, lte: endDate },
          // Só a venda que vale: a cancelada não entra, como no card
          // "Vendas" e no relatório de produtos vendidos
          order: { status: { not: 'CANCELED' } },
          ...(filters.sellerId && { sellerId: filters.sellerId }),
          ...(filters.originId && { contactSourceId: filters.originId }),
        },
      },
      include: {
        product: {
          select: {
            sectorId: true,
            // O produto terceirizado conta como terceirizado no setor dele
            isOutsourced: true,
          },
        },
        // O material de venda direta entra no setor dele (PO, 14/10/2026)
        material: { select: { sectorId: true } },
        // As linhas de cobrança, cada uma com o setor dela (27/11/2026)
        items: {
          select: {
            totalValue: true,
            productItem: { select: { sectorId: true } },
          },
        },
        // O item se reparte pelos setores das etapas (ORC-11; 01/01/2027)
        snapshot: { select: { data: true } },
        // A linha acrescentada vai para o setor dela
        lines: {
          select: {
            kind: true,
            price: true,
            cost: true,
            sectorId: true,
            resolved: true,
            process: { select: { sectorId: true } },
            product: { select: { sectorId: true } },
          },
        },
      },
    });

    const sectorTotals: Record<
      string,
      {
        id: string;
        name: string;
        icon: string;
        value: number;
        cost: number;
        unknown: number;
        material: SectorPortion;
        outsourced: SectorPortion;
        isActive: boolean;
      }
    > = {};

    companySectors.forEach((sector) => {
      sectorTotals[sector.id] = {
        id: sector.id,
        name: sector.name,
        icon: sector.icon || '',
        value: 0,
        cost: 0,
        unknown: 0,
        material: { value: 0, cost: 0 },
        outsourced: { value: 0, cost: 0 },
        isActive: sector.isActive,
      };
    });

    // Aggregate sales by sector
    let generalTotal = 0;
    let generalCost = 0;
    // A venda sem custo conhecido, com ou sem setor (02/01/2027)
    let generalUnknown = 0;
    // O material e o terceirizado de todas as vendas, com ou sem setor
    const generalMaterial = { value: 0, cost: 0 };
    const generalOutsourced = { value: 0, cost: 0 };
    const sumInto = (total: SectorPortion, part: SectorPortion) => {
      total.value += part.value;
      total.cost += part.cost;
    };

    orderProducts.forEach((qp) => {
      generalTotal += qp.finalValue ?? qp.totalValue ?? 0;
      generalCost += soldItemCost(qp) ?? 0;
      generalUnknown += soldItemUnknownCostValue(qp);
      for (const share of sectorSharesOf(qp)) {
        sumInto(generalMaterial, share.material);
        sumInto(generalOutsourced, share.outsourced);
        const sector = sectorTotals[share.sectorId];
        if (!sector) continue;
        sector.value += share.value;
        sector.cost += share.cost;
        sector.unknown += share.unknown ?? 0;
        sumInto(sector.material, share.material);
        sumInto(sector.outsourced, share.outsourced);
      }
    });

    // O trabalho do setor é o que sobra depois do material e do terceirizado
    const portions = (
      value: number,
      cost: number,
      material: SectorPortion,
      outsourced: SectorPortion,
    ) => {
      const round = (part: SectorPortion) => ({
        value: Math.round(part.value),
        cost: Math.round(part.cost),
      });
      return {
        work: round({
          value: Math.max(0, value - material.value - outsourced.value),
          cost: Math.max(0, cost - material.cost - outsourced.cost),
        }),
        material: round(material),
        outsourced: round(outsourced),
      };
    };

    // O setor inativo só aparece quando teve venda no período
    // Na ordem que a empresa arrumou na tela de Setores (a da consulta)
    const sectors = companySectors
      .map((sector) => sectorTotals[sector.id])
      .filter(
        (sector) =>
          sector.isActive ||
          sector.value !== 0 ||
          (withCost && sector.cost !== 0),
      )
      .map(({ cost, unknown, material, outsourced, ...sector }) =>
        withCost
          ? {
              ...sector,
              cost: Math.round(cost),
              result: Math.round(sector.value - cost),
              ...portions(sector.value, cost, material, outsourced),
              unknownCostValue: Math.round(unknown),
            }
          : sector,
      );

    if (!withCost) return { sectors, generalTotal };
    const general = portions(
      generalTotal,
      generalCost,
      generalMaterial,
      generalOutsourced,
    );
    return {
      sectors,
      generalTotal,
      generalCost: Math.round(generalCost),
      generalResult: Math.round(generalTotal - generalCost),
      generalUnknownCostValue: Math.round(generalUnknown),
      generalWork: general.work,
      generalMaterial: general.material,
      generalOutsourced: general.outsourced,
    };
  }

  async getSectorResultsPdfData(
    companyId: string,
    filters: SalesReportFilterDto,
    options: ReportCostOptions = {},
  ) {
    const sectorData = await this.getSectorResults(companyId, filters, options);

    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      include: { address: true },
    });

    const companyAddress = company?.address?.[0];

    return {
      company: {
        name: company?.name,
        cnpj: company?.cnpj,
        logoUrl: company?.logoUrl,
        headerImageUrl: company?.headerImageUrl,
        email: company?.email,
        siteUrl: company?.siteUrl,
        phone: company?.phone,
        address: companyAddress
          ? {
              street: companyAddress.street,
              number: companyAddress.number,
              neighborhood: companyAddress.neighborhood,
              city: companyAddress.city,
              state: companyAddress.state,
            }
          : undefined,
        socialNetworks: {
          instagram: company?.instagram,
          facebook: company?.facebook,
          linkedin: company?.linkedin,
        },
      },
      ...sectorData,
    };
  }

  // ============== FINANCIAL REPORT METHODS ==============

  /**
   * O período do relatório financeiro, em dias de calendário — os mesmos
   * do fluxo financeiro (`calendar-day.ts`).
   *
   * As colunas são `dueDate` e `paidDate`. O vencimento é gravado sem hora
   * (meia-noite UTC) e vale pelo próprio dia; a baixa pode ter hora, e aí
   * vale pelo dia de Brasília. Fechar o período só em UTC jogava a baixa
   * feita depois das 21h para o dia seguinte; fechar só em -03:00 tirava a
   * parcela do dia 1º (00:00Z) e punha a do dia 1º do mês seguinte.
   */
  private getFinancialDateRange(filters: {
    startDate?: string;
    endDate?: string;
  }): DayRange {
    const today = todayKey();
    return {
      start: calendarDayOf(filters.startDate) ?? monthStartOf(today),
      end: calendarDayOf(filters.endDate) ?? monthEndOf(today),
    };
  }

  private getInstallmentStatus(installment: {
    paidDate: Date | null;
    provisionDate: Date | null;
    dueDate: Date;
    status: string;
  }): 'received' | 'confirmed' | 'to_receive' | 'overdue' {
    if (installment.status === 'PAID' || installment.paidDate)
      return 'received';
    if (installment.status === 'PROVISIONED' || installment.provisionDate)
      return 'confirmed';
    if (isBeforeDay(installment.dueDate, todayKey())) return 'overdue';
    return 'to_receive';
  }

  /**
   * As parcelas vencidas com o vencimento fora do período (Maicol,
   * 31/12/2026). O relatório mostra o vencido do período; o painel, tudo o
   * que está vencido. Com este número ao lado, a pessoa soma os dois e
   * chega no total do painel.
   */
  private overdueOutsideWhere(days: DayRange) {
    return {
      // Em aberto, como o `getInstallmentStatus` entende o vencido
      status: { notIn: ['CANCELED', 'PAID', 'PROVISIONED'] as PaymentStatus[] },
      paidDate: null,
      provisionDate: null,
      ...beforeCalendarDayWhere('dueDate', todayKey()),
      NOT: inDays('dueDate', days),
    };
  }

  async getFinancialSummary(
    companyId: string,
    filters: FinancialReportFilterDto,
  ) {
    const days = this.getFinancialDateRange(filters);
    const isReceitas = filters.tab !== 'despesas';

    if (isReceitas) {
      const installments = await this.prisma.receivableInstallment.findMany({
        where: {
          receivable: {
            companyId,
            status: { not: 'CANCELED' },
            ...(filters.clientId && { clientId: filters.clientId }),
          },
          // A parcela cancelada de um título ativo não é esperada (a O.S.
          // cancelada com parte recebida mantém o título e cancela o que faltava)
          status: { not: 'CANCELED' },
          OR: [inDays('dueDate', days), inDays('paidDate', days)],
        },
      });

      const result = {
        received: 0,
        confirmed: 0,
        toReceive: 0,
        overdue: 0,
        receivedCount: 0,
        confirmedCount: 0,
        toReceiveCount: 0,
        overdueCount: 0,
        overdueOutside: 0,
        overdueOutsideCount: 0,
      };

      installments.forEach((inst) => {
        const status = this.getInstallmentStatus(inst);
        // O realizado e o que foi pago. O fallback para `amount` mascarava
        // parcela marcada como paga sem valor registrado, inflando o card
        // de recebidos/pagos com o valor de face da parcela.
        const valorPago = inst.paidAmount ?? 0;
        const valorPrevisto = installmentValueOf(inst);
        const isPaidInPeriod = inCalendarDays(inst.paidDate, days);
        const isDueInPeriod = inCalendarDays(inst.dueDate, days);

        if (status === 'received') {
          if (isPaidInPeriod) {
            result.received += valorPago;
            result.receivedCount++;
          }
        } else if (isDueInPeriod) {
          if (status === 'confirmed') {
            result.confirmed += valorPrevisto;
            result.confirmedCount++;
          } else if (status === 'overdue') {
            result.overdue += valorPrevisto;
            result.overdueCount++;
          } else {
            result.toReceive += valorPrevisto;
            result.toReceiveCount++;
          }
        }
      });

      const outside = await this.prisma.receivableInstallment.findMany({
        where: {
          receivable: {
            companyId,
            status: { not: 'CANCELED' },
            ...(filters.clientId && { clientId: filters.clientId }),
          },
          ...this.overdueOutsideWhere(days),
        },
        select: { amount: true, additionalFee: true },
      });
      result.overdueOutside = outside.reduce(
        (sum, inst) => sum + installmentValueOf(inst),
        0,
      );
      result.overdueOutsideCount = outside.length;

      return result;
    } else {
      const installments = await this.prisma.payableInstallment.findMany({
        where: {
          payable: {
            companyId,
            status: { not: 'CANCELED' },
            ...(filters.clientId && { supplierId: filters.clientId }),
          },
          // A parcela cancelada de um título ativo não é esperada (a O.S.
          // cancelada com parte recebida mantém o título e cancela o que faltava)
          status: { not: 'CANCELED' },
          OR: [inDays('dueDate', days), inDays('paidDate', days)],
        },
      });

      const result = {
        received: 0,
        confirmed: 0,
        toReceive: 0,
        overdue: 0,
        receivedCount: 0,
        confirmedCount: 0,
        toReceiveCount: 0,
        overdueCount: 0,
        overdueOutside: 0,
        overdueOutsideCount: 0,
      };

      installments.forEach((inst) => {
        const status = this.getInstallmentStatus(inst);
        // O realizado e o que foi pago. O fallback para `amount` mascarava
        // parcela marcada como paga sem valor registrado, inflando o card
        // de recebidos/pagos com o valor de face da parcela.
        const valorPago = inst.paidAmount ?? 0;
        const valorPrevisto = installmentValueOf(inst);
        const isPaidInPeriod = inCalendarDays(inst.paidDate, days);
        const isDueInPeriod = inCalendarDays(inst.dueDate, days);

        if (status === 'received') {
          if (isPaidInPeriod) {
            result.received += valorPago;
            result.receivedCount++;
          }
        } else if (isDueInPeriod) {
          if (status === 'confirmed') {
            result.confirmed += valorPrevisto;
            result.confirmedCount++;
          } else if (status === 'overdue') {
            result.overdue += valorPrevisto;
            result.overdueCount++;
          } else {
            result.toReceive += valorPrevisto;
            result.toReceiveCount++;
          }
        }
      });

      const outside = await this.prisma.payableInstallment.findMany({
        where: {
          payable: {
            companyId,
            status: { not: 'CANCELED' },
            ...(filters.clientId && { supplierId: filters.clientId }),
          },
          ...this.overdueOutsideWhere(days),
        },
        select: { amount: true, additionalFee: true },
      });
      result.overdueOutside = outside.reduce(
        (sum, inst) => sum + installmentValueOf(inst),
        0,
      );
      result.overdueOutsideCount = outside.length;

      return result;
    }
  }

  async getFinancialChart(
    companyId: string,
    filters: FinancialReportFilterDto,
  ) {
    const days = this.getFinancialDateRange(filters);
    const isReceitas = filters.tab !== 'despesas';

    const installments = isReceitas
      ? await this.prisma.receivableInstallment.findMany({
          where: {
            receivable: {
              companyId,
              status: { not: 'CANCELED' },
              ...(filters.clientId && { clientId: filters.clientId }),
            },
            // A parcela cancelada de um título ativo não é esperada (a O.S.
            // cancelada com parte recebida mantém o título e cancela o que faltava)
            status: { not: 'CANCELED' },
            OR: [inDays('dueDate', days), inDays('paidDate', days)],
          },
        })
      : await this.prisma.payableInstallment.findMany({
          where: {
            payable: {
              companyId,
              status: { not: 'CANCELED' },
              ...(filters.clientId && { supplierId: filters.clientId }),
            },
            // A parcela cancelada de um título ativo não é esperada (a O.S.
            // cancelada com parte recebida mantém o título e cancela o que faltava)
            status: { not: 'CANCELED' },
            OR: [inDays('dueDate', days), inDays('paidDate', days)],
          },
        });

    // Group by day
    const dailyData: Record<
      string,
      {
        date: string;
        label: string;
        received: number;
        confirmed: number;
        toReceive: number;
        overdue: number;
        receivedCount: number;
        confirmedCount: number;
        toReceiveCount: number;
        overdueCount: number;
      }
    > = {};

    installments.forEach((inst: any) => {
      const status = this.getInstallmentStatus(inst);
      const isPaidInPeriod = inCalendarDays(inst.paidDate, days);
      const isDueInPeriod = inCalendarDays(inst.dueDate, days);

      // Se for recebido, plotamos no dia do recebimento (se caiu dentro do período)
      // Se não, plotamos no dia do vencimento (se caiu dentro do período)
      let targetDate: Date | null = null;
      let validAction = false;

      if (status === 'received') {
        if (isPaidInPeriod) {
          targetDate = inst.paidDate;
          validAction = true;
        }
      } else if (isDueInPeriod) {
        targetDate = inst.dueDate;
        validAction = true;
      }

      if (!validAction || !targetDate) return;

      const dayKey = calendarDayKey(targetDate);
      const label = format(labelDate(dayKey), 'd/MMM', { locale: ptBR });

      if (!dailyData[dayKey]) {
        dailyData[dayKey] = {
          date: dayKey,
          label,
          received: 0,
          confirmed: 0,
          toReceive: 0,
          overdue: 0,
          receivedCount: 0,
          confirmedCount: 0,
          toReceiveCount: 0,
          overdueCount: 0,
        };
      }

      const key = status === 'to_receive' ? 'toReceive' : status;
      const amount = inst.paidAmount || installmentValueOf(inst);
      dailyData[dayKey][key] += amount;
      const countKey = `${key}Count` as keyof (typeof dailyData)[string];
      (dailyData[dayKey][countKey] as number) += 1;
    });

    const todayStr = todayKey();
    const result = Object.values(dailyData)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((item) => {
        if (item.date >= todayStr) {
          return {
            ...item,
            overdue: null,
            overdueCount: null,
          };
        }
        return item;
      });

    return result;
  }

  async getFinancialPdfData(
    companyId: string,
    filters: FinancialReportFilterDto,
  ) {
    const days = this.getFinancialDateRange(filters);
    const isReceitas = filters.tab !== 'despesas';
    const statusFilter = filters.status || 'all';

    // Get company info
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      include: { address: true },
    });

    if (isReceitas) {
      const where: any = {
        receivable: {
          companyId,
          status: { not: 'CANCELED' },
          ...(filters.clientId && { clientId: filters.clientId }),
        },
        // A parcela cancelada de um título ativo não é esperada (a O.S.
        // cancelada com parte recebida mantém o título e cancela o que faltava)
        status: { not: 'CANCELED' },
        OR: [inDays('dueDate', days), inDays('paidDate', days)],
      };

      if (statusFilter === 'received') where.status = 'PAID';
      else if (statusFilter === 'confirmed') where.status = 'PROVISIONED';

      const allInstallments = await this.prisma.receivableInstallment.findMany({
        where,
        include: {
          receivable: {
            include: {
              client: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: this.getFinancialOrderBy(filters.orderBy),
      });

      let records = allInstallments
        .map((inst) => {
          const computedStatus = this.getInstallmentStatus(inst);
          const isPaidInPeriod = inCalendarDays(inst.paidDate, days);
          const isDueInPeriod =
            inst.dueDate && inCalendarDays(inst.dueDate, days);

          let validAction = false;
          if (computedStatus === 'received') {
            if (isPaidInPeriod) validAction = true;
          } else if (isDueInPeriod) {
            validAction = true;
          }

          if (!validAction) return null;

          return {
            id: inst.id,
            clientId: inst.receivable.clientId || '',
            clientName: inst.receivable.client?.name || 'Não informado',
            description: inst.receivable.description || 'Sem descrição',
            dueDate: inst.dueDate ? calendarDateBR(inst.dueDate) : null,
            receivedDate: inst.paidDate ? calendarDateBR(inst.paidDate) : null,
            value: inst.paidAmount || installmentValueOf(inst),
            status: computedStatus,
          };
        })
        .filter(Boolean) as any[];

      if (statusFilter === 'to_receive') {
        records = records.filter((r) => r.status === 'to_receive');
      } else if (statusFilter === 'overdue') {
        records = records.filter((r) => r.status === 'overdue');
      }

      const totalValue = records.reduce((sum, r) => sum + r.value, 0);

      // Group by client
      const groupsMap: Record<
        string,
        {
          clientId: string;
          clientName: string;
          records: typeof records;
          total: number;
        }
      > = {};

      records.forEach((r) => {
        if (!groupsMap[r.clientId]) {
          groupsMap[r.clientId] = {
            clientId: r.clientId,
            clientName: r.clientName,
            records: [],
            total: 0,
          };
        }
        groupsMap[r.clientId].records.push({
          ...r,
          percentage: 0,
        } as any);
        groupsMap[r.clientId].total += r.value;
      });

      const groups = Object.values(groupsMap).map((g) => {
        const groupPct =
          totalValue > 0
            ? parseFloat(((g.total / totalValue) * 100).toFixed(1))
            : 0;
        return {
          clientId: g.clientId,
          clientName: g.clientName,
          count: g.records.length,
          total: g.total,
          percentage: groupPct,
          records: g.records.map((r) => ({
            ...r,
            percentage:
              totalValue > 0
                ? parseFloat(((r.value / totalValue) * 100).toFixed(1))
                : 0,
          })),
        };
      });

      const companyAddress = company?.address?.[0];

      return {
        company: {
          name: company?.name,
          cnpj: company?.cnpj,
          logoUrl: company?.logoUrl,
          headerImageUrl: company?.headerImageUrl,
          email: company?.email,
          siteUrl: company?.siteUrl,
          phone: company?.phone,
          address: companyAddress
            ? {
                street: companyAddress.street,
                number: companyAddress.number,
                neighborhood: companyAddress.neighborhood,
                city: companyAddress.city,
                state: companyAddress.state,
              }
            : undefined,
          socialNetworks: {
            instagram: company?.instagram,
            facebook: company?.facebook,
            linkedin: company?.linkedin,
          },
        },
        tab: filters.tab || 'receitas',
        status: statusFilter !== 'all' ? statusFilter : '',
        totalValue,
        totalPercentage: 100,
        groups,
      };
    } else {
      // Despesas
      const where: any = {
        payable: {
          companyId,
          status: { not: 'CANCELED' },
          ...(filters.clientId && { supplierId: filters.clientId }),
        },
        // A parcela cancelada de um título ativo não é esperada (a O.S.
        // cancelada com parte recebida mantém o título e cancela o que faltava)
        status: { not: 'CANCELED' },
        OR: [inDays('dueDate', days), inDays('paidDate', days)],
      };

      if (statusFilter === 'received') where.status = 'PAID';
      else if (statusFilter === 'confirmed') where.status = 'PROVISIONED';

      const allInstallments = await this.prisma.payableInstallment.findMany({
        where,
        include: {
          payable: {
            include: {
              supplier: { select: { id: true, name: true } },
              client: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: this.getFinancialOrderBy(filters.orderBy),
      });

      let records = allInstallments
        .map((inst) => {
          const computedStatus = this.getInstallmentStatus(inst);
          const isPaidInPeriod = inCalendarDays(inst.paidDate, days);
          const isDueInPeriod =
            inst.dueDate && inCalendarDays(inst.dueDate, days);

          let validAction = false;
          if (computedStatus === 'received') {
            if (isPaidInPeriod) validAction = true;
          } else if (isDueInPeriod) {
            validAction = true;
          }

          if (!validAction) return null;

          const entityName =
            inst.payable.supplier?.name ||
            inst.payable.client?.name ||
            'Não informado';
          const entityId =
            inst.payable.supplierId || inst.payable.clientId || '';
          return {
            id: inst.id,
            clientId: entityId,
            clientName: entityName,
            description: inst.payable.description || 'Sem descrição',
            dueDate: inst.dueDate ? calendarDateBR(inst.dueDate) : null,
            receivedDate: inst.paidDate ? calendarDateBR(inst.paidDate) : null,
            value: inst.paidAmount || installmentValueOf(inst),
            status: computedStatus,
          };
        })
        .filter(Boolean) as any[];

      if (statusFilter === 'to_receive') {
        records = records.filter((r) => r.status === 'to_receive');
      } else if (statusFilter === 'overdue') {
        records = records.filter((r) => r.status === 'overdue');
      }

      const totalValue = records.reduce((sum, r) => sum + r.value, 0);

      const groupsMap: Record<
        string,
        {
          clientId: string;
          clientName: string;
          records: typeof records;
          total: number;
        }
      > = {};

      records.forEach((r) => {
        if (!groupsMap[r.clientId]) {
          groupsMap[r.clientId] = {
            clientId: r.clientId,
            clientName: r.clientName,
            records: [],
            total: 0,
          };
        }
        groupsMap[r.clientId].records.push({
          ...r,
          percentage: 0,
        } as any);
        groupsMap[r.clientId].total += r.value;
      });

      const groups = Object.values(groupsMap).map((g) => {
        const groupPct =
          totalValue > 0
            ? parseFloat(((g.total / totalValue) * 100).toFixed(1))
            : 0;
        return {
          clientId: g.clientId,
          clientName: g.clientName,
          count: g.records.length,
          total: g.total,
          percentage: groupPct,
          records: g.records.map((r) => ({
            ...r,
            percentage:
              totalValue > 0
                ? parseFloat(((r.value / totalValue) * 100).toFixed(1))
                : 0,
          })),
        };
      });

      const companyAddress = company?.address?.[0];

      return {
        company: {
          name: company?.name,
          cnpj: company?.cnpj,
          logoUrl: company?.logoUrl,
          headerImageUrl: company?.headerImageUrl,
          email: company?.email,
          siteUrl: company?.siteUrl,
          phone: company?.phone,
          address: companyAddress
            ? {
                street: companyAddress.street,
                number: companyAddress.number,
                neighborhood: companyAddress.neighborhood,
                city: companyAddress.city,
                state: companyAddress.state,
              }
            : undefined,
          socialNetworks: {
            instagram: company?.instagram,
            facebook: company?.facebook,
            linkedin: company?.linkedin,
          },
        },
        tab: filters.tab || 'despesas',
        status: statusFilter !== 'all' ? statusFilter : '',
        totalValue,
        totalPercentage: 100,
        groups,
      };
    }
  }

  async getAdvancedFinancialPdfData(
    companyId: string,
    filters: AdvancedFinancialReportFilterDto,
  ) {
    const days = this.getFinancialDateRange(filters);
    const isReceitas = filters.tab !== 'despesas';
    const statusFilter = filters.status || 'all';
    const periodType = filters.periodType || 'dueDate';
    const includeTransfers = filters.includeTransfers !== 'no';

    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      include: { address: true },
    });

    // O filtro da parcela. Por emissão a data é do título e entra no filtro
    // dele (`titlePeriod`): devolver aqui um `receivable`/`payable` próprio
    // trocava o filtro do título inteiro e derrubava o da empresa.
    const buildDateFilter = () => {
      switch (periodType) {
        case 'emission':
          return {};
        case 'payment':
          return inDays('paidDate', days);
        case 'cancel':
          return inDays('dueDate', days);
        case 'dueDate':
        default:
          return inDays('dueDate', days);
      }
    };
    const titlePeriod =
      periodType === 'emission' ? inDays('referenceDate', days) : {};
    // A parcela cancelada de um título ativo só aparece na lista de cancelados
    const liveInstallment =
      periodType === 'cancel' ? {} : { status: { not: 'CANCELED' } };

    if (isReceitas) {
      const receivableWhere: any = {
        companyId,
        ...(periodType === 'cancel'
          ? { status: 'CANCELED' }
          : { status: { not: 'CANCELED' } }),
      };

      if (!includeTransfers) {
        receivableWhere.financialType = 'MAIN';
      }
      if (filters.natureId) {
        receivableWhere.natureId = filters.natureId;
      }
      if (filters.clientId) {
        receivableWhere.clientId = filters.clientId;
      }

      const where: any = {
        receivable: { ...receivableWhere, ...titlePeriod },
        ...liveInstallment,
        ...buildDateFilter(),
      };

      if (filters.bankAccountId) {
        where.bankAccountId = filters.bankAccountId;
      }
      if (filters.paymentConditionId) {
        where.paymentConditionId = filters.paymentConditionId;
      }

      if (statusFilter === 'received') where.status = 'PAID';
      else if (statusFilter === 'confirmed') where.status = 'PROVISIONED';

      const allInstallments = await this.prisma.receivableInstallment.findMany({
        where,
        include: {
          receivable: {
            include: {
              client: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: this.getFinancialOrderBy(filters.orderBy),
      });

      let records = allInstallments.map((inst) => {
        const computedStatus = this.getInstallmentStatus(inst);
        return {
          id: inst.id,
          clientId: inst.receivable.clientId || '',
          clientName: inst.receivable.client?.name || 'Não informado',
          description: inst.receivable.description || 'Sem descrição',
          dueDate: inst.dueDate ? calendarDateBR(inst.dueDate) : null,
          receivedDate: inst.paidDate ? calendarDateBR(inst.paidDate) : null,
          value: inst.paidAmount || installmentValueOf(inst),
          status: computedStatus,
        };
      });

      if (statusFilter === 'to_receive') {
        records = records.filter((r) => r.status === 'to_receive');
      } else if (statusFilter === 'overdue') {
        records = records.filter((r) => r.status === 'overdue');
      }

      const totalValue = records.reduce((sum, r) => sum + r.value, 0);

      const groupsMap: Record<
        string,
        {
          clientId: string;
          clientName: string;
          records: typeof records;
          total: number;
        }
      > = {};

      records.forEach((r) => {
        if (!groupsMap[r.clientId]) {
          groupsMap[r.clientId] = {
            clientId: r.clientId,
            clientName: r.clientName,
            records: [],
            total: 0,
          };
        }
        groupsMap[r.clientId].records.push({
          ...r,
          percentage: 0,
        } as any);
        groupsMap[r.clientId].total += r.value;
      });

      const groups = Object.values(groupsMap).map((g) => {
        const groupPct =
          totalValue > 0
            ? parseFloat(((g.total / totalValue) * 100).toFixed(1))
            : 0;
        return {
          clientId: g.clientId,
          clientName: g.clientName,
          count: g.records.length,
          total: g.total,
          percentage: groupPct,
          records: g.records.map((r) => ({
            ...r,
            percentage:
              totalValue > 0
                ? parseFloat(((r.value / totalValue) * 100).toFixed(1))
                : 0,
          })),
        };
      });

      const companyAddress = company?.address?.[0];

      return {
        company: {
          name: company?.name,
          cnpj: company?.cnpj,
          logoUrl: company?.logoUrl,
          headerImageUrl: company?.headerImageUrl,
          email: company?.email,
          siteUrl: company?.siteUrl,
          phone: company?.phone,
          address: companyAddress
            ? {
                street: companyAddress.street,
                number: companyAddress.number,
                neighborhood: companyAddress.neighborhood,
                city: companyAddress.city,
                state: companyAddress.state,
              }
            : undefined,
          socialNetworks: {
            instagram: company?.instagram,
            facebook: company?.facebook,
            linkedin: company?.linkedin,
          },
        },
        tab: filters.tab || 'receitas',
        status: statusFilter !== 'all' ? statusFilter : '',
        totalValue,
        totalPercentage: 100,
        groups,
      };
    } else {
      // Despesas
      const payableWhere: any = {
        companyId,
        ...(periodType === 'cancel'
          ? { status: 'CANCELED' }
          : { status: { not: 'CANCELED' } }),
      };

      if (!includeTransfers) {
        payableWhere.financialType = 'MAIN';
      }
      if (filters.natureId) {
        payableWhere.natureId = filters.natureId;
      }
      if (filters.clientId) {
        payableWhere.supplierId = filters.clientId;
      }

      const where: any = {
        payable: { ...payableWhere, ...titlePeriod },
        ...liveInstallment,
        ...buildDateFilter(),
      };

      if (filters.bankAccountId) {
        where.bankAccountId = filters.bankAccountId;
      }
      if (filters.paymentConditionId) {
        where.paymentConditionId = filters.paymentConditionId;
      }

      if (statusFilter === 'received') where.status = 'PAID';
      else if (statusFilter === 'confirmed') where.status = 'PROVISIONED';

      const allInstallments = await this.prisma.payableInstallment.findMany({
        where,
        include: {
          payable: {
            include: {
              supplier: { select: { id: true, name: true } },
              client: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: this.getFinancialOrderBy(filters.orderBy),
      });

      let records = allInstallments.map((inst) => {
        const computedStatus = this.getInstallmentStatus(inst);
        const entityName =
          inst.payable.supplier?.name ||
          inst.payable.client?.name ||
          'Não informado';
        const entityId = inst.payable.supplierId || inst.payable.clientId || '';
        return {
          id: inst.id,
          clientId: entityId,
          clientName: entityName,
          description: inst.payable.description || 'Sem descrição',
          dueDate: inst.dueDate ? calendarDateBR(inst.dueDate) : null,
          receivedDate: inst.paidDate ? calendarDateBR(inst.paidDate) : null,
          value: inst.paidAmount || installmentValueOf(inst),
          status: computedStatus,
        };
      });

      if (statusFilter === 'to_receive') {
        records = records.filter((r) => r.status === 'to_receive');
      } else if (statusFilter === 'overdue') {
        records = records.filter((r) => r.status === 'overdue');
      }

      const totalValue = records.reduce((sum, r) => sum + r.value, 0);

      const groupsMap: Record<
        string,
        {
          clientId: string;
          clientName: string;
          records: typeof records;
          total: number;
        }
      > = {};

      records.forEach((r) => {
        if (!groupsMap[r.clientId]) {
          groupsMap[r.clientId] = {
            clientId: r.clientId,
            clientName: r.clientName,
            records: [],
            total: 0,
          };
        }
        groupsMap[r.clientId].records.push({
          ...r,
          percentage: 0,
        } as any);
        groupsMap[r.clientId].total += r.value;
      });

      const groups = Object.values(groupsMap).map((g) => {
        const groupPct =
          totalValue > 0
            ? parseFloat(((g.total / totalValue) * 100).toFixed(1))
            : 0;
        return {
          clientId: g.clientId,
          clientName: g.clientName,
          count: g.records.length,
          total: g.total,
          percentage: groupPct,
          records: g.records.map((r) => ({
            ...r,
            percentage:
              totalValue > 0
                ? parseFloat(((r.value / totalValue) * 100).toFixed(1))
                : 0,
          })),
        };
      });

      const companyAddress = company?.address?.[0];

      return {
        company: {
          name: company?.name,
          cnpj: company?.cnpj,
          logoUrl: company?.logoUrl,
          headerImageUrl: company?.headerImageUrl,
          email: company?.email,
          siteUrl: company?.siteUrl,
          phone: company?.phone,
          address: companyAddress
            ? {
                street: companyAddress.street,
                number: companyAddress.number,
                neighborhood: companyAddress.neighborhood,
                city: companyAddress.city,
                state: companyAddress.state,
              }
            : undefined,
          socialNetworks: {
            instagram: company?.instagram,
            facebook: company?.facebook,
            linkedin: company?.linkedin,
          },
        },
        tab: filters.tab || 'despesas',
        status: statusFilter !== 'all' ? statusFilter : '',
        totalValue,
        totalPercentage: 100,
        groups,
      };
    }
  }

  async getFinancialTable(
    companyId: string,
    filters: FinancialReportFilterDto,
  ) {
    const days = this.getFinancialDateRange(filters);
    const isReceitas = filters.tab !== 'despesas';
    const page = filters.page || 1;
    const limit = filters.limit || 10;
    const groupBy = filters.groupBy || 'none';
    const statusFilter = filters.status || 'all';
    const isGrouped = groupBy === 'client';

    if (isReceitas) {
      // Build where clause
      const where: any = {
        receivable: {
          companyId,
          status: { not: 'CANCELED' },
          ...(filters.clientId && { clientId: filters.clientId }),
        },
        // A parcela cancelada de um título ativo não é esperada (a O.S.
        // cancelada com parte recebida mantém o título e cancela o que faltava)
        status: { not: 'CANCELED' },
        OR: [inDays('dueDate', days), inDays('paidDate', days)],
      };

      // Apply status filter at DB level where possible
      // Note: 'overdue' and 'to_receive' use runtime check (getInstallmentStatus)
      // because DB status may still be PENDING for overdue installments
      if (statusFilter === 'received') {
        where.status = 'PAID';
      } else if (statusFilter === 'confirmed') {
        where.status = 'PROVISIONED';
      }

      const allInstallments = await this.prisma.receivableInstallment.findMany({
        where,
        include: {
          receivable: {
            include: {
              client: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: this.getFinancialOrderBy(filters.orderBy),
      });

      // Map records WITHOUT percentage (calculated after filtering)
      let records = allInstallments
        .map((inst) => {
          const computedStatus = this.getInstallmentStatus(inst);
          const isPaidInPeriod = inCalendarDays(inst.paidDate, days);
          const isDueInPeriod =
            inst.dueDate && inCalendarDays(inst.dueDate, days);

          let validAction = false;
          if (computedStatus === 'received') {
            if (isPaidInPeriod) validAction = true;
          } else if (isDueInPeriod) {
            validAction = true;
          }

          if (!validAction) return null;

          return {
            id: inst.id,
            clientId: inst.receivable.clientId || '',
            clientName: inst.receivable.client?.name || 'Não informado',
            description: inst.receivable.description || 'Sem descrição',
            dueDate: inst.dueDate ? calendarDateBR(inst.dueDate) : null,
            receivedDate: inst.paidDate ? calendarDateBR(inst.paidDate) : null,
            value: inst.paidAmount || installmentValueOf(inst),
            percentage: 0,
            status: computedStatus,
          };
        })
        .filter(Boolean) as any[];

      // Post-filter for statuses that require runtime check
      if (statusFilter === 'to_receive') {
        records = records.filter((r) => r.status === 'to_receive');
      } else if (statusFilter === 'overdue') {
        records = records.filter((r) => r.status === 'overdue');
      } else if (
        statusFilter !== 'all' &&
        statusFilter !== 'received' &&
        statusFilter !== 'confirmed'
      ) {
        records = records.filter((r) => r.status === statusFilter);
      }

      // Calculate totalValue ONCE from filtered records
      const totalValue = records.reduce((sum, r) => sum + r.value, 0);
      const totalCount = records.length;

      if (isGrouped) {
        // Group by client
        const groupsMap: Record<
          string,
          { clientId: string; clientName: string; records: typeof records }
        > = {};

        records.forEach((r) => {
          if (!groupsMap[r.clientId]) {
            groupsMap[r.clientId] = {
              clientId: r.clientId,
              clientName: r.clientName,
              records: [],
            };
          }
          groupsMap[r.clientId].records.push(r);
        });

        const allGroups = Object.values(groupsMap).map((g) => ({
          clientId: g.clientId,
          clientName: g.clientName,
          count: g.records.length,
          total: g.records.reduce((sum, r) => sum + r.value, 0),
          records: g.records,
        }));

        // Paginate at GROUP level (like sales report)
        const totalGroups = allGroups.length;
        const groups = allGroups.slice((page - 1) * limit, page * limit);

        return {
          grouped: true,
          records: [],
          groups,
          totalCount,
          totalValue,
          pagination: {
            page,
            totalPages: Math.ceil(totalGroups / limit),
            totalRecords: totalGroups,
          },
        };
      } else {
        const paginatedRecords = records.slice(
          (page - 1) * limit,
          page * limit,
        );
        return {
          grouped: false,
          records: paginatedRecords,
          totalCount,
          totalValue,
          pagination: {
            page,
            totalPages: Math.ceil(totalCount / limit),
            totalRecords: totalCount,
          },
        };
      }
    } else {
      // Despesas (Payable)
      const where: any = {
        payable: {
          companyId,
          status: { not: 'CANCELED' },
          ...(filters.clientId && { supplierId: filters.clientId }),
        },
        // A parcela cancelada de um título ativo não é esperada (a O.S.
        // cancelada com parte recebida mantém o título e cancela o que faltava)
        status: { not: 'CANCELED' },
        OR: [inDays('dueDate', days), inDays('paidDate', days)],
      };

      // Note: 'overdue' and 'to_receive' use runtime check
      if (statusFilter === 'received') {
        where.status = 'PAID';
      } else if (statusFilter === 'confirmed') {
        where.status = 'PROVISIONED';
      }

      const allInstallments = await this.prisma.payableInstallment.findMany({
        where,
        include: {
          payable: {
            include: {
              supplier: { select: { id: true, name: true } },
              client: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: this.getFinancialOrderBy(filters.orderBy),
      });

      // Map records WITHOUT percentage
      let records = allInstallments
        .map((inst) => {
          const computedStatus = this.getInstallmentStatus(inst);
          const isPaidInPeriod = inCalendarDays(inst.paidDate, days);
          const isDueInPeriod =
            inst.dueDate && inCalendarDays(inst.dueDate, days);

          let validAction = false;
          if (computedStatus === 'received') {
            if (isPaidInPeriod) validAction = true;
          } else if (isDueInPeriod) {
            validAction = true;
          }

          if (!validAction) return null;

          const entityName =
            inst.payable.supplier?.name ||
            inst.payable.client?.name ||
            'Não informado';
          const entityId =
            inst.payable.supplierId || inst.payable.clientId || '';

          return {
            id: inst.id,
            clientId: entityId,
            clientName: entityName,
            description: inst.payable.description || 'Sem descrição',
            dueDate: inst.dueDate ? calendarDateBR(inst.dueDate) : null,
            receivedDate: inst.paidDate ? calendarDateBR(inst.paidDate) : null,
            value: inst.paidAmount || installmentValueOf(inst),
            percentage: 0,
            status: computedStatus,
          };
        })
        .filter(Boolean) as any[];

      if (statusFilter === 'to_receive') {
        records = records.filter((r) => r.status === 'to_receive');
      } else if (statusFilter === 'overdue') {
        records = records.filter((r) => r.status === 'overdue');
      }

      // Calculate totalValue ONCE from filtered records
      const totalValue = records.reduce((sum, r) => sum + r.value, 0);
      const totalCount = records.length;

      if (isGrouped) {
        const groupsMap: Record<
          string,
          { clientId: string; clientName: string; records: typeof records }
        > = {};

        records.forEach((r) => {
          if (!groupsMap[r.clientId]) {
            groupsMap[r.clientId] = {
              clientId: r.clientId,
              clientName: r.clientName,
              records: [],
            };
          }
          groupsMap[r.clientId].records.push(r);
        });

        const allGroups = Object.values(groupsMap).map((g) => ({
          clientId: g.clientId,
          clientName: g.clientName,
          count: g.records.length,
          total: g.records.reduce((sum, r) => sum + r.value, 0),
          records: g.records,
        }));

        // Paginate at GROUP level
        const totalGroups = allGroups.length;
        const groups = allGroups.slice((page - 1) * limit, page * limit);

        return {
          grouped: true,
          records: [],
          groups,
          totalCount,
          totalValue,
          pagination: {
            page,
            totalPages: Math.ceil(totalGroups / limit),
            totalRecords: totalGroups,
          },
        };
      } else {
        const paginatedRecords = records.slice(
          (page - 1) * limit,
          page * limit,
        );
        return {
          grouped: false,
          records: paginatedRecords,
          totalCount,
          totalValue,
          pagination: {
            page,
            totalPages: Math.ceil(totalCount / limit),
            totalRecords: totalCount,
          },
        };
      }
    }
  }

  /**
   * A ordem das parcelas no banco. Termina sempre no `id`: o vencimento, o
   * valor e a data de pagamento se repetem (e a parcela em aberto nem tem
   * data de pagamento), o banco devolvia os empates em qualquer ordem, e ao
   * trocar de página uma linha repetia e outra faltava.
   */
  private getFinancialOrderBy(orderBy?: string): FinancialOrderBy[] {
    const first = ((): FinancialOrderBy => {
      switch (orderBy) {
        case 'saleDate':
          return { createdAt: 'desc' };
        case 'valueDesc':
          return { amount: 'desc' };
        case 'valueAsc':
          return { amount: 'asc' };
        case 'receivedDate':
          return { paidDate: 'desc' };
        default:
          return { dueDate: 'desc' };
      }
    })();
    return [first, { id: 'asc' }];
  }

  // ============== CASH FLOW PDF/EXPORT ==============

  async getCashFlowPdfData(
    companyId: string,
    filters: CashFlowReportFilterDto,
  ) {
    const days = this.getCashFlowDateRange(filters);
    const movement = filters.movement || 'all';

    // Get company info
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      include: { address: true },
    });

    const allRecords: Array<{
      id: string;
      clientName: string;
      description: string;
      dueDate: string;
      value: number;
      type: 'revenue' | 'expense';
    }> = [];

    if (movement !== 'expense') {
      const receivables = await this.prisma.receivableInstallment.findMany({
        where: {
          receivable: { companyId, status: { not: 'CANCELED' } },
          ...inDays('dueDate', days),
          status: { not: 'CANCELED' },
        },
        include: {
          receivable: {
            include: { client: { select: { id: true, name: true } } },
          },
        },
        orderBy: { dueDate: 'asc' },
      });

      allRecords.push(
        ...receivables.map((inst) => ({
          id: inst.id,
          clientName: inst.receivable.client?.name || 'Não informado',
          description: inst.receivable.description || 'Sem descrição',
          dueDate: calendarDateBR(inst.dueDate),
          value: inst.paidAmount || installmentValueOf(inst),
          type: 'revenue' as const,
        })),
      );
    }

    if (movement !== 'revenue') {
      const payables = await this.prisma.payableInstallment.findMany({
        where: {
          payable: { companyId, status: { not: 'CANCELED' } },
          ...inDays('dueDate', days),
          status: { not: 'CANCELED' },
        },
        include: {
          payable: {
            include: {
              supplier: { select: { id: true, name: true } },
              client: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: { dueDate: 'asc' },
      });

      allRecords.push(
        ...payables.map((inst) => ({
          id: inst.id,
          clientName:
            inst.payable.supplier?.name ||
            inst.payable.client?.name ||
            'Não informado',
          description: inst.payable.description || 'Sem descrição',
          dueDate: calendarDateBR(inst.dueDate),
          value: -(inst.paidAmount || installmentValueOf(inst)),
          type: 'expense' as const,
        })),
      );
    }

    const totalAbsValue = allRecords.reduce(
      (sum, r) => sum + Math.abs(r.value),
      0,
    );
    const totalRevenue = allRecords
      .filter((r) => r.type === 'revenue')
      .reduce((sum, r) => sum + r.value, 0);
    const totalExpenses = allRecords
      .filter((r) => r.type === 'expense')
      .reduce((sum, r) => sum + Math.abs(r.value), 0);

    const records = allRecords.map((r) => ({
      ...r,
      percentage:
        totalAbsValue > 0
          ? parseFloat(((Math.abs(r.value) / totalAbsValue) * 100).toFixed(1))
          : 0,
    }));

    // Group by date
    const groupsMap: Record<string, { date: string; records: typeof records }> =
      {};

    records.forEach((r) => {
      if (!groupsMap[r.dueDate]) {
        groupsMap[r.dueDate] = { date: r.dueDate, records: [] };
      }
      groupsMap[r.dueDate].records.push(r);
    });

    const groups = Object.values(groupsMap).map((g) => ({
      date: g.date,
      count: g.records.length,
      total: g.records.reduce((sum, r) => sum + r.value, 0),
      records: g.records,
    }));

    const companyAddress = company?.address?.[0];

    return {
      company: {
        name: company?.name,
        cnpj: company?.cnpj,
        logoUrl: company?.logoUrl,
        headerImageUrl: company?.headerImageUrl,
        email: company?.email,
        siteUrl: company?.siteUrl,
        phone: company?.phone,
        address: companyAddress
          ? {
              street: companyAddress.street,
              number: companyAddress.number,
              neighborhood: companyAddress.neighborhood,
              city: companyAddress.city,
              state: companyAddress.state,
            }
          : undefined,
        socialNetworks: {
          instagram: company?.instagram,
          facebook: company?.facebook,
          linkedin: company?.linkedin,
        },
      },
      totalRevenue,
      totalExpenses,
      totalBalance: totalRevenue - totalExpenses,
      totalCount: records.length,
      groups,
    };
  }

  // ============== CASH FLOW REPORT METHODS ==============

  /**
   * O período da Projeção de caixa, em dias de calendário (como o do
   * relatório financeiro). Sem período: de hoje a sete dias, no dia de
   * Brasília.
   */
  private getCashFlowDateRange(filters: CashFlowReportFilterDto): DayRange {
    const today = todayKey();
    return {
      start: calendarDayOf(filters.startDate) ?? today,
      end: calendarDayOf(filters.endDate) ?? shiftDay(today, 7),
    };
  }

  async getCashFlowSummary(
    companyId: string,
    filters: CashFlowReportFilterDto,
  ) {
    const days = this.getCashFlowDateRange(filters);

    // Get receivable installments (revenue)
    const receivableInstallments =
      await this.prisma.receivableInstallment.findMany({
        where: {
          receivable: { companyId, status: { not: 'CANCELED' } },
          ...inDays('dueDate', days),
          status: { not: 'CANCELED' },
        },
      });

    // Get payable installments (expenses)
    const payableInstallments = await this.prisma.payableInstallment.findMany({
      where: {
        payable: { companyId, status: { not: 'CANCELED' } },
        ...inDays('dueDate', days),
        status: { not: 'CANCELED' },
      },
    });

    const expectedRevenue = receivableInstallments.reduce(
      (sum, inst) => sum + (inst.paidAmount || installmentValueOf(inst)),
      0,
    );

    const expectedExpenses = payableInstallments.reduce(
      (sum, inst) => sum + (inst.paidAmount || installmentValueOf(inst)),
      0,
    );

    return {
      expectedRevenue,
      expectedExpenses,
      expectedBalance: expectedRevenue - expectedExpenses,
    };
  }

  async getCashFlowChart(companyId: string, filters: CashFlowReportFilterDto) {
    const days = this.getCashFlowDateRange(filters);

    const receivableInstallments =
      await this.prisma.receivableInstallment.findMany({
        where: {
          receivable: { companyId, status: { not: 'CANCELED' } },
          ...inDays('dueDate', days),
          status: { not: 'CANCELED' },
        },
      });

    const payableInstallments = await this.prisma.payableInstallment.findMany({
      where: {
        payable: { companyId, status: { not: 'CANCELED' } },
        ...inDays('dueDate', days),
        status: { not: 'CANCELED' },
      },
    });

    // Group by day
    const dailyData: Record<
      string,
      { date: string; label: string; revenue: number; expenses: number }
    > = {};

    receivableInstallments.forEach((inst) => {
      const dayKey = calendarDayKey(inst.dueDate);
      const label = format(labelDate(dayKey), 'dd MMM yy', { locale: ptBR });
      if (!dailyData[dayKey]) {
        dailyData[dayKey] = { date: dayKey, label, revenue: 0, expenses: 0 };
      }
      dailyData[dayKey].revenue += inst.paidAmount || installmentValueOf(inst);
    });

    payableInstallments.forEach((inst) => {
      const dayKey = calendarDayKey(inst.dueDate);
      const label = format(labelDate(dayKey), 'dd MMM yy', { locale: ptBR });
      if (!dailyData[dayKey]) {
        dailyData[dayKey] = { date: dayKey, label, revenue: 0, expenses: 0 };
      }
      dailyData[dayKey].expenses += inst.paidAmount || installmentValueOf(inst);
    });

    // Calculate running balance
    const sorted = Object.values(dailyData).sort((a, b) =>
      a.date.localeCompare(b.date),
    );

    let runningBalance = 0;
    return sorted.map((day) => {
      runningBalance += day.revenue - day.expenses;
      return {
        ...day,
        balance: runningBalance,
      };
    });
  }

  async getCashFlowTable(companyId: string, filters: CashFlowReportFilterDto) {
    const days = this.getCashFlowDateRange(filters);
    const page = filters.page || 1;
    const limit = filters.limit || 10;
    const groupBy = filters.groupBy || 'none';
    const movement = filters.movement || 'all';

    // Build where clauses
    const receivableWhere: any = {
      receivable: { companyId, status: { not: 'CANCELED' } },
      ...inDays('dueDate', days),
      status: { not: 'CANCELED' },
    };
    const payableWhere: any = {
      payable: { companyId, status: { not: 'CANCELED' } },
      ...inDays('dueDate', days),
      status: { not: 'CANCELED' },
    };

    const orderBy = this.getFinancialOrderBy(filters.orderBy);

    // Fetch both based on movement filter
    const allRecords: Array<{
      id: string;
      clientId: string;
      clientName: string;
      description: string;
      dueDate: string;
      value: number;
      type: 'revenue' | 'expense';
    }> = [];

    if (movement !== 'expense') {
      const receivables = await this.prisma.receivableInstallment.findMany({
        where: receivableWhere,
        include: {
          receivable: {
            include: { client: { select: { id: true, name: true } } },
          },
        },
        orderBy,
      });

      allRecords.push(
        ...receivables.map((inst) => ({
          id: inst.id,
          clientId: inst.receivable.clientId || '',
          clientName: inst.receivable.client?.name || 'Não informado',
          description: inst.receivable.description || 'Sem descrição',
          dueDate: calendarDateBR(inst.dueDate),
          value: inst.paidAmount || installmentValueOf(inst),
          type: 'revenue' as const,
        })),
      );
    }

    if (movement !== 'revenue') {
      const payables = await this.prisma.payableInstallment.findMany({
        where: payableWhere,
        include: {
          payable: {
            include: {
              supplier: { select: { id: true, name: true } },
              client: { select: { id: true, name: true } },
            },
          },
        },
        orderBy,
      });

      allRecords.push(
        ...payables.map((inst) => ({
          id: inst.id,
          clientId: inst.payable.supplierId || inst.payable.clientId || '',
          clientName:
            inst.payable.supplier?.name ||
            inst.payable.client?.name ||
            'Não informado',
          description: inst.payable.description || 'Sem descrição',
          dueDate: calendarDateBR(inst.dueDate),
          value: -(inst.paidAmount || installmentValueOf(inst)),
          type: 'expense' as const,
        })),
      );
    }

    // Sort by client name if requested
    if (filters.orderBy === 'clientName') {
      allRecords.sort((a, b) => a.clientName.localeCompare(b.clientName));
    } else if (filters.orderBy === 'valueDesc') {
      allRecords.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
    } else if (filters.orderBy === 'valueAsc') {
      allRecords.sort((a, b) => Math.abs(a.value) - Math.abs(b.value));
    }

    // Calculate percentage
    const totalAbsValue = allRecords.reduce(
      (sum, r) => sum + Math.abs(r.value),
      0,
    );

    const records = allRecords.map((r) => ({
      ...r,
      percentage:
        totalAbsValue > 0
          ? parseFloat(((Math.abs(r.value) / totalAbsValue) * 100).toFixed(1))
          : 0,
    }));

    const totalCount = records.length;

    if (groupBy === 'date') {
      const groupsMap: Record<
        string,
        { date: string; records: typeof records }
      > = {};

      records.forEach((r) => {
        if (!groupsMap[r.dueDate]) {
          groupsMap[r.dueDate] = { date: r.dueDate, records: [] };
        }
        groupsMap[r.dueDate].records.push(r);
      });

      const allGroups = Object.values(groupsMap).map((g) => ({
        date: g.date,
        count: g.records.length,
        total: g.records.reduce((sum, r) => sum + r.value, 0),
        records: g.records,
      }));

      const totalGroups = allGroups.length;
      const groups = allGroups.slice((page - 1) * limit, page * limit);

      return {
        grouped: true,
        records: [],
        groups,
        totalCount,
        pagination: {
          page,
          totalPages: Math.ceil(totalGroups / limit),
          totalRecords: totalGroups,
        },
      };
    } else if (groupBy === 'client') {
      const groupsMap: Record<
        string,
        { clientId: string; clientName: string; records: typeof records }
      > = {};

      records.forEach((r) => {
        if (!groupsMap[r.clientId]) {
          groupsMap[r.clientId] = {
            clientId: r.clientId,
            clientName: r.clientName,
            records: [],
          };
        }
        groupsMap[r.clientId].records.push(r);
      });

      const allGroups = Object.values(groupsMap).map((g) => ({
        date: '',
        clientId: g.clientId,
        clientName: g.clientName,
        count: g.records.length,
        total: g.records.reduce((sum, r) => sum + r.value, 0),
        records: g.records,
      }));

      const totalGroups = allGroups.length;
      const groups = allGroups.slice((page - 1) * limit, page * limit);

      return {
        grouped: true,
        records: [],
        groups,
        totalCount,
        pagination: {
          page,
          totalPages: Math.ceil(totalGroups / limit),
          totalRecords: totalGroups,
        },
      };
    } else {
      const paginatedRecords = records.slice((page - 1) * limit, page * limit);
      return {
        grouped: false,
        records: paginatedRecords,
        totalCount,
        pagination: {
          page,
          totalPages: Math.ceil(totalCount / limit),
          totalRecords: totalCount,
        },
      };
    }
  }

  // ============== DFC REPORT METHODS ==============

  /**
   * O período do DFC, em dias de calendário (como o da Projeção). Sem
   * período: os últimos seis meses, até o fim do mês corrente.
   */
  private getDfcDateRange(filters: DfcReportFilterDto): DayRange {
    const today = todayKey();
    return {
      start:
        calendarDayOf(filters.startDate) ??
        `${shiftMonth(today.slice(0, 7), -5)}-01`,
      end: calendarDayOf(filters.endDate) ?? monthEndOf(today),
    };
  }

  private getDfcDateField(filters: DfcReportFilterDto): 'paidDate' | 'dueDate' {
    return filters.regime === 'realizado' ? 'paidDate' : 'dueDate';
  }

  async getDfcSummary(companyId: string, filters: DfcReportFilterDto) {
    const days = this.getDfcDateRange(filters);
    const isRealizado = filters.regime === 'realizado';

    // For "realizado", filter by paidDate; for "competencia", filter by dueDate
    const receivableWhere: any = {
      receivable: { companyId, status: { not: 'CANCELED' } },
    };
    const payableWhere: any = {
      payable: { companyId, status: { not: 'CANCELED' } },
    };

    if (isRealizado) {
      Object.assign(receivableWhere, inDays('paidDate', days));
      receivableWhere.status = 'PAID';
      Object.assign(payableWhere, inDays('paidDate', days));
      payableWhere.status = 'PAID';
    } else {
      Object.assign(receivableWhere, inDays('dueDate', days));
      receivableWhere.status = { not: 'CANCELED' };
      Object.assign(payableWhere, inDays('dueDate', days));
      payableWhere.status = { not: 'CANCELED' };
    }

    const receivableInstallments =
      await this.prisma.receivableInstallment.findMany({
        where: receivableWhere,
      });

    const payableInstallments = await this.prisma.payableInstallment.findMany({
      where: payableWhere,
    });

    const totalRevenue = receivableInstallments.reduce(
      (sum, inst) => sum + (inst.paidAmount || installmentValueOf(inst)),
      0,
    );

    const totalExpenses = payableInstallments.reduce(
      (sum, inst) => sum + (inst.paidAmount || installmentValueOf(inst)),
      0,
    );

    return {
      totalRevenue,
      totalExpenses: -totalExpenses,
      finalCashFlow: totalRevenue - totalExpenses,
    };
  }

  async getDfcCashFlowChart(companyId: string, filters: DfcReportFilterDto) {
    const days = this.getDfcDateRange(filters);
    const isRealizado = filters.regime === 'realizado';

    const receivableWhere: any = {
      receivable: { companyId, status: { not: 'CANCELED' } },
    };
    const payableWhere: any = {
      payable: { companyId, status: { not: 'CANCELED' } },
    };

    if (isRealizado) {
      Object.assign(receivableWhere, inDays('paidDate', days));
      receivableWhere.status = 'PAID';
      Object.assign(payableWhere, inDays('paidDate', days));
      payableWhere.status = 'PAID';
    } else {
      Object.assign(receivableWhere, inDays('dueDate', days));
      receivableWhere.status = { not: 'CANCELED' };
      Object.assign(payableWhere, inDays('dueDate', days));
      payableWhere.status = { not: 'CANCELED' };
    }

    const receivables = await this.prisma.receivableInstallment.findMany({
      where: receivableWhere,
    });

    const payables = await this.prisma.payableInstallment.findMany({
      where: payableWhere,
    });

    const dateField = isRealizado ? 'paidDate' : 'dueDate';
    const monthlyData: Record<string, { revenue: number; expenses: number }> =
      {};

    receivables.forEach((inst) => {
      const d = inst[dateField] || inst.dueDate;
      const monthKey = calendarMonth(d);
      if (!monthlyData[monthKey])
        monthlyData[monthKey] = { revenue: 0, expenses: 0 };
      monthlyData[monthKey].revenue +=
        inst.paidAmount || installmentValueOf(inst);
    });

    payables.forEach((inst) => {
      const d = inst[dateField] || inst.dueDate;
      const monthKey = calendarMonth(d);
      if (!monthlyData[monthKey])
        monthlyData[monthKey] = { revenue: 0, expenses: 0 };
      monthlyData[monthKey].expenses +=
        inst.paidAmount || installmentValueOf(inst);
    });

    return Object.entries(monthlyData)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([monthKey, data]) => {
        const label = format(labelDate(monthKey), 'MMM yy', {
          locale: ptBR,
        });
        const net = data.revenue - data.expenses;
        return {
          month: monthKey,
          label: label.charAt(0).toUpperCase() + label.slice(1),
          positive: net > 0 ? net : 0,
          negative: net < 0 ? net : 0,
        };
      });
  }

  async getDfcRevenueExpenseChart(
    companyId: string,
    filters: DfcReportFilterDto,
  ) {
    const days = this.getDfcDateRange(filters);
    const isRealizado = filters.regime === 'realizado';

    const receivableWhere: any = {
      receivable: { companyId, status: { not: 'CANCELED' } },
    };
    const payableWhere: any = {
      payable: { companyId, status: { not: 'CANCELED' } },
    };

    if (isRealizado) {
      Object.assign(receivableWhere, inDays('paidDate', days));
      receivableWhere.status = 'PAID';
      Object.assign(payableWhere, inDays('paidDate', days));
      payableWhere.status = 'PAID';
    } else {
      Object.assign(receivableWhere, inDays('dueDate', days));
      receivableWhere.status = { not: 'CANCELED' };
      Object.assign(payableWhere, inDays('dueDate', days));
      payableWhere.status = { not: 'CANCELED' };
    }

    const receivables = await this.prisma.receivableInstallment.findMany({
      where: receivableWhere,
    });

    const payables = await this.prisma.payableInstallment.findMany({
      where: payableWhere,
    });

    const dateField = isRealizado ? 'paidDate' : 'dueDate';
    const monthlyData: Record<string, { revenue: number; expenses: number }> =
      {};

    receivables.forEach((inst) => {
      const d = inst[dateField] || inst.dueDate;
      const monthKey = calendarMonth(d);
      if (!monthlyData[monthKey])
        monthlyData[monthKey] = { revenue: 0, expenses: 0 };
      monthlyData[monthKey].revenue +=
        inst.paidAmount || installmentValueOf(inst);
    });

    payables.forEach((inst) => {
      const d = inst[dateField] || inst.dueDate;
      const monthKey = calendarMonth(d);
      if (!monthlyData[monthKey])
        monthlyData[monthKey] = { revenue: 0, expenses: 0 };
      monthlyData[monthKey].expenses +=
        inst.paidAmount || installmentValueOf(inst);
    });

    return Object.entries(monthlyData)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([monthKey, data]) => {
        const label = format(labelDate(monthKey), 'MMM yy', {
          locale: ptBR,
        });
        return {
          month: monthKey,
          label: label.charAt(0).toUpperCase() + label.slice(1),
          revenue: data.revenue,
          expenses: data.expenses,
        };
      });
  }

  async getDfcTable(companyId: string, filters: DfcReportFilterDto) {
    const days = this.getDfcDateRange(filters);
    const isRealizado = filters.regime === 'realizado';
    const dateField = isRealizado ? 'paidDate' : 'dueDate';

    // Build where clauses
    const receivableWhere: any = {
      companyId,
      status: { not: 'CANCELED' },
    };
    const payableWhere: any = {
      companyId,
      status: { not: 'CANCELED' },
    };

    // We need at least one installment in the date range
    const installmentDateFilter: any = {};
    if (isRealizado) {
      Object.assign(installmentDateFilter, inDays('paidDate', days));
      installmentDateFilter.status = 'PAID';
    } else {
      Object.assign(installmentDateFilter, inDays('dueDate', days));
      installmentDateFilter.status = { not: 'CANCELED' };
    }

    // Fetch receivables with nature + subCategory
    const receivables = await this.prisma.receivable.findMany({
      where: {
        ...receivableWhere,
        installments: { some: installmentDateFilter },
      },
      include: {
        nature: true,
        subCategory: true,
        installments: {
          where: installmentDateFilter,
        },
      },
    });

    // Fetch payables with nature + subCategory
    const payables = await this.prisma.payable.findMany({
      where: {
        ...payableWhere,
        installments: { some: installmentDateFilter },
      },
      include: {
        nature: true,
        subCategory: true,
        installments: {
          where: installmentDateFilter,
        },
      },
    });

    // Collect all months in the period
    const months: string[] = [];
    const lastMonth = days.end.slice(0, 7);
    for (
      let month = days.start.slice(0, 7);
      month <= lastMonth;
      month = shiftMonth(month, 1)
    ) {
      months.push(month);
    }

    const headers = months.map((m) => {
      const label = format(labelDate(m), 'MMM yy', { locale: ptBR });
      return label.charAt(0).toUpperCase() + label.slice(1);
    });

    // Helper to build monthly values for a set of parent records
    const buildMonthlyValues = (
      records: any[],
      isExpense: boolean,
    ): {
      level1Groups: Record<
        string,
        {
          level2: string;
          natures: Record<
            string,
            {
              natureId: string;
              code: string;
              description: string;
              subCategories: Record<
                string,
                {
                  id: string;
                  code: string;
                  description: string;
                  monthlyValues: Record<string, number>;
                }
              >;
              monthlyValues: Record<string, number>;
            }
          >;
          monthlyValues: Record<string, number>;
        }
      >;
      monthlyTotals: Record<string, number>;
    } => {
      const level1Groups: any = {};
      const monthlyTotals: Record<string, number> = {};
      months.forEach((m) => (monthlyTotals[m] = 0));

      records.forEach((record) => {
        const nature = record.nature;
        const subCategory = record.subCategory;
        const level2Key = nature?.level2 || 'Sem Grupo';
        const natureKey = nature?.id || 'sem-natureza';

        if (!level1Groups[level2Key]) {
          level1Groups[level2Key] = {
            level2: level2Key,
            natures: {},
            monthlyValues: {},
          };
          months.forEach((m) => (level1Groups[level2Key].monthlyValues[m] = 0));
        }

        if (!level1Groups[level2Key].natures[natureKey]) {
          level1Groups[level2Key].natures[natureKey] = {
            natureId: nature?.id || '',
            code: nature?.code || '',
            description: nature?.description || 'Sem Natureza',
            subCategories: {},
            monthlyValues: {},
          };
          months.forEach(
            (m) =>
              (level1Groups[level2Key].natures[natureKey].monthlyValues[m] = 0),
          );
        }

        const subCatKey = subCategory?.id || 'sem-subcategoria';
        if (
          !level1Groups[level2Key].natures[natureKey].subCategories[subCatKey]
        ) {
          level1Groups[level2Key].natures[natureKey].subCategories[subCatKey] =
            {
              id: subCategory?.id || '',
              code: subCategory?.code || '',
              description: subCategory?.description || 'Sem Subcategoria',
              monthlyValues: {},
            };
          months.forEach(
            (m) =>
              (level1Groups[level2Key].natures[natureKey].subCategories[
                subCatKey
              ].monthlyValues[m] = 0),
          );
        }

        // Distribute installment values by month
        record.installments.forEach((inst: any) => {
          const d = inst[dateField] || inst.dueDate;
          const monthKey = calendarMonth(d);
          if (!months.includes(monthKey)) return;

          const amount = inst.paidAmount || installmentValueOf(inst);
          const value = isExpense ? -amount : amount;

          monthlyTotals[monthKey] = (monthlyTotals[monthKey] || 0) + value;
          level1Groups[level2Key].monthlyValues[monthKey] += value;
          level1Groups[level2Key].natures[natureKey].monthlyValues[monthKey] +=
            value;
          level1Groups[level2Key].natures[natureKey].subCategories[
            subCatKey
          ].monthlyValues[monthKey] += value;
        });
      });

      return { level1Groups, monthlyTotals };
    };

    // Build revenue tree
    const revenueData = buildMonthlyValues(receivables, false);
    // Build expense tree
    const expenseData = buildMonthlyValues(payables, true);

    // Convert to flat rows
    const rows: any[] = [];

    const toHeaderValues = (monthlyValues: Record<string, number>) => {
      const values: Record<string, number> = {};
      months.forEach((m, i) => {
        values[headers[i]] = monthlyValues[m] || 0;
      });
      return values;
    };

    // Revenue section
    const revenueId = 'receitas';
    rows.push({
      id: revenueId,
      code: '',
      name: 'Receitas',
      level: 0,
      isExpandable: true,
      values: toHeaderValues(revenueData.monthlyTotals),
    });

    Object.entries(revenueData.level1Groups)
      .sort(([a], [b]) => a.localeCompare(b))
      .forEach(([level2Key, group]) => {
        const groupId = `rec-${level2Key}`;
        rows.push({
          id: groupId,
          code: '',
          name: level2Key,
          level: 1,
          isExpandable: true,
          parentId: revenueId,
          values: toHeaderValues(group.monthlyValues),
        });

        Object.values(group.natures)
          .sort((a: any, b: any) => (a.code || '').localeCompare(b.code || ''))
          .forEach((nature: any) => {
            const natureId = `rec-nat-${nature.natureId}`;
            const hasSubCategories =
              Object.keys(nature.subCategories).length > 0 &&
              !(
                Object.keys(nature.subCategories).length === 1 &&
                Object.keys(nature.subCategories)[0] === 'sem-subcategoria'
              );

            rows.push({
              id: natureId,
              code: nature.code || '',
              name: nature.description,
              level: 2,
              isExpandable: hasSubCategories,
              parentId: groupId,
              values: toHeaderValues(nature.monthlyValues),
            });

            if (hasSubCategories) {
              Object.values(nature.subCategories)
                .sort((a: any, b: any) =>
                  (a.code || '').localeCompare(b.code || ''),
                )
                .forEach((subCat: any) => {
                  rows.push({
                    id: `rec-sub-${subCat.id || subCat.description}`,
                    code: subCat.code || '',
                    name: subCat.description,
                    level: 3,
                    isExpandable: false,
                    parentId: natureId,
                    values: toHeaderValues(subCat.monthlyValues),
                  });
                });
            }
          });
      });

    // Expenses section
    const expenseId = 'despesas';
    rows.push({
      id: expenseId,
      code: '',
      name: 'Despesas',
      level: 0,
      isExpandable: true,
      values: toHeaderValues(expenseData.monthlyTotals),
    });

    Object.entries(expenseData.level1Groups)
      .sort(([a], [b]) => a.localeCompare(b))
      .forEach(([level2Key, group]) => {
        const groupId = `desp-${level2Key}`;
        rows.push({
          id: groupId,
          code: '',
          name: level2Key,
          level: 1,
          isExpandable: true,
          parentId: expenseId,
          values: toHeaderValues(group.monthlyValues),
        });

        Object.values(group.natures)
          .sort((a: any, b: any) => (a.code || '').localeCompare(b.code || ''))
          .forEach((nature: any) => {
            const natureId = `desp-nat-${nature.natureId}`;
            const hasSubCategories =
              Object.keys(nature.subCategories).length > 0 &&
              !(
                Object.keys(nature.subCategories).length === 1 &&
                Object.keys(nature.subCategories)[0] === 'sem-subcategoria'
              );

            rows.push({
              id: natureId,
              code: nature.code || '',
              name: nature.description,
              level: 2,
              isExpandable: hasSubCategories,
              parentId: groupId,
              values: toHeaderValues(nature.monthlyValues),
            });

            if (hasSubCategories) {
              Object.values(nature.subCategories)
                .sort((a: any, b: any) =>
                  (a.code || '').localeCompare(b.code || ''),
                )
                .forEach((subCat: any) => {
                  rows.push({
                    id: `desp-sub-${subCat.id || subCat.description}`,
                    code: subCat.code || '',
                    name: subCat.description,
                    level: 3,
                    isExpandable: false,
                    parentId: natureId,
                    values: toHeaderValues(subCat.monthlyValues),
                  });
                });
            }
          });
      });

    return { headers, rows };
  }

  async getDfcPdfData(companyId: string, filters: DfcReportFilterDto) {
    const [summary, tableData, company] = await Promise.all([
      this.getDfcSummary(companyId, filters),
      this.getDfcTable(companyId, filters),
      this.prisma.company.findUnique({
        where: { id: companyId },
        include: { address: true },
      }),
    ]);

    const companyAddress = company?.address?.[0];

    return {
      company: {
        name: company?.name,
        cnpj: company?.cnpj,
        logoUrl: company?.logoUrl,
        headerImageUrl: company?.headerImageUrl,
        email: company?.email,
        siteUrl: company?.siteUrl,
        phone: company?.phone,
        address: companyAddress
          ? {
              street: companyAddress.street,
              number: companyAddress.number,
              neighborhood: companyAddress.neighborhood,
              city: companyAddress.city,
              state: companyAddress.state,
            }
          : undefined,
        socialNetworks: {
          instagram: company?.instagram,
          facebook: company?.facebook,
          linkedin: company?.linkedin,
        },
      },
      summary,
      table: tableData,
    };
  }

  // ============== COMMISSION REPORT METHODS ==============

  /**
   * O período das vendas do relatório de comissões, em dias inteiros no fuso
   * da operação, como o do relatório de vendas. A data sem hora fechava o
   * período à meia-noite UTC: a venda do último dia não entrava em mês
   * nenhum.
   */
  private getCommissionDateRange(filters: CommissionReportFilterDto) {
    const now = new Date();
    const startDate = filters.startDate
      ? (parseProjectDayBoundary(filters.startDate, 'start') ??
        new Date(filters.startDate))
      : startOfMonth(now);
    const endDate = filters.endDate
      ? (parseProjectDayBoundary(filters.endDate, 'end') ??
        new Date(filters.endDate))
      : now;
    return { startDate, endDate };
  }

  /**
   * O modo pelo valor recebido (ALT-23): um registro por recebimento no
   * período, das vendas do vendedor, inclusive as de meses anteriores e a
   * venda cancelada com valor recebido (EC-18). A comissão incide no
   * recebido.
   */
  private async commissionReceipts(
    companyId: string,
    filters: CommissionReportFilterDto,
  ) {
    const today = todayKey();
    const days: DayRange = {
      start: calendarDayOf(filters.receivedStartDate) ?? monthStartOf(today),
      end: calendarDayOf(filters.receivedEndDate) ?? today,
    };
    const installments = await this.prisma.receivableInstallment.findMany({
      where: {
        status: 'PAID',
        ...inDays('paidDate', days),
        receivable: {
          financialType: { in: ['MAIN', 'DOWN_PAYMENT'] },
          quotation: {
            companyId,
            ...(filters.sellerId && { sellerId: filters.sellerId }),
          },
        },
      },
      select: {
        id: true,
        amount: true,
        paidAmount: true,
        paidDate: true,
        receivable: {
          select: {
            quotation: {
              select: {
                id: true,
                description: true,
                ...this.quotationValueSelect,
                approvedAt: true,
                quotationNumber: true,
                order: { select: { sellerCommissionPercent: true } },
                client: { select: { id: true, name: true } },
                seller: {
                  select: {
                    id: true,
                    name: true,
                    sellerProfile: { select: { commission: true } },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { paidDate: 'asc' },
    });
    return installments
      .filter((inst) => inst.receivable?.quotation)
      .map((inst) => {
        const q = inst.receivable.quotation;
        return {
          id: inst.id,
          quotationId: q.id,
          clientName: q.client?.name || 'Não informado',
          clientId: q.client?.id || '',
          vendedorId: q.seller?.id || '',
          vendedorName: q.seller?.name || 'Não informado',
          description: `${q.quotationNumber || ''} - ${q.description || 'Sem descrição'}`,
          saleDate: q.approvedAt ? calendarDateBR(q.approvedAt) : '',
          receivedDate: inst.paidDate ? calendarDateBR(inst.paidDate) : '',
          saleValue: this.computeQuotationCompositeValue(q),
          receivedValue: inst.paidAmount ?? inst.amount ?? 0,
          percentage: commissionPercentOf(
            q.order,
            q.seller?.sellerProfile?.commission,
          ),
        };
      });
  }

  /**
   * A empresa do cabeçalho do PDF de comissões. O PDF lia a empresa do
   * pdf-data do relatório de vendas, que passou a pedir o "Edita" de vendas
   * (SEG-3, 03/12/2026): quem exporta comissões sem exportar vendas ficava
   * sem o PDF. Daqui sai só a empresa, no formato dos outros pdf-data.
   */
  async getCommissionPdfCompany(companyId: string) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      include: { address: true },
    });
    const companyAddress = company?.address?.[0];
    return {
      company: {
        name: company?.name,
        cnpj: company?.cnpj,
        logoUrl: company?.logoUrl,
        headerImageUrl: company?.headerImageUrl,
        email: company?.email,
        siteUrl: company?.siteUrl,
        phone: company?.phone,
        address: companyAddress
          ? {
              street: companyAddress.street,
              number: companyAddress.number,
              neighborhood: companyAddress.neighborhood,
              city: companyAddress.city,
              state: companyAddress.state,
            }
          : undefined,
        socialNetworks: {
          instagram: company?.instagram,
          facebook: company?.facebook,
          linkedin: company?.linkedin,
        },
      },
    };
  }

  async getCommissionSummary(
    companyId: string,
    filters: CommissionReportFilterDto,
  ) {
    if (filters.commissionType === 'received_value') {
      const receipts = await this.commissionReceipts(companyId, filters);
      const sales = new Map(
        receipts.map((row) => [row.quotationId, row.saleValue]),
      );
      return {
        salesTotal: [...sales.values()].reduce((sum, value) => sum + value, 0),
        salesCount: sales.size,
        receivedTotal: receipts.reduce(
          (sum, row) => sum + row.receivedValue,
          0,
        ),
        receivedCount: receipts.length,
        commissionTotal: receipts.reduce(
          (sum, row) => sum + row.receivedValue * (row.percentage / 100),
          0,
        ),
      };
    }
    const { startDate, endDate } = this.getCommissionDateRange(filters);

    const receivedDays: DayRange = {
      start: calendarDayOf(filters.receivedStartDate),
      end: calendarDayOf(filters.receivedEndDate),
    };

    const orders = await this.prisma.order.findMany({
      where: {
        // A venda cancelada não é venda, e não gera comissão pelo vendido
        status: { not: 'CANCELED' },
        quotation: {
          companyId,
          approvedAt: { gte: startDate, lte: endDate },
          ...(filters.sellerId && { sellerId: filters.sellerId }),
        },
      },
      include: {
        quotation: {
          select: {
            ...this.quotationValueSelect,
            seller: {
              select: {
                sellerProfile: { select: { commission: true } },
              },
            },
            receivable: {
              select: {
                installments: {
                  where: {
                    status: 'PAID',
                    ...inDays('paidDate', receivedDays),
                  },
                  select: { paidAmount: true },
                },
              },
            },
          },
        },
      },
    });

    let salesTotal = 0;
    let salesCount = 0;
    let receivedTotal = 0;
    let receivedCount = 0;
    let commissionTotal = 0;

    orders.forEach((order) => {
      const q = order.quotation;
      // O valor final da venda, o mesmo do relatório de vendas: com o
      // desconto, a comissão é sobre o que foi vendido de fato
      const saleValue = this.computeQuotationCompositeValue(q);
      const commissionPct = commissionPercentOf(
        order,
        q.seller?.sellerProfile?.commission,
      );

      salesTotal += saleValue;
      salesCount++;

      let orderReceived = 0;
      q.receivable.forEach((rec) => {
        rec.installments.forEach((inst) => {
          const paid = inst.paidAmount || 0;
          orderReceived += paid;
          receivedCount++;
        });
      });
      receivedTotal += orderReceived;

      if (filters.commissionType === 'received_value') {
        commissionTotal += orderReceived * (commissionPct / 100);
      } else {
        commissionTotal += saleValue * (commissionPct / 100);
      }
    });

    return {
      salesTotal,
      salesCount,
      receivedTotal,
      receivedCount,
      commissionTotal,
    };
  }

  async getCommissionTable(
    companyId: string,
    filters: CommissionReportFilterDto,
  ) {
    const { startDate, endDate } = this.getCommissionDateRange(filters);
    const page = filters.page || 1;
    const limit = filters.limit || 10;
    const groupBy = filters.groupBy || 'none';
    const received = filters.commissionType === 'received_value';

    const receivedDays: DayRange = {
      start: calendarDayOf(filters.receivedStartDate),
      end: calendarDayOf(filters.receivedEndDate),
    };

    const orders = received
      ? []
      : await this.prisma.order.findMany({
          where: {
            status: { not: 'CANCELED' },
            quotation: {
              companyId,
              approvedAt: { gte: startDate, lte: endDate },
              ...(filters.sellerId && { sellerId: filters.sellerId }),
            },
          },
          include: {
            quotation: {
              select: {
                id: true,
                description: true,
                ...this.quotationValueSelect,
                approvedAt: true,
                quotationNumber: true,
                client: { select: { id: true, name: true } },
                seller: {
                  select: {
                    id: true,
                    name: true,
                    sellerProfile: { select: { commission: true } },
                  },
                },
                receivable: {
                  select: {
                    installments: {
                      where: {
                        status: 'PAID',
                        ...inDays('paidDate', receivedDays),
                      },
                      select: { paidAmount: true, paidDate: true },
                    },
                  },
                },
              },
            },
          },
        });

    // Build flat records
    const records = received
      ? await this.commissionReceipts(companyId, filters)
      : orders.map((order) => {
          const q = order.quotation;
          const commissionPct = commissionPercentOf(
            order,
            q.seller?.sellerProfile?.commission,
          );
          let receivedValue = 0;
          let lastPaidDate: Date | null = null;

          q.receivable.forEach((rec) => {
            rec.installments.forEach((inst) => {
              receivedValue += inst.paidAmount || 0;
              if (
                inst.paidDate &&
                (!lastPaidDate || inst.paidDate > lastPaidDate)
              ) {
                lastPaidDate = inst.paidDate;
              }
            });
          });

          return {
            id: q.id,
            clientName: q.client?.name || 'Não informado',
            clientId: q.client?.id || '',
            vendedorId: q.seller?.id || '',
            vendedorName: q.seller?.name || 'Não informado',
            description: `${q.quotationNumber || ''} - ${q.description || 'Sem descrição'}`,
            saleDate: q.approvedAt ? calendarDateBR(q.approvedAt) : '',
            receivedDate: lastPaidDate ? calendarDateBR(lastPaidDate) : '',
            saleValue: this.computeQuotationCompositeValue(q),
            receivedValue,
            percentage: commissionPct,
          };
        });

    // A ordem é sempre completa (01/01/2027). As vendas do mesmo dia, ou do
    // mesmo valor, saíam na ordem em que o banco as devolvia, que muda de um
    // pedido para o outro: ao trocar de página, uma venda podia repetir e
    // outra faltar. Sem ordem pedida (o PDF), vale a da tela: a data que o
    // modo filtra
    type CommissionRecord = (typeof records)[number];
    const byDay =
      (key: 'saleDate' | 'receivedDate') =>
      (a: CommissionRecord, b: CommissionRecord) =>
        dayOrder(a[key]).localeCompare(dayOrder(b[key]));
    const valueOf = (record: CommissionRecord) =>
      received ? record.receivedValue : record.saleValue;
    const comparators = {
      saleDate: byDay('saleDate'),
      receivedDate: byDay('receivedDate'),
      valueDesc: (a: CommissionRecord, b: CommissionRecord) =>
        valueOf(b) - valueOf(a),
      valueAsc: (a: CommissionRecord, b: CommissionRecord) =>
        valueOf(a) - valueOf(b),
    };
    const chosen =
      (filters.orderBy && comparators[filters.orderBy]) ||
      comparators[received ? 'receivedDate' : 'saleDate'];
    records.sort(
      (a, b) =>
        chosen(a, b) ||
        // O desempate, sempre o mesmo: a data da venda, a do recebimento, o
        // número da venda e, por fim, o registro
        byDay('saleDate')(a, b) ||
        byDay('receivedDate')(a, b) ||
        a.description.localeCompare(b.description, 'pt-BR', {
          numeric: true,
        }) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );

    const totalCount = records.length;

    if (groupBy !== 'none') {
      let keyFn: (r: (typeof records)[0]) => string;
      let nameFn: (r: (typeof records)[0]) => string;

      if (groupBy === 'vendedor') {
        keyFn = (r) => r.vendedorId || 'unknown';
        nameFn = (r) => r.vendedorName;
      } else if (groupBy === 'saleDate') {
        keyFn = (r) => r.saleDate || 'Sem data';
        nameFn = (r) => r.saleDate || 'Sem data';
      } else {
        keyFn = (r) => r.receivedDate || 'Sem data';
        nameFn = (r) => r.receivedDate || 'Sem data';
      }

      const groupsMap: Record<
        string,
        { id: string; name: string; records: typeof records }
      > = {};

      records.forEach((r) => {
        const key = keyFn(r);
        if (!groupsMap[key]) {
          groupsMap[key] = { id: key, name: nameFn(r), records: [] };
        }
        groupsMap[key].records.push(r);
      });

      const groups = Object.values(groupsMap).map((g) => ({
        vendedorId: g.id,
        vendedorName: g.name,
        count: g.records.length,
        saleTotal: g.records.reduce((sum, r) => sum + r.saleValue, 0),
        receivedTotal: g.records.reduce((sum, r) => sum + r.receivedValue, 0),
        records: g.records,
      }));

      return {
        grouped: true,
        records: [],
        groups,
        totalCount,
        pagination: {
          page,
          totalPages: Math.ceil(totalCount / limit),
        },
      };
    }

    // No grouping — paginate
    const paginatedRecords = records.slice((page - 1) * limit, page * limit);

    return {
      grouped: false,
      records: paginatedRecords,
      groups: [],
      totalCount,
      pagination: {
        page,
        totalPages: Math.ceil(totalCount / limit),
      },
    };
  }

  // ============== PRODUCTS SOLD REPORT ==============

  /**
   * Produtos vendidos no período, com quantidade e unidade comercial.
   *
   * Mesma base do gráfico "Produtos mais vendidos" — orçamentos aprovados no
   * período cuja O.S. não está cancelada — porém sem o corte de top 10. A
   * quantidade sai de `resolveCommercialQuantity` com a "Unidade comercial"
   * do cadastro fiscal, a mesma regra da NF-e em qCOM/uCOM: placa cadastrada
   * em UN conta peças, em M2 conta área. Quem confere o vendido contra as
   * notas emitidas vê o mesmo número.
   */
  async getProductsSold(
    companyId: string,
    filters: SalesReportFilterDto,
    { withCost = false }: ReportCostOptions = {},
  ): Promise<ProductsSoldResponse> {
    const { startDate, endDate } = this.getDateRange(filters);

    const quotationProducts = await this.prisma.quotationProduct.findMany({
      where: {
        quotation: {
          ...this.getSalesQuotationFilters(companyId, filters),
          approvedAt: { gte: startDate, lte: endDate },
          order: { status: { not: 'CANCELED' } },
        },
      },
      include: {
        product: {
          select: {
            id: true,
            name: true,
            fiscalData: { select: { commercialUnit: true } },
          },
        },
        // O material de venda direta, na unidade dele (ORG-1)
        material: { select: { name: true, unit: true } },
        materialVariation: { select: { brand: true, color: true } },
        // O custo gravado na venda (01/01/2027): as etapas do retrato e as
        // linhas acrescentadas; o do item sem composição vem no próprio item
        ...(withCost
          ? {
              snapshot: { select: { data: true } },
              // O preço da linha separa a parte do próprio item, que é a que
              // pode estar sem custo conhecido (02/01/2027)
              lines: { select: { cost: true, price: true } },
            }
          : {}),
        items: {
          select: {
            quantity: true,
            originalQuantity: true,
            unitKind: true,
            width: true,
            height: true,
            length: true,
            volume: true,
            weight: true,
            distance: true,
            duration: true,
          },
        },
      },
    });

    const totals = new Map<string, ProductSoldItem>();

    quotationProducts.forEach((qp) => {
      const comercial = resolveCommercialQuantity(
        qp.quantity,
        qp.items,
        qp.product?.fiscalData?.commercialUnit ?? null,
      );
      const { quantity } = comercial;
      // O material de venda direta não tem composição: a quantidade já está
      // na unidade dele (ORG-1), e a nota sai nela
      const unit =
        (!qp.items?.length && materialUnitCode(qp.material?.unit)) ||
        comercial.unit;
      const sold = soldItemOf(qp);
      const key = `${sold.key}|${unit}`;
      const current = totals.get(key) ?? {
        productId: qp.productId ?? null,
        type: sold.type,
        name: sold.name,
        unit,
        quantity: 0,
        value: 0,
      };

      current.quantity += quantity;
      // finalValue já traz o desconto do item; totalValue cobre os registros
      // antigos que nunca gravaram finalValue.
      current.value += qp.finalValue ?? qp.totalValue ?? 0;
      if (withCost) {
        current.cost = (current.cost ?? 0) + (soldItemCost(qp) ?? 0);
        current.unknownCostValue =
          (current.unknownCostValue ?? 0) + soldItemUnknownCostValue(qp);
      }
      totals.set(key, current);
    });

    const products = [...totals.values()]
      .map((product) =>
        withCost
          ? {
              ...product,
              cost: Math.round(product.cost ?? 0),
              result: Math.round(product.value - (product.cost ?? 0)),
              unknownCostValue: Math.round(product.unknownCostValue ?? 0),
            }
          : product,
      )
      .sort((a, b) => b.value - a.value);
    const totalValue = products.reduce((sum, p) => sum + p.value, 0);
    if (!withCost) return { products, totalValue };

    const totalCost = products.reduce((sum, p) => sum + (p.cost ?? 0), 0);
    return {
      products,
      totalValue,
      totalCost,
      totalResult: Math.round(totalValue - totalCost),
      totalUnknownCostValue: products.reduce(
        (sum, p) => sum + (p.unknownCostValue ?? 0),
        0,
      ),
    };
  }

  async getProductsSoldPdfData(
    companyId: string,
    filters: SalesReportFilterDto,
    options: ReportCostOptions = {},
  ) {
    const [
      { products, totalValue, totalCost, totalResult, totalUnknownCostValue },
      company,
    ] = await Promise.all([
      this.getProductsSold(companyId, filters, options),
      this.prisma.company.findUnique({
        where: { id: companyId },
        include: { address: true },
      }),
    ]);

    const { startDate, endDate } = this.getDateRange(filters);
    const companyAddress = company?.address?.[0];

    return {
      company: {
        name: company?.name,
        cnpj: company?.cnpj,
        logoUrl: company?.logoUrl,
        headerImageUrl: company?.headerImageUrl,
        email: company?.email,
        siteUrl: company?.siteUrl,
        phone: company?.phone,
        address: companyAddress
          ? {
              street: companyAddress.street,
              number: companyAddress.number,
              neighborhood: companyAddress.neighborhood,
              city: companyAddress.city,
              state: companyAddress.state,
            }
          : undefined,
        socialNetworks: {
          instagram: company?.instagram,
          facebook: company?.facebook,
          linkedin: company?.linkedin,
        },
      },
      period: {
        start: formatProjectDate(startDate) ?? '',
        end: formatProjectDate(endDate) ?? '',
      },
      products,
      totalValue,
      ...(totalCost !== undefined
        ? { totalCost, totalResult, totalUnknownCostValue }
        : {}),
    };
  }

  /**
   * Conversão por origem de contato e por vendedor (CRM-6, 27/10/2026):
   * quantos orçamentos foram criados no período, quantos aprovaram, a taxa
   * e o tempo médio até fechar (criação → aprovação), em dias.
   */
  async getConversion(companyId: string, filters: SalesReportFilterDto) {
    const { startDate, endDate } = this.getDateRange(filters);
    const rows = await this.prisma.quotation.findMany({
      where: {
        ...this.getSalesQuotationFilters(companyId, filters),
        isActive: true,
        createdAt: { gte: startDate, lte: endDate },
      },
      select: {
        status: true,
        createdAt: true,
        approvedAt: true,
        ...this.quotationValueSelect,
        order: { select: { status: true } },
        contactSource: { select: { id: true, name: true } },
        seller: { select: { id: true, name: true } },
      },
    });
    type Row = {
      id: string | null;
      name: string;
      quotations: number;
      approved: number;
      value: number;
      days: number[];
    };
    const group = (
      key: (row: (typeof rows)[number]) => { id: string | null; name: string },
    ) => {
      const map = new Map<string, Row>();
      for (const row of rows) {
        const k = key(row);
        const entry = map.get(k.id ?? 'none') ?? {
          id: k.id,
          name: k.name,
          quotations: 0,
          approved: 0,
          value: 0,
          days: [],
        };
        entry.quotations += 1;
        // A venda cancelada não é venda fechada
        if (row.status === 'APPROVED' && row.order?.status !== 'CANCELED') {
          entry.approved += 1;
          entry.value += Math.round(this.computeQuotationCompositeValue(row));
          if (row.approvedAt) {
            entry.days.push(
              (row.approvedAt.getTime() - row.createdAt.getTime()) / 86400000,
            );
          }
        }
        map.set(k.id ?? 'none', entry);
      }
      return [...map.values()]
        .map(({ days, ...entry }) => ({
          ...entry,
          rate: entry.quotations
            ? Math.round((entry.approved / entry.quotations) * 1000) / 10
            : 0,
          averageDays: days.length
            ? Math.round((days.reduce((a, b) => a + b, 0) / days.length) * 10) /
              10
            : null,
        }))
        .sort((a, b) => b.quotations - a.quotations);
    };
    return {
      byOrigin: group((row) => ({
        id: row.contactSource?.id ?? null,
        name: row.contactSource?.name ?? 'Sem origem',
      })),
      bySeller: group((row) => ({
        id: row.seller?.id ?? null,
        name: row.seller?.name ?? 'Sem vendedor',
      })),
    };
  }

  /**
   * Clientes sem compra há N dias (CRM-4, 27/10/2026): quem já comprou e
   * não compra há mais de N dias, com a última venda para "repetir o
   * último pedido". Cliente que nunca comprou não entra: é prospecção.
   */
  async getInactiveClients(companyId: string, days: number, sellerId?: string) {
    const limit = new Date();
    limit.setDate(limit.getDate() - days);
    const last = await this.prisma.quotation.groupBy({
      by: ['clientId'],
      where: {
        companyId,
        isActive: true,
        status: 'APPROVED',
        // A venda cancelada não é compra
        NOT: { order: { status: 'CANCELED' } },
        clientId: { not: null },
        ...(sellerId ? { sellerId } : {}),
      },
      _max: { approvedAt: true },
      _count: { _all: true },
    });
    const inactive = last.filter(
      (row) => row._max.approvedAt && row._max.approvedAt < limit,
    );
    if (!inactive.length) return { days, clients: [] };
    const ids = inactive.map((row) => row.clientId as string);
    const [clients, lastSales] = await Promise.all([
      this.prisma.client.findMany({
        where: { id: { in: ids }, status: { not: 'INACTIVE' } },
        select: { id: true, name: true, mobile: true, phone: true },
      }),
      this.prisma.quotation.findMany({
        where: {
          companyId,
          isActive: true,
          status: 'APPROVED',
          NOT: { order: { status: 'CANCELED' } },
          clientId: { in: ids },
          // O total e a última venda saem daqui: quem só vê as próprias
          // vendas não recebe o que o cliente comprou com outro vendedor
          ...(sellerId ? { sellerId } : {}),
        },
        orderBy: { approvedAt: 'desc' },
        select: {
          id: true,
          clientId: true,
          approvedAt: true,
          ...this.quotationValueSelect,
          description: true,
          quotationNumber: true,
          series: { select: { code: true } },
        },
      }),
    ]);
    const lastByClient = new Map<string, (typeof lastSales)[number]>();
    const totalByClient = new Map<string, number>();
    for (const sale of lastSales) {
      if (sale.clientId) {
        totalByClient.set(
          sale.clientId,
          (totalByClient.get(sale.clientId) ?? 0) +
            this.computeQuotationCompositeValue(sale),
        );
      }
      if (sale.clientId && !lastByClient.has(sale.clientId)) {
        lastByClient.set(sale.clientId, sale);
      }
    }
    const now = Date.now();
    return {
      days,
      clients: clients
        .map((client) => {
          const row = inactive.find((r) => r.clientId === client.id)!;
          const sale = lastByClient.get(client.id);
          return {
            id: client.id,
            name: client.name,
            phone: client.mobile || client.phone || null,
            purchases: row._count._all,
            total: Math.round(totalByClient.get(client.id) ?? 0),
            lastPurchaseAt: row._max.approvedAt?.toISOString() ?? null,
            daysSince: row._max.approvedAt
              ? Math.floor((now - row._max.approvedAt.getTime()) / 86400000)
              : null,
            lastQuotation: sale
              ? {
                  id: sale.id,
                  reference: `${sale.quotationNumber ?? ''}-${sale.series?.code ?? ''}`,
                  description: sale.description,
                  value: Math.round(this.computeQuotationCompositeValue(sale)),
                }
              : null,
          };
        })
        .sort((a, b) => (b.daysSince ?? 0) - (a.daysSince ?? 0)),
    };
  }
}
