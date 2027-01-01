import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'nestjs-prisma';
import * as jspdf from 'jspdf';
import { PricingParametersService } from '../../pricing/pricing-parameters.service';
import { ownCostOf } from './item-own-cost';

/** Um recurso do retrato (ORC-10): estimado e, depois, realizado (ORC-9). */
type ResultResource = {
  kind: string;
  name: string;
  unit: string;
  quantity: number;
  unitCost: number | null;
  cost: number;
  // A venda sugerida do recurso no retrato; nulo onde o retrato não guarda
  // (a lista informada pelo vendedor). A tela reparte o preço do item por
  // ela, como a Estimativa de Custos do legado (20/11/2026)
  sale: number | null;
  actualQuantity: number | null;
  actualCost: number | null;
};

type ResultLine = {
  id: string;
  kind: string;
  name: string;
  sector: string;
  price: number | null;
  cost: number;
  resolvedAt: string | null;
  resolved: ResultResource[];
};

const QUOTATION_NOT_FOUND = 'Orçamento não encontrado';

// Margem em percentual com uma casa (38,0 = 38,0 %)
const marginOf = (result: number, revenue: number) =>
  revenue > 0 ? Math.round((result / revenue) * 1000) / 10 : 0;

type Raw = Record<string, unknown>;
const num = (value: unknown) => (typeof value === 'number' ? value : 0);
const numOrNull = (value: unknown) =>
  typeof value === 'number' ? value : null;
const text = (value: unknown) => (typeof value === 'string' ? value : '');

/**
 * Os recursos de um retrato, qualquer que seja a origem: as etapas da
 * composição do item (com as linhas dentro), as linhas resolvidas de um
 * processo, ou a parte (as etapas do produto). Na lista, cada item informado
 * é um recurso.
 */
const resourcesOf = (resolved: unknown): ResultResource[] => {
  if (!Array.isArray(resolved)) return [];
  return (resolved as Raw[]).flatMap((entry) => {
    if (Array.isArray(entry.lines)) return resourcesOf(entry.lines);
    if (Array.isArray(entry.entries) && entry.entries.length) {
      return (entry.entries as Raw[]).map((item) => ({
        kind: text(entry.kind),
        name: text(item.name),
        unit: text(item.unit),
        quantity: num(item.quantity),
        unitCost: numOrNull(item.unitCost),
        cost: num(item.cost),
        sale: numOrNull(item.sale),
        actualQuantity: null,
        actualCost: null,
      }));
    }
    return [
      {
        kind: text(entry.kind),
        name: text(entry.resource) || text(entry.name),
        unit: text(entry.unit),
        quantity: num(entry.quantity),
        unitCost: numOrNull(entry.unitCost),
        cost: num(entry.cost),
        sale: numOrNull(entry.sale),
        actualQuantity: numOrNull(entry.actualQuantity),
        actualCost: numOrNull(entry.actualCost),
      },
    ];
  });
};

type BillingInstallment = {
  value: number;
  paymentConditionId: string;
  paymentCondition: {
    costType: 'PERCENT' | 'VALUE';
    installments: { installment: number; operatorFeeRate: number }[];
  } | null;
};

/**
 * A cobrança: a taxa da operadora (operatorFeeRate, o custo da empresa) das
 * parcelas do orçamento, pela mesma regra do repasse (lib/paymentFee do
 * front). Em %, a linha N da condição é a taxa da venda em N parcelas, sobre
 * o valor pago naquela forma; sem a linha N, vale a última. Em R$ (boleto),
 * centavos por parcela. A entrada é uma forma à parte, com as suas parcelas.
 */
