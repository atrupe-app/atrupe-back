import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { endOfMonth, format } from 'date-fns';
import { PrismaService } from 'nestjs-prisma';
import { ASSET_INCLUDE, computeAsset } from '../../core/asset/asset.service';
import { usesOf } from '../../core/cost-base/engine/comparison';
import { soldItemCost } from '../../core/sale/quotation/item-origin';
import { PlanControlService } from '../../core/plan/plan-control.service';
import {
  calendarDayWhere,
  todayKey,
} from '../../core/financial/utils/calendar-day';
import { periodOf } from './break-even';
import { SalesReportFilterDto } from './dto/sales-report.dto';
import {
  costInPeriod,
  occupiedDaysOf,
  otherCostOf,
  panelSharesOf,
  panelsOf,
  receivedShareOf,
  referenceDaysOf,
} from './rental-result';

const ITEM_SELECT = {
  id: true,
  productId: true,
  totalValue: true,
  finalValue: true,
  rentalStart: true,
  rentalEnd: true,
  quotationId: true,
  ownCost: true,
  snapshot: { select: { data: true } },
  lines: { select: { cost: true, resolved: true } },
} satisfies Prisma.QuotationProductSelect;

const LINE_RESOURCES = {
  select: { options: { select: { resourceId: true } } },
} as const;

type Item = Prisma.QuotationProductGetPayload<{ select: typeof ITEM_SELECT }>;

const itemUsesOf = (item: Item) => [
  ...usesOf(item.snapshot?.data),
  ...item.lines.flatMap((line) => usesOf(line.resolved)),
];
const valueOf = (item: Item) => item.finalValue ?? item.totalValue ?? 0;

/**
 * O resultado da locação (PRO, área 14): cada painel com o que recebeu, o
 * que custou e o que sobrou no período. O painel é o patrimônio medido em
 * dias que está na composição do produto de locação, como a máquina em
 * qualquer produto; dois produtos do mesmo painel somam na mesma linha, e
 * painéis iguais num grupo são uma linha só.
 */
