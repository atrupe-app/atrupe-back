import { Injectable } from '@nestjs/common';
import { endOfMonth, format } from 'date-fns';
import { PrismaService } from 'nestjs-prisma';
import { ASSET_INCLUDE, computeAsset } from '../../core/asset/asset.service';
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
} as const;

/**
 * O resultado da locação (PRO, área 14): cada painel com o que recebeu, o
 * que custou e o que sobrou no período. O painel é o patrimônio ligado ao
 * produto de locação; dois produtos do mesmo painel somam na mesma linha.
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

    const products = await this.prisma.product.findMany({
      where: { companyId, structure: 'RENTAL' },
      select: {
        id: true,
        name: true,
        isActive: true,
        rentalSingle: true,
        rentalAssetId: true,
      },
      orderBy: { name: 'asc' },
    });
    const linked = products.filter((product) => product.rentalAssetId);
    const productIds = linked.map((product) => product.id);
    const assetIds = [
      ...new Set(linked.map((product) => product.rentalAssetId as string)),
    ];

    const [assets, rented, receipts] = await Promise.all([
      this.prisma.asset.findMany({
        where: { companyId, id: { in: assetIds } },
        include: ASSET_INCLUDE,
      }),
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

    const assetOf = new Map(
      linked.map((product) => [product.id, product.rentalAssetId as string]),
    );
    type Receipt = {
      id: string;
      quotationId: string;
      quotationNumber: number | null;
      client: string | null;
      start: Date | null;
      end: Date | null;
      received: number;
    };
    const receiptsByAsset = new Map<string, Receipt[]>();
    for (const sale of sales) {
      const valueOf = (item: {
        finalValue: number | null;
        totalValue: number | null;
      }) => item.finalValue ?? item.totalValue ?? 0;
      const saleValue =
        sale.quotationProduct.reduce((sum, item) => sum + valueOf(item), 0) +
        (sale.deliveryInfo?.value ?? 0);
      for (const item of sale.quotationProduct) {
        const assetId = item.productId ? assetOf.get(item.productId) : null;
        if (!assetId) continue;
        const list = receiptsByAsset.get(assetId) ?? [];
        list.push({
          id: item.id,
          quotationId: sale.id,
          quotationNumber: sale.quotationNumber,
          client: sale.client?.name ?? null,
          start: item.rentalStart,
          end: item.rentalEnd,
          received: receivedShareOf(
            receipts.get(sale.id) ?? 0,
            valueOf(item),
            saleValue,
          ),
        });
        receiptsByAsset.set(assetId, list);
      }
    }

    const now = new Date();
    const rows = assets
      .map((asset) => {
        const computed = computeAsset(asset, now);
        const own = linked.filter((item) => item.rentalAssetId === asset.id);
        const ownIds = new Set(own.map((item) => item.id));
        // Os mesmos custos do total do patrimônio; o bem inativo não custa
        const costs = asset.active
          ? [
              {
                id: 'depreciation',
                name: 'Depreciação',
                monthly: computed.depreciation.monthlyDepreciation ?? 0,
              },
              ...computed.costs
                .filter((cost) => cost.nature !== 'SETUP_VARIABLE')
                .map((cost) => ({
                  id: cost.id,
                  name: cost.name,
                  monthly: cost.monthlyCost,
                })),
            ]
              .filter((cost) => cost.monthly > 0)
              .map((cost) => ({
                ...cost,
                value: costInPeriod(cost.monthly, period),
              }))
          : [];
        const list = receiptsByAsset.get(asset.id) ?? [];
        const received = list.reduce((sum, item) => sum + item.received, 0);
        const cost = costs.reduce((sum, item) => sum + item.value, 0);
        return {
          id: asset.id,
          name: asset.name,
          active: asset.active,
          products: own.map(({ id, name }) => ({ id, name })),
          occupiedDays: occupiedDaysOf(
            rented
              .filter((item) => ownIds.has(item.productId as string))
              .map((item) => ({
                start: item.rentalStart as Date,
                end: item.rentalEnd as Date,
              })),
            new Date(`${startDate}T00:00:00.000Z`),
            new Date(`${endDate}T00:00:00.000Z`),
          ),
          referenceDays: referenceDaysOf(
            asset.detailed ? computed.productivity : null,
            own.every((item) => item.rentalSingle),
            period,
          ),
          received,
          cost,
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
      // Os produtos de locação que ainda não dizem qual é o patrimônio
      unlinked: products
        .filter((product) => product.isActive && !product.rentalAssetId)
        .map(({ id, name }) => ({ id, name })),
    };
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