export const billingCostOf = (installments: BillingInstallment[]) => {
  const groups = new Map<string, BillingInstallment[]>();
  for (const item of installments) {
    groups.set(item.paymentConditionId, [
      ...(groups.get(item.paymentConditionId) ?? []),
      item,
    ]);
  }
  let total = 0;
  for (const parts of groups.values()) {
    const condition = parts[0].paymentCondition;
    const rows = [...(condition?.installments ?? [])].sort(
      (a, b) => a.installment - b.installment,
    );
    if (!condition || !rows.length) continue;
    if (condition.costType === 'VALUE') {
      total += (rows[0].operatorFeeRate || 0) * parts.length;
      continue;
    }
    const rate = rows[Math.min(parts.length, rows.length) - 1].operatorFeeRate;
    const paid = parts.reduce((sum, part) => sum + (part.value || 0), 0);
    total += (paid * (rate || 0)) / 100;
  }
  return Math.round(total);
};

const brl = (cents: number) =>
  (cents / 100).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });

/**
 * O resultado previsto da venda (ORC-8): receita, custo de produção pelo
 * retrato gravado (ORC-10, sem refazer a conta com o custo de hoje),
 * comissão do perfil do vendedor e tributos da Precificação. É uma tela de
 * método: rota com permissão própria, desligada no perfil de vendedor.
 */