@Injectable()
export class RentalResultService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly plans: PlanControlService,
  ) {}

  async byAsset(companyId: string, filters: SalesReportFilterDto) {
    // O recurso da classe é a Base de custos; a locação também é exigida
    await this.plans.enforceFeature(companyId, 'rental');
    const today = todayKey();
    const startDate = (filters.startDate ?? `${today.slice(0, 7)}-01`).slice(
      0,
      10,
    );
    const endDate = (
      filters.endDate ??
      format(endOfMonth(new Date(`${today}T12:00:00`)), 'yyyy-MM-dd')
    ).slice(0, 10);
    const period = periodOf(startDate, endDate);

    const [products, assets] = await Promise.all([
      this.productsOf(companyId),
      this.prisma.asset.findMany({
        where: { companyId, unit: 'DAY' },
        include: ASSET_INCLUDE,
      }),
    ]);
    const { panels, panelOf } = panelsOf(assets);
    const productIds = products.map((product) => product.id);
    // Os painéis da composição de hoje de cada produto
    const panelsOfProduct = new Map(
      products.map((product) => [
        product.id,
        [
          ...new Set(
            product.resourceIds.flatMap((id) => panelOf.get(id) ?? []),
          ),
        ],
      ]),
    );

    const [rented, receipts] = await Promise.all([
      // O que esteve alugado no período: a venda aprovada e não cancelada
      this.prisma.quotationProduct.findMany({
        where: {
          productId: { in: productIds },
          rentalStart: { lte: new Date(`${endDate}T00:00:00.000Z`) },
          rentalEnd: { gte: new Date(`${startDate}T00:00:00.000Z`) },
          quotation: {
            companyId,
            isActive: true,
            status: 'APPROVED',
            NOT: [{ order: { is: { status: 'CANCELED' } } }],
          },
        },
        select: ITEM_SELECT,
      }),
      this.receivedBySale(companyId, productIds, startDate, endDate),
    ]);

    const sales = await this.prisma.quotation.findMany({
      where: { companyId, id: { in: [...receipts.keys()] } },
      select: {
        id: true,
        quotationNumber: true,
        client: { select: { name: true } },
        deliveryInfo: { select: { value: true } },
        quotationProduct: { select: ITEM_SELECT },
      },
    });

    // O painel da venda é o que foi vendido; a venda de antes do painel na
    // composição fica com o da composição de hoje
    const sharesOf = (item: Item) => {
      const sold = panelSharesOf(itemUsesOf(item), panelOf);
      if (sold.size) return sold;
      const current = item.productId
        ? (panelsOfProduct.get(item.productId) ?? [])
        : [];
      return new Map(current.map((id) => [id, 1 / current.length] as const));
    };

    type Receipt = {
      id: string;
      quotationId: string;
      quotationNumber: number | null;
      client: string | null;
      start: Date | null;
      end: Date | null;
      received: number;
      otherCost: number;
    };
    const rentalProducts = new Set(productIds);
    const receiptsByPanel = new Map<string, Receipt[]>();
    for (const sale of sales) {
      const saleValue =
        sale.quotationProduct.reduce((sum, item) => sum + valueOf(item), 0) +
        (sale.deliveryInfo?.value ?? 0);
      for (const item of sale.quotationProduct) {
        if (!item.productId || !rentalProducts.has(item.productId)) continue;
        const received = receivedShareOf(
          receipts.get(sale.id) ?? 0,
          valueOf(item),
          saleValue,
        );
        const panelCost = itemUsesOf(item)
          .filter((use) => use.resourceId && panelOf.get(use.resourceId))
          .reduce((sum, use) => sum + use.cost, 0);
        const otherCost = otherCostOf(
          soldItemCost(item),
          panelCost,
          received,
          valueOf(item),
        );
        for (const [panelId, share] of sharesOf(item)) {
          receiptsByPanel.set(panelId, [
            ...(receiptsByPanel.get(panelId) ?? []),
            {
              id: item.id,
              quotationId: sale.id,
              quotationNumber: sale.quotationNumber,
              client: sale.client?.name ?? null,
              start: item.rentalStart,
              end: item.rentalEnd,
              received: Math.round(received * share),
              otherCost: Math.round(otherCost * share),
            },
          ]);
        }
      }
    }

    const now = new Date();
    const rentedPanels = rented.map((item) => ({
      panels: sharesOf(item),
      start: item.rentalStart as Date,
      end: item.rentalEnd as Date,
    }));
    const rows = panels
      .map((panel) => {
        const own = products.filter((product) =>
          panelsOfProduct.get(product.id)?.includes(panel.id),
        );
        // O bem inativo não custa
        const active = panel.assets.filter((asset) => asset.active);
        const computed = active.map((asset) => ({
          asset,
          ...computeAsset(asset, now),
        }));
        const label = (name: string, asset: string) =>
          panel.assets.length > 1 ? `${asset} · ${name}` : name;
        // Os mesmos custos do total do patrimônio
        const costs = computed
          .flatMap(({ asset, depreciation, costs: list }) => [
            {
              id: `${asset.id}:depreciation`,
              name: label('Depreciação', asset.name),
              monthly: depreciation.monthlyDepreciation ?? 0,
            },
            ...list
              .filter((cost) => cost.nature !== 'SETUP_VARIABLE')
              .map((cost) => ({
                id: cost.id,
                name: label(cost.name, asset.name),
                monthly: cost.monthlyCost,
              })),
          ])
          .filter((cost) => cost.monthly > 0)
          .map((cost) => ({
            ...cost,
            value: costInPeriod(cost.monthly, period),
          }));
        const list = receiptsByPanel.get(panel.id) ?? [];
        const sum = (pick: (item: Receipt) => number) =>
          list.reduce((total, item) => total + pick(item), 0);
        const received = sum((item) => item.received);
        const otherCost = sum((item) => item.otherCost);
        const cost =
          costs.reduce((total, item) => total + item.value, 0) + otherCost;
        return {
          id: panel.id,
          name: panel.name,
          // O grupo não tem uma tela só: o atalho é o do bem único
          assetId: panel.assets.length === 1 ? panel.assets[0].id : null,
          // A foto do patrimônio; no grupo, a do primeiro que tem
          imageUrl:
            panel.assets.find((asset) => asset.imageUrl)?.imageUrl ?? null,
          active: active.length > 0,
          products: own.map(({ id, name }) => ({ id, name })),
          occupiedDays: occupiedDaysOf(
            rentedPanels.filter((item) => item.panels.has(panel.id)),
            new Date(`${startDate}T00:00:00.000Z`),
            new Date(`${endDate}T00:00:00.000Z`),
          ),
          referenceDays: referenceDaysOf(
            computed[0]?.productivity ?? null,
            panel.assets.length === 1 &&
              own.length > 0 &&
              own.every((item) => item.rentalSingle),
            period,
          ),
          received,
          cost,
          otherCost,
          result: received - cost,
          costs,
          receipts: list
            .filter((item) => item.received !== 0)
            .sort((a, b) => b.received - a.received),
        };
      })
      // O bem inativo só aparece quando recebeu no período
      .filter((row) => row.active || row.received !== 0)
      // Do que mais dá ao que menos dá
      .sort(
        (a, b) => b.result - a.result || a.name.localeCompare(b.name, 'pt-BR'),
      );

    const sum = (pick: (row: (typeof rows)[number]) => number) =>
      rows.reduce((total, row) => total + pick(row), 0);
    return {
      startDate,
      endDate,
      ...period,
      rows,
      total: {
        received: sum((row) => row.received),
        cost: sum((row) => row.cost),
        result: sum((row) => row.result),
      },
      // Os produtos de locação sem painel na composição
      unlinked: products
        .filter(
          (product) =>
            product.isActive && !panelsOfProduct.get(product.id)?.length,
        )
        .map(({ id, name }) => ({ id, name })),
    };
  }

  /** Os produtos de locação com os recursos das composições deles. */
  private async productsOf(companyId: string) {
    const products = await this.prisma.product.findMany({
      where: { companyId, structure: 'RENTAL' },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        isActive: true,
        rentalSingle: true,
        assemblies: {
          select: {
            blocks: {
              select: {
                lines: LINE_RESOURCES,
                process: { select: { lines: LINE_RESOURCES } },
              },
            },
          },
        },
      },
    });
    return products.map(({ assemblies, ...product }) => ({
      ...product,
      resourceIds: assemblies.flatMap((assembly) =>
        assembly.blocks.flatMap((block) =>
          [...block.lines, ...(block.process?.lines ?? [])].flatMap((line) =>
            line.options.map((option) => option.resourceId),
          ),
        ),
      ),
    }));
  }

  /**
   * O recebido de cada venda no período, como no relatório Financeiro: a
   * parcela paga, no dia do pagamento. O cartão a compensar entra quando
   * compensa. Em centavos, como no banco.
   */
  private async receivedBySale(
    companyId: string,
    productIds: string[],
    startDate: string,
    endDate: string,
  ) {
    const bySale = new Map<string, number>();
    if (!productIds.length) return bySale;
    const rows = await this.prisma.receivableInstallment.findMany({
      where: {
        status: 'PAID',
        ...calendarDayWhere('paidDate', { start: startDate, end: endDate }),
        receivable: {
          companyId,
          status: { not: 'CANCELED' },
          quotation: {
            quotationProduct: { some: { productId: { in: productIds } } },
          },
        },
      },
      select: {
        amount: true,
        paidAmount: true,
        receivable: { select: { quotationId: true } },
      },
    });
    for (const row of rows) {
      const id = row.receivable.quotationId as string;
      bySale.set(
        id,
        (bySale.get(id) ?? 0) + Math.round(row.paidAmount ?? row.amount),
      );
    }
    return bySale;
  }
}