@Injectable()
export class QuotationResultService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: PricingParametersService,
  ) {}

  async result(quotationId: string) {
    const quotation = await this.prisma.quotation.findUnique({
      where: { id: quotationId },
      select: {
        companyId: true,
        totalValue: true,
        quotationNumber: true,
        status: true,
        createdAt: true,
        approvedAt: true,
        series: { select: { code: true } },
        client: { select: { name: true } },
        seller: {
          select: {
            name: true,
            sellerProfile: { select: { commission: true } },
          },
        },
        // As despesas da venda da Estimativa de Custos (20/11/2026): o custo
        // da entrega, a comissão do orçamento (agência) e a taxa da
        // operadora de cada parcela (cobrança)
        deliveryInfo: { select: { cost: true } },
        quotationPayment: {
          select: {
            finalValue: true,
            commission: { select: { totalCommission: true } },
            quotationInstallment: {
              select: {
                value: true,
                paymentConditionId: true,
                paymentCondition: {
                  select: {
                    costType: true,
                    installments: {
                      select: { installment: true, operatorFeeRate: true },
                    },
                  },
                },
              },
            },
          },
        },
        quotationProduct: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            description: true,
            finalValue: true,
            linesTotal: true,
            quantity: true,
            // O custo do item sem composição (terceirizado e material de
            // venda direta): o gravado na aprovação ou, antes dela, o de hoje
            ownCost: true,
            materialId: true,
            supplier: { select: { name: true } },
            product: {
              select: {
                name: true,
                isOutsourced: true,
                outsourcedCost: true,
                sector: { select: { name: true } },
                suppliers: {
                  take: 1,
                  orderBy: { name: 'asc' },
                  select: { name: true },
                },
              },
            },
            material: {
              select: {
                name: true,
                cost: true,
                unit: true,
                sector: { select: { name: true } },
              },
            },
            materialVariation: { select: { cost: true } },
            items: {
              select: {
                unitKind: true,
                quantity: true,
                width: true,
                height: true,
                length: true,
                volume: true,
                weight: true,
                distance: true,
                duration: true,
              },
            },
            snapshot: { select: { data: true, computedAt: true } },
            lines: {
              orderBy: { createdAt: 'asc' },
              select: {
                id: true,
                kind: true,
                name: true,
                sector: true,
                price: true,
                cost: true,
                resolved: true,
                resolvedAt: true,
              },
            },
          },
        },
      },
    });
    if (!quotation) throw new NotFoundException(QUOTATION_NOT_FOUND);

    // A venda que nunca foi aprovada (em digitação, pendente, vencida ou
    // recusada): nada foi gravado ainda, o custo do cadastro é o de hoje
    const stillOpen =
      !quotation.approvedAt &&
      !['APPROVED', 'DONE', 'CLOSED'].includes(quotation.status);
    const items = quotation.quotationProduct.map((item) => {
      const snapshot = (item.snapshot?.data ?? null) as Raw | null;
      // As etapas da composição do item, como linhas sem preço próprio: o
      // preço é o do item
      const stages: ResultLine[] = Array.isArray(snapshot?.stages)
        ? (snapshot!.stages as Raw[]).map((stage) => ({
            id: text(stage.blockId),
            kind: 'STAGE',
            name: text(stage.name),
            sector: text(stage.sector),
            price: null,
            cost: num(stage.cost),
            resolvedAt: item.snapshot!.computedAt.toISOString(),
            resolved: resourcesOf(stage.lines),
          }))
        : [];
      const added: ResultLine[] = item.lines.map((line) => ({
        id: line.id,
        kind: line.kind,
        name: line.name,
        sector: line.sector,
        price: line.price,
        cost: line.cost,
        resolvedAt: line.resolvedAt.toISOString(),
        // O terceirizado não tem retrato: o custo digitado é o recurso
        resolved:
          line.kind === 'LOOSE'
            ? [
                {
                  kind: 'OUTSOURCED',
                  name: line.name,
                  unit: 'un',
                  quantity: 1,
                  unitCost: line.cost,
                  cost: line.cost,
                  sale: line.price,
                  actualQuantity: null,
                  actualCost: null,
                },
              ]
            : resourcesOf(line.resolved),
      }));
      const total = item.finalValue ?? 0;
      // O item sem composição que tem custo no cadastro (01/01/2027): o
      // produto terceirizado e o material de venda direta. Com composição,
      // vale o retrato. Da aprovação em diante só o valor gravado nela: a
      // venda antiga, sem ele, continua sem custo em vez de ganhar o de hoje
      const live = snapshot ? null : ownCostOf(item);
      const ownCost = snapshot
        ? null
        : (item.ownCost ?? (stillOpen ? (live?.cost ?? null) : null));
      const own =
        ownCost === null
          ? null
          : {
              kind: live?.kind ?? (item.materialId ? 'MATERIAL' : 'OUTSOURCED'),
              quantity: live?.quantity ?? (item.quantity || 1),
              unit: live?.unit ?? 'un',
            };
      const sectorName =
        item.product?.sector?.name ?? item.material?.sector?.name ?? '';
      const ownLine: ResultLine[] =
        own && ownCost !== null
          ? [
              {
                id: `own-${item.id}`,
                kind: 'STAGE',
                name: sectorName,
                sector: sectorName,
                price: null,
                cost: ownCost,
                resolvedAt: (
                  quotation.approvedAt ?? quotation.createdAt
                ).toISOString(),
                resolved: [
                  {
                    kind: own.kind,
                    name:
                      own.kind === 'OUTSOURCED'
                        ? (item.supplier?.name ??
                          item.product?.suppliers?.[0]?.name ??
                          item.product?.name ??
                          '')
                        : (item.material?.name ?? ''),
                    unit: own.unit,
                    quantity: own.quantity,
                    unitCost: own.quantity > 0 ? ownCost / own.quantity : null,
                    cost: ownCost,
                    // O preço do item fora as linhas acrescentadas: a tela
                    // reparte o valor do item pela venda de cada recurso
                    sale: Math.max(0, total - (item.linesTotal ?? 0)),
                    actualQuantity: null,
                    actualCost: null,
                  },
                ],
              },
            ]
          : [];
      const lines = [...stages, ...ownLine, ...added];
      const cost = lines.reduce((sum, line) => sum + line.cost, 0);
      return {
        itemId: item.id,
        name: item.description || item.product?.name || '',
        total,
        cost,
        margin: marginOf(total - cost, total),
        // Item sem retrato, sem custo no cadastro e sem linha: o custo dele
        // não é conhecido
        costKnown: !!snapshot || lines.length > 0,
        lines,
      };
    });

    const revenue =
      quotation.quotationPayment?.finalValue ??
      quotation.totalValue ??
      items.reduce((sum, item) => sum + item.total, 0);
    const productionCost = items.reduce((sum, item) => sum + item.cost, 0);
    const commissionPercent = quotation.seller?.sellerProfile?.commission ?? 0;
    const charges = await this.pricing.chargesOf(quotation.companyId);
    // A tributação da Precificação vem em décimos de ponto
    const taxesPercent = charges.taxation / 10;
    const commission = Math.round((revenue * commissionPercent) / 100);
    const taxes = Math.round((revenue * taxesPercent) / 100);
    const delivery = Math.round(quotation.deliveryInfo?.cost ?? 0);
    const agencyCommission = Math.round(
      quotation.quotationPayment?.commission?.totalCommission ?? 0,
    );
    const billing = billingCostOf(
      quotation.quotationPayment?.quotationInstallment ?? [],
    );
    const result =
      revenue -
      productionCost -
      commission -
      taxes -
      delivery -
      billing -
      agencyCommission;

    // O veículo (veículos, fase 1): o km previsto (vendido) e o rodado nas
    // saídas fechadas, pelas paradas das tarefas desta venda
    const stops = await this.prisma.productionTripStop.findMany({
      where: {
        task: { project: { quotationId } },
        trip: { status: { not: 'CANCELED' } },
      },
      select: {
        taskId: true,
        plannedKm: true,
        km: true,
        description: true,
        trip: { select: { number: true, status: true } },
      },
    });
    // O previsto é da tarefa (o km vendido), uma vez só: a parada não feita
    // e reagendada em outra saída não conta de novo. Vale o da saída mais
    // recente. O rodado é de cada saída fechada (o veículo andou nas duas).
    const plannedByTask = new Map<string, { trip: number; km: number }>();
    for (const stop of stops) {
      const key = stop.taskId ?? stop.description;
      const current = plannedByTask.get(key);
      if (!current || stop.trip.number > current.trip) {
        plannedByTask.set(key, {
          trip: stop.trip.number,
          km: stop.plannedKm || 0,
        });
      }
    }
    // Uma casa: a soma de décimos não sai como 30.000000000000004
    const km1 = (value: number) => Math.round(value * 10) / 10;
    const vehicleKm = stops.length
      ? {
          planned: km1(
            [...plannedByTask.values()].reduce((sum, row) => sum + row.km, 0),
          ),
          driven: km1(
            stops
              .filter((stop) => stop.trip.status === 'DONE')
              .reduce((sum, stop) => sum + (stop.km || 0), 0),
          ),
          stops: stops.map((stop) => ({
            trip: stop.trip.number,
            description: stop.description,
            planned: stop.plannedKm === null ? null : km1(stop.plannedKm),
            driven:
              stop.trip.status === 'DONE' && stop.km !== null
                ? km1(stop.km)
                : null,
          })),
        }
      : null;

    return {
      // A venda ("3352-V1") e o cliente, para o topo da tela
      reference: [quotation.quotationNumber, quotation.series?.code]
        .filter((part) => part !== null && part !== undefined && part !== '')
        .join('-'),
      client: quotation.client?.name ?? null,
      // O cabeçalho da Estimativa de Custos do legado (20/11/2026)
      seller: quotation.seller?.name ?? null,
      status: quotation.status,
      createdAt: quotation.createdAt.toISOString(),
      approvedAt: quotation.approvedAt?.toISOString() ?? null,
      revenue,
      productionCost,
      commission: { percent: commissionPercent, value: commission },
      taxes: { percent: taxesPercent, value: taxes },
      delivery,
      billing,
      agencyCommission,
      result,
      margin: marginOf(result, revenue),
      items,
      vehicleKm,
    };
  }

  /**
   * O resultado em PDF, com empresa, usuário e data em todas as páginas
   * (SEG-3): o arquivo que sai identifica quem tirou.
   */
  async exportPdf(
    quotationId: string,
    who: { userName: string; at: Date },
  ): Promise<{ file: Buffer; name: string }> {
    const data = await this.result(quotationId);
    const header = await this.prisma.quotation.findUnique({
      where: { id: quotationId },
      select: {
        quotationNumber: true,
        series: { select: { code: true } },
        company: { select: { name: true } },
        client: { select: { name: true } },
      },
    });
    const sale = [header?.quotationNumber, header?.series?.code]
      .filter((part) => part !== null && part !== undefined && part !== '')
      .join('-');
    const stamp = `${header?.company?.name ?? ''} · ${who.userName} · ${who.at.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`;

    const doc = new jspdf.jsPDF('p', 'pt', 'a4');
    const width = doc.internal.pageSize.getWidth();
    const height = doc.internal.pageSize.getHeight();
    const left = 40;
    let y = 70;

    const ensure = (space: number) => {
      if (y + space > height - 50) {
        doc.addPage();
        y = 70;
      }
    };
    const row = (label: string, value: string, bold = false) => {
      ensure(16);
      doc.setFont('helvetica', bold ? 'bold' : 'normal');
      doc.text(label, left, y);
      doc.text(value, width - left, y, { align: 'right' });
      y += 16;
    };

    doc.setFontSize(14).setFont('helvetica', 'bold');
    doc.text(`Resultado previsto · venda ${sale}`, left, y);
    y += 18;
    doc.setFontSize(10).setFont('helvetica', 'normal');
    if (header?.client?.name) {
      doc.text(`Cliente: ${header.client.name}`, left, y);
      y += 20;
    }

    row('Receita', brl(data.revenue), true);
    row('Custo de produção', brl(data.productionCost));
    row(`Comissão (${data.commission.percent} %)`, brl(data.commission.value));
    row(`Tributos (${data.taxes.percent} %)`, brl(data.taxes.value));
    row('Comissão da agência', brl(data.agencyCommission));
    row('Entrega', brl(data.delivery));
    row('Cobrança', brl(data.billing));
    row('Resultado', brl(data.result), true);
    row('Margem', `${data.margin.toLocaleString('pt-BR')} %`);
    y += 10;

    for (const item of data.items) {
      ensure(40);
      doc.setFont('helvetica', 'bold');
      doc.text(item.name, left, y);
      doc.text(
        `${brl(item.total)} · custo ${brl(item.cost)} · margem ${item.margin.toLocaleString('pt-BR')} %`,
        width - left,
        y,
        { align: 'right' },
      );
      y += 16;
      doc.setFont('helvetica', 'normal');
      for (const line of item.lines) {
        ensure(14);
        doc.text(`${line.name} · ${line.sector}`, left + 12, y);
        doc.text(brl(line.cost), width - left, y, { align: 'right' });
        y += 14;
        for (const resource of line.resolved) {
          ensure(12);
          doc.setFontSize(8);
          doc.text(
            `${resource.name} · ${resource.quantity.toLocaleString('pt-BR', { maximumFractionDigits: 3 })} ${resource.unit}`,
            left + 24,
            y,
          );
          doc.text(brl(resource.cost), width - left, y, { align: 'right' });
          doc.setFontSize(10);
          y += 12;
        }
      }
      y += 8;
    }

    // Empresa, usuário e data em todas as páginas (SEG-3)
    const pages = doc.getNumberOfPages();
    for (let page = 1; page <= pages; page++) {
      doc.setPage(page);
      doc.setFontSize(8).setFont('helvetica', 'normal');
      doc.text(stamp, left, 30);
      doc.text(`Página ${page} de ${pages}`, width - left, height - 25, {
        align: 'right',
      });
      doc.text('Documento interno: custo e margem da venda', left, height - 25);
    }

    return {
      file: Buffer.from(doc.output('arraybuffer')),
      name: `resultado-venda-${sale || quotationId}.pdf`,
    };
  }
}
