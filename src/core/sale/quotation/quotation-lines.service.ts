import {
  CLOSED_FIELD_ID,
  closedPriceFor,
  closedPriceOf,
} from '../../assembly/closed-price';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, QuotationLineKind } from '@prisma/client';
import { PrismaService } from 'nestjs-prisma';
import { UnitKind } from '../../assembly/engine/types';
import { LineChoice, ProcessService } from '../../assembly/process.service';
import { ProductSaleService } from '../../assembly/product-sale.service';
import { sheetFormatKey } from '../../material/paper';
import { PlanControlService } from '../../plan/plan-control.service';
import { ProductionProjectService } from '../../production/production-project.service';
import {
  SalesSettingsService,
  outsourcedPrice,
} from '../sales-settings/sales-settings.service';
import { ItemLineDto } from './dto/item-line.dto';
import {
  VARIATION_WITHOUT_PRICE,
  isPrintStructure,
  variationForSale,
} from '../../product-variation/product-variation.service';
import {
  AddOutsourcedItemDto,
  PreviewOutsourcedItemDto,
} from './dto/outsourced-item.dto';
import { COMMERCIAL_FACTOR } from '../../assembly/assembly-graph';
import {
  PartProduct,
  byPerimeter,
  isMeasured,
  partAmount,
  partMeasureOf,
  pricePart,
} from './part-price';
import { itemValue, recalculateQuotationTotal } from './quotation-totals';
import { LINE_VIEW_SELECT } from './quotation.includes';

export const LINE_NOT_FOUND = 'Linha não encontrada';
const ITEM_NOT_FOUND = 'Item não encontrado';
const NOT_OPEN = 'Só dá para mexer no item com o orçamento em digitação';
export const APPROVED_WITH_STOCK =
  'A O.S. aprovada não se altera. Para mudar, use "Refazer a O.S."';
const MEASURE_REQUIRED = 'Informe a medida da linha';

// Dinheiro das respostas das linhas: sem `values:values:view`, não sai
const LINE_MONEY = [
  'price',
  'unitPrice',
  'suggestedPrice',
  'markup',
  'linesTotal',
  'total',
];

type Measure = { quantity: number; width: number; height: number };
type FieldValue = { fieldId: string; value: number };
type Instruction = { stage: string; text: string };
/** Uma linha "Escolha de um" do processo, com as opções e a que valeu. */
type ProcessChoice = {
  lineId: string;
  name: string;
  selectedId: string;
  options: { id: string; name: string }[];
};

/** O nome do que foi escolhido, para a linha do orçamento dizer (PS 2 mm). */
const choiceTags = (choices: ProcessChoice[] | null | undefined) =>
  (choices ?? [])
    .map(
      (choice) =>
        choice.options.find((option) => option.id === choice.selectedId)?.name,
    )
    .filter((name): name is string => !!name);

/**
 * As escolhas já gravadas na linha: o recurso de cada linha do processo, do
 * retrato dela. A conta refeita com a medida nova mantém o que o vendedor
 * escolheu, em vez de voltar à opção padrão.
 */
const storedChoices = (resolved: unknown): LineChoice[] =>
  Array.isArray(resolved)
    ? resolved
        .filter(
          (row) =>
            row &&
            typeof row.lineId === 'string' &&
            typeof row.resourceId === 'string',
        )
        .map((row) => ({ lineId: row.lineId, resourceId: row.resourceId }))
    : [];

/** O cálculo de uma linha, antes de gravar. */
type LineQuote = {
  kind: QuotationLineKind;
  name: string;
  sector: string;
  tags: string[];
  processId: string | null;
  productId: string | null;
  supplierId: string | null;
  supplierName: string | null;
  followsBase: boolean | null;
  followsBaseDefault: boolean | null;
  measure: Measure | null;
  fields: FieldValue[] | null;
  price: number;
  cost: number;
  resolved: unknown;
  /** As linhas "Escolha de um" do processo, para a tela mostrar a lista */
  choices?: ProcessChoice[];
  instructions: Instruction[];
  suggestedPrice: number | null;
  markup: number | null;
  /** A variação do produto acrescentado (o acabamento do LITE) */
  variationId?: string | null;
  /** Como o preço do produto acrescentado se formou, para a tela explicar */
  detail?: PartDetail | null;
};

type PartDetail = {
  unitKind: UnitKind;
  /** Centavos por unidade comercial */
  unitPrice: number;
  /** A faixa de quantidade que valeu ("a partir de") */
  tierFrom: number | null;
  /** A quantidade mínima cobrada, quando a vendida ficou abaixo */
  minimum: number | null;
};

type ItemContext = {
  id: string;
  companies: string[];
  measure: Measure;
  /** O tamanho da folha do papel do item; nulo no item sem papel */
  format: string | null;
};

// O papel da variação do item, para o preço do complemento por tamanho
const ITEM_PAPER = {
  select: {
    paper: {
      select: { sheetFormat: true, sheetWidth: true, sheetHeight: true },
    },
  },
} satisfies Prisma.ProductVariationDefaultArgs;

const bad = (message: string): never => {
  throw new BadRequestException(message);
};

const num = (value: number) =>
  value.toLocaleString('pt-BR', { maximumFractionDigits: 3 });

// "1 un", "3 × 1 m": a medida da linha em metros, como a tela mostra
const measureTags = (measure: Measure) => [
  `${num(measure.quantity)} un`,
  `${num(measure.width / 1000)} × ${num(measure.height / 1000)} m`,
];

// A medida da parte como a tela mostra: só quantidade no vendido por
// unidade, quantidade e metros no vendido por metro. O metro que veio do
// contorno do item diz que é perímetro (30/12/2026)
const partTags = (unitKind: UnitKind, measure: Measure, perimeter = false) =>
  unitKind === 'AREA'
    ? measureTags(measure)
    : unitKind === 'LENGTH'
      ? [
          `${num(measure.quantity)} un`,
          `${num(measure.width / 1000)} m${perimeter ? ' de perímetro' : ''}`,
        ]
      : [`${num(measure.quantity)} un`];

// A proporção da parte ao mudar a medida do item (contrato, módulo 2)
const partMeasure = (measure: Measure) =>
  measure.quantity * (measure.width || 1) * (measure.height || 1);

const asJson = (value: unknown) =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

const omit = <T extends Record<string, unknown>>(body: T, values: boolean) => {
  if (values) return body;
  const prune = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(prune);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !LINE_MONEY.includes(key))
        .map(([key, child]) => [key, prune(child)]),
    );
  };
  return prune(body) as T;
};

/**
 * As linhas acrescentadas dentro do item do orçamento (ORC-5, MS-15): o item
 * é um recipiente aberto, como no legado. Cada linha guarda preço, custo e o
 * retrato do cálculo (ORC-10); a tela recebe só o preço, e só com a
 * permissão de valores (ORC-7). O valor do item soma as linhas por fora do
 * desconto.
 */
@Injectable()
export class QuotationLinesService {
  private readonly logger = new Logger(QuotationLinesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly processes: ProcessService,
    private readonly productSale: ProductSaleService,
    private readonly settings: SalesSettingsService,
    private readonly planControl: PlanControlService,
    private readonly production: ProductionProjectService,
  ) {}

  /**
   * Depois de mudar o item da O.S. aprovada (ELITE): as tarefas de produção
   * acompanham o retrato novo. A falha fica no log e não desfaz a edição,
   * que já foi gravada.
   */
  async afterItemChange(itemId: string) {
    try {
      await this.production.syncItem(itemId);
    } catch (error) {
      this.logger.error(
        `Tarefas de produção do item ${itemId} não acompanharam a O.S.: ${error.message}`,
      );
    }
  }

  /**
   * A O.S. aprovada não se altera (GP-51, Maicol, 23/11/2026): para mudar,
   * "Refazer a O.S." cancela a atual e cria a nova. Antes, a conta sem
   * estoque mudava a composição, a medida e o valor do item depois de
   * aprovado (PO, 14/10/2026), e o Fluxo financeiro ficava com o valor
   * antigo (relatório do START, 02/12/2026). Fica o ponto único, para quem
   * pergunta.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async approvedEditable(_companyId: string): Promise<boolean> {
    return false;
  }

  /* ---------------------------------------------------------------- rotas */

  /** O preço da linha antes de gravar, para o painel "Acrescentar". */
  async preview(
    quotationId: string,
    itemId: string,
    dto: ItemLineDto,
    values: boolean,
  ) {
    const item = await this.itemOf(quotationId, itemId);
    const quote = await this.quote(item, dto, values);
    return omit(
      {
        price: quote.price,
        tags: quote.tags,
        followsBaseDefault: quote.followsBaseDefault,
        instructions: quote.instructions,
        suggestedPrice: quote.suggestedPrice,
        markup: quote.markup,
        ...(quote.detail ? { detail: quote.detail } : {}),
        // As listas de "Escolha de um" do processo, com a opção desta conta
        choices: quote.choices ?? [],
      },
      values,
    );
  }

  async add(
    quotationId: string,
    itemId: string,
    dto: ItemLineDto,
    values: boolean,
  ) {
    const item = await this.itemOf(quotationId, itemId);
    const quote = await this.quote(item, dto, values);
    const line = await this.prisma.quotationItemLine.create({
      data: { quotationProductId: item.id, ...this.lineData(quote) },
      select: LINE_VIEW_SELECT,
    });
    const summary = await this.refreshItem(item.id);
    await this.afterItemChange(item.id);
    return omit({ line, item: summary }, values);
  }

  /**
   * A linha já lançada, com a medida, a quantidade ou o material trocados
   * (Maicol, 02/01/2027): refeita no lugar dela, sem sair do item. O processo
   * ou o produto é sempre o da linha; a tela manda só o que se altera.
   */
  async update(
    quotationId: string,
    itemId: string,
    lineId: string,
    dto: ItemLineDto,
    values: boolean,
  ) {
    const item = await this.itemOf(quotationId, itemId);
    const current = await this.prisma.quotationItemLine.findFirst({
      where: { id: lineId, quotationProductId: item.id },
      select: { id: true, kind: true, processId: true, productId: true },
    });
    if (!current || current.kind !== dto.kind) {
      throw new NotFoundException(LINE_NOT_FOUND);
    }
    // O terceirizado não volta à tela com o custo (ORC-7), e o avulso como
    // item tem a edição dele (updateOutsourced)
    if (current.kind === 'LOOSE') bad('O terceirizado não se altera por aqui');
    const quote = await this.quote(
      item,
      {
        ...dto,
        processId: current.processId ?? undefined,
        productId: current.productId ?? undefined,
        replaces: current.id,
      },
      values,
    );
    const line = await this.prisma.quotationItemLine.update({
      where: { id: current.id },
      data: { ...this.lineData(quote), resolvedAt: new Date() },
      select: LINE_VIEW_SELECT,
    });
    const summary = await this.refreshItem(item.id);
    await this.afterItemChange(item.id);
    return omit({ line, item: summary }, values);
  }

  /** O que a linha guarda do cálculo, ao lançar e ao editar. */
  private lineData(quote: LineQuote) {
    return {
      kind: quote.kind,
      name: quote.name,
      sector: quote.sector,
      tags: quote.tags,
      processId: quote.processId,
      productId: quote.productId,
      variationId: quote.variationId ?? null,
      supplierId: quote.supplierId,
      supplierName: quote.supplierName,
      followsBase: quote.followsBase,
      measure: quote.measure ? asJson(quote.measure) : Prisma.DbNull,
      fields: quote.fields ? asJson(quote.fields) : Prisma.DbNull,
      price: quote.price,
      cost: quote.cost,
      resolved:
        quote.resolved !== null && quote.resolved !== undefined
          ? asJson(quote.resolved)
          : Prisma.DbNull,
    };
  }

  /* ------------------------------------- terceirizado como item (T-6) */

  private async quotationCompany(quotationId: string) {
    const quotation = await this.prisma.quotation.findUnique({
      where: { id: quotationId },
      select: { companyId: true },
    });
    if (!quotation) throw new NotFoundException('Orçamento não encontrado');
    return quotation.companyId;
  }

  /** O preço sugerido do serviço avulso: custo + acréscimo sobre o custo. */
  async previewOutsourced(
    quotationId: string,
    dto: PreviewOutsourcedItemDto,
    values: boolean,
  ) {
    const companyId = await this.quotationCompany(quotationId);
    const markup = await this.settings.outsourcedMarkupOf(companyId);
    const suggestedPrice = outsourcedPrice(dto.cost, markup);
    return omit({ markup, suggestedPrice }, values);
  }

  /** Nome, fornecedor e preço do terceirizado avulso, ao lançar e ao editar. */
  private async outsourcedQuote(
    companyId: string,
    dto: AddOutsourcedItemDto,
    values: boolean,
  ) {
    const name = dto.name?.trim();
    if (!name) bad('Informe o nome do serviço');
    const supplier = await this.prisma.supplier.findFirst({
      where: { id: dto.supplierId, companyId },
      select: { id: true, name: true },
    });
    if (!supplier) throw new NotFoundException('Fornecedor não encontrado');
    // O setor da venda, um dos da empresa (01/01/2027)
    let sectorId: string | null = null;
    if (dto.sectorId) {
      const sector = await this.prisma.companySector.findFirst({
        where: { id: dto.sectorId, companyId },
        select: { id: true },
      });
      if (!sector) throw new NotFoundException('Setor não encontrado');
      sectorId = sector.id;
    }
    const markup = await this.settings.outsourcedMarkupOf(companyId);
    const suggestedPrice = outsourcedPrice(dto.cost, markup);
    // O preço digitado só vale de quem vê valores; os outros gravam o sugerido
    const unitPrice =
      values && dto.price !== undefined ? dto.price : suggestedPrice;
    const quantity = dto.quantity || 1;
    return {
      name: name!,
      supplier,
      markup,
      suggestedPrice,
      quantity,
      line: {
        name: name!,
        sector: `Terceirizado · ${supplier.name}`,
        sectorId,
        supplierId: supplier.id,
        supplierName: supplier.name,
        price: unitPrice * quantity,
        // Vira despesa no financeiro quando a venda acontece (T-3)
        cost: dto.cost * quantity,
      },
    };
  }

  /**
   * O terceirizado avulso do orçamento, com a linha que guarda fornecedor,
   * custo e preço. Editar só com o orçamento em digitação: depois de
   * aprovado, a conta a pagar ao fornecedor já nasceu com o custo.
   */
  private async outsourcedItem(quotationId: string, itemId: string) {
    const item = await this.prisma.quotationProduct.findFirst({
      where: { id: itemId, quotationId, origin: 'OUTSOURCED' },
      select: {
        id: true,
        description: true,
        quantity: true,
        quotation: { select: { status: true, companyId: true } },
        lines: {
          select: {
            id: true,
            sectorId: true,
            supplierId: true,
            supplierName: true,
            price: true,
            cost: true,
          },
          orderBy: { createdAt: 'asc' },
          take: 1,
        },
      },
    });
    if (!item?.lines.length) throw new NotFoundException(ITEM_NOT_FOUND);
    return item;
  }

  /** O terceirizado avulso para a janela de editar; custo só com valores. */
  async outsourcedOf(quotationId: string, itemId: string, values: boolean) {
    const item = await this.outsourcedItem(quotationId, itemId);
    const [line] = item.lines;
    const quantity = item.quantity || 1;
    return {
      name: item.description,
      sectorId: line.sectorId,
      supplierId: line.supplierId,
      supplierName: line.supplierName,
      quantity,
      ...(values
        ? {
            cost: Math.round((line.cost ?? 0) / quantity),
            price: Math.round((line.price ?? 0) / quantity),
          }
        : {}),
    };
  }

  async updateOutsourced(
    quotationId: string,
    itemId: string,
    dto: AddOutsourcedItemDto,
    values: boolean,
  ) {
    const item = await this.outsourcedItem(quotationId, itemId);
    if (item.quotation.status !== 'OPEN') bad(NOT_OPEN);
    const quote = await this.outsourcedQuote(
      item.quotation.companyId,
      dto,
      values,
    );
    await this.prisma.$transaction([
      this.prisma.quotationProduct.update({
        where: { id: item.id },
        data: { description: quote.name, quantity: quote.quantity },
      }),
      this.prisma.quotationItemLine.update({
        where: { id: item.lines[0].id },
        data: quote.line,
      }),
    ]);
    const summary = await this.refreshItem(item.id);
    await this.afterItemChange(item.id);
    return omit(
      {
        item: summary,
        suggestedPrice: quote.suggestedPrice,
        markup: quote.markup,
      },
      values,
    );
  }

  /**
   * O serviço terceirizado avulso como item do orçamento (T-6): um item sem
   * produto (origin OUTSOURCED) com uma linha avulsa guardando fornecedor,
   * custo e preço, para a conta a pagar nascer na aprovação como a do
   * terceirizado dentro do item. Só quantidade e custo unitário, sem medida.
   */
  async addOutsourced(
    quotationId: string,
    dto: AddOutsourcedItemDto,
    values: boolean,
  ) {
    const companyId = await this.quotationCompany(quotationId);
    const { name, quantity, markup, suggestedPrice, line } =
      await this.outsourcedQuote(companyId, dto, values);
    const item = await this.prisma.quotationProduct.create({
      data: {
        quotationId,
        origin: 'OUTSOURCED',
        description: name,
        quantity,
        // O valor fica na linha avulsa, por fora do desconto (linesTotal)
        totalValue: 0,
        finalValue: 0,
        lines: {
          create: { kind: 'LOOSE', tags: ['terceirizado'], ...line },
        },
      },
      select: { id: true },
    });
    const summary = await this.refreshItem(item.id);
    await this.afterItemChange(item.id);
    return omit({ item: summary, suggestedPrice, markup }, values);
  }

  async remove(
    quotationId: string,
    itemId: string,
    lineId: string,
    values: boolean,
  ) {
    const item = await this.itemOf(quotationId, itemId);
    const line = await this.prisma.quotationItemLine.findFirst({
      where: { id: lineId, quotationProductId: item.id },
      select: { id: true },
    });
    if (!line) throw new NotFoundException(LINE_NOT_FOUND);
    await this.prisma.quotationItemLine.delete({ where: { id: line.id } });
    const summary = await this.refreshItem(item.id);
    await this.afterItemChange(item.id);
    return omit({ item: summary }, values);
  }

  /* ------------------------------------------------------- uso do item */

  /**
   * O valor do item com as linhas (por fora do desconto) e o total do
   * orçamento refeitos.
   */
  async refreshItem(itemId: string) {
    const [item, sum] = await Promise.all([
      this.prisma.quotationProduct.findUniqueOrThrow({
        where: { id: itemId },
        select: {
          id: true,
          quotationId: true,
          totalValue: true,
          discount: true,
          discountType: true,
          addition: true,
        },
      }),
      this.prisma.quotationItemLine.aggregate({
        where: { quotationProductId: itemId },
        _sum: { price: true },
      }),
    ]);
    const linesTotal = sum._sum.price ?? 0;
    const finalValue = itemValue(
      item.totalValue ?? 0,
      item.discount,
      item.discountType,
      item.addition,
      linesTotal,
    );
    await this.prisma.quotationProduct.update({
      where: { id: item.id },
      data: { linesTotal, finalValue },
    });
    await recalculateQuotationTotal(this.prisma, item.quotationId);
    return { id: item.id, linesTotal, total: finalValue };
  }

  /**
   * Medida nova do item: as linhas que acompanham a base são refeitas, e as
   * de medida própria ficam como estão (05/10/2026, diferente do legado).
   * Processo pelo cálculo na medida nova; parte pela proporção da medida.
   * Devolve quantas foram refeitas; o valor do item fica para o chamador.
   */
  async recalculate(itemId: string) {
    const row = await this.prisma.quotationProduct.findUnique({
      where: { id: itemId },
      select: {
        quantity: true,
        items: {
          select: { width: true, height: true, quantity: true },
          orderBy: { createdAt: 'asc' },
        },
        variation: ITEM_PAPER,
        quotation: { select: { companyId: true, subCompanyId: true } },
        lines: {
          where: { followsBase: true },
          select: {
            id: true,
            kind: true,
            processId: true,
            productId: true,
            variationId: true,
            measure: true,
            fields: true,
            price: true,
            cost: true,
            resolved: true,
          },
        },
      },
    });
    if (!row?.lines.length) return 0;
    const measure = this.itemMeasure(row);

    let changed = 0;
    for (const line of row.lines) {
      if (line.kind === 'PROCESS' && line.processId) {
        try {
          const quote = await this.processes.lineQuote(
            row.quotation.companyId,
            line.processId,
            measure,
            (line.fields as FieldValue[] | null) ?? [],
            true,
            { choices: storedChoices(line.resolved) },
          );
          await this.prisma.quotationItemLine.update({
            where: { id: line.id },
            data: {
              measure: asJson(measure),
              tags: [...measureTags(measure), ...choiceTags(quote.choices)],
              price: quote.price,
              cost: quote.cost,
              resolved: asJson(quote.resolved),
              resolvedAt: new Date(),
            },
          });
          changed += 1;
        } catch (error) {
          // Processo inativado ou incompleto depois: a linha fica como está
          this.logger.warn(
            `Linha ${line.id} não refeita com a medida nova: ${error.message}`,
          );
        }
        continue;
      }
      if (line.kind === 'PART' && line.measure) {
        // O preço volta à tabela do produto na medida nova (variação, faixa
        // de quantidade e mínimo); o custo segue a proporção. Produto que
        // saiu do catálogo ou ficou sem preço: a linha segue a proporção
        const product = line.productId
          ? await this.partProduct(
              [row.quotation.companyId, row.quotation.subCompanyId].filter(
                (id): id is string => !!id,
              ),
              line.productId,
            )
          : null;
        // O valor fechado por faixa não acompanha a medida do item
        if (product?.closedPrice) continue;
        const next = product
          ? partMeasureOf(product.unitKind, measure, product.lengthBy)
          : measure;
        const before = partMeasure(line.measure as Measure);
        if (!(before > 0)) continue;
        const after = partMeasure(next);
        let price = Math.round((line.price / before) * after);
        let cost = Math.round((line.cost / before) * after);
        let resolved: unknown;
        let chosen: string[] = [];
        let byProcess = false;
        if (product?.processId) {
          // O custo e os recursos são refeitos pela composição do processo;
          // o preço, só quando ele cobra pela composição (30/12/2026)
          const byComposition = !!product.approvedProcessId;
          try {
            const quote = await this.processes.lineQuote(
              row.quotation.companyId,
              product.processId,
              measure,
              [],
              true,
              {
                tolerant: !byComposition,
                choices: storedChoices(line.resolved),
              },
            );
            cost = quote.cost;
            resolved = quote.resolved;
            chosen = choiceTags(quote.choices);
            if (byComposition) {
              price = quote.price;
              byProcess = true;
            }
          } catch (error) {
            this.logger.warn(
              `Linha ${line.id} refeita pelo cadastro: ${error.message}`,
            );
          }
        }
        if (product && !byProcess) {
          try {
            price = pricePart(
              product,
              line.variationId,
              next,
              sheetFormatKey(row.variation?.paper),
            ).price;
          } catch (error) {
            this.logger.warn(
              `Linha ${line.id} refeita pela proporção: ${error.message}`,
            );
          }
        }
        await this.prisma.quotationItemLine.update({
          where: { id: line.id },
          data: {
            measure: asJson(next),
            tags: [
              ...(product
                ? partTags(
                    product.unitKind,
                    next,
                    byPerimeter(product.unitKind, product.lengthBy),
                  )
                : measureTags(next)),
              ...chosen,
            ],
            price,
            cost,
            ...(resolved !== undefined && { resolved: asJson(resolved) }),
            resolvedAt: new Date(),
          },
        });
        changed += 1;
      }
    }
    return changed;
  }

  /* ---------------------------------------------------------------- apoio */

  /** O item de um orçamento em digitação, com a medida que a linha acompanha. */
  private async itemOf(quotationId: string, itemId: string) {
    const row = await this.prisma.quotationProduct.findFirst({
      where: { id: itemId, quotationId },
      select: {
        id: true,
        quantity: true,
        items: {
          select: { width: true, height: true, quantity: true },
          orderBy: { createdAt: 'asc' },
        },
        variation: ITEM_PAPER,
        quotation: {
          select: { status: true, companyId: true, subCompanyId: true },
        },
      },
    });
    if (!row) throw new NotFoundException(ITEM_NOT_FOUND);
    if (row.quotation.status === 'APPROVED') {
      if (!(await this.approvedEditable(row.quotation.companyId))) {
        bad(APPROVED_WITH_STOCK);
      }
    } else if (row.quotation.status !== 'OPEN') {
      bad(NOT_OPEN);
    }
    return {
      id: row.id,
      companies: [row.quotation.companyId, row.quotation.subCompanyId].filter(
        (id): id is string => !!id,
      ),
      measure: this.itemMeasure(row),
      format: sheetFormatKey(row.variation?.paper),
    } satisfies ItemContext;
  }

  // A medida do item em mm; o vendido por unidade conta como 1 × 1 m. A
  // quantidade é a vendida, como na composição do item (compositionMeasure):
  // no produto de uma linha ela fica na linha (500 cartões), e não no item,
  // que vale 1. Antes a linha que acompanha o item saía sempre para 1
  // (corrigido em 15/12/2026, com o acabamento do LITE)
  private itemMeasure(row: {
    quantity: number;
    items: {
      width: number | null;
      height: number | null;
      quantity?: number | null;
    }[];
  }): Measure {
    const first = row.items[0];
    const pieces = first?.quantity || 0;
    const itemQuantity = row.quantity || 1;
    return {
      quantity: !pieces
        ? itemQuantity
        : row.items.length > 1
          ? pieces * itemQuantity
          : pieces,
      width: first?.width || 1000,
      height: first?.height || 1000,
    };
  }

  // A medida própria da linha precisa de largura e altura
  private ownMeasure(sent: Measure | undefined, needsHeight: boolean) {
    if (!sent || !(sent.width > 0) || (needsHeight && !(sent.height > 0))) {
      bad(MEASURE_REQUIRED);
    }
    return {
      quantity: sent!.quantity,
      width: sent!.width,
      height: needsHeight ? sent!.height : sent!.height || 0,
    };
  }

  private async quote(item: ItemContext, sent: ItemLineDto, values: boolean) {
    const { dto, choices } = await this.keepReplaced(item, sent);
    switch (dto.kind) {
      case 'PROCESS':
        return this.processQuote(item, dto, choices);
      case 'PART':
        return this.partQuote(item, dto, choices);
      default:
        return this.looseQuote(item, dto, values);
    }
  }

  /**
   * A linha editada mantém o que a tela não mandou: a variação do produto e
   * as escolhas nas listas do processo, lidas do retrato dela. Sem isso,
   * editar a quantidade voltava à opção padrão e perdia a variação.
   */
  private async keepReplaced(
    item: ItemContext,
    dto: ItemLineDto,
  ): Promise<{ dto: ItemLineDto; choices?: LineChoice[] }> {
    if (!dto.replaces) return { dto, choices: dto.choices };
    const replaced = await this.prisma.quotationItemLine.findFirst({
      where: { id: dto.replaces, quotationProductId: item.id },
      select: { resolved: true, productId: true, variationId: true },
    });
    // O que foi trocado agora vale; as outras listas seguem como estavam
    const choices: LineChoice[] = [
      ...storedChoices(replaced?.resolved).filter(
        (kept) => !dto.choices?.some((choice) => choice.lineId === kept.lineId),
      ),
      ...(dto.choices ?? []),
    ];
    return {
      dto:
        !dto.variationId &&
        replaced?.variationId &&
        replaced.productId === dto.productId
          ? { ...dto, variationId: replaced.variationId }
          : dto,
      choices: choices.length ? choices : undefined,
    };
  }

  private async processQuote(
    item: ItemContext,
    dto: ItemLineDto,
    choices?: LineChoice[],
  ): Promise<LineQuote> {
    if (!dto.processId) bad('Escolha o processo');
    const companyId = item.companies[0];
    const process = await this.prisma.process.findFirst({
      where: { id: dto.processId, companyId },
      select: { afterBase: true },
    });
    if (!process) throw new NotFoundException('Processo não encontrado');
    // Sem escolha, vale a preferência do processo (03/10/2026)
    const followsBase = dto.followsBase ?? process.afterBase === 'INHERIT';
    const measure = followsBase
      ? item.measure
      : this.ownMeasure(dto.measure, true);
    const fields = dto.fields ?? [];
    const quote = await this.processes.lineQuote(
      companyId,
      dto.processId!,
      measure,
      fields,
      followsBase,
      { choices },
    );
    return {
      kind: 'PROCESS',
      name: quote.name,
      sector: quote.sector,
      tags: [...measureTags(measure), ...choiceTags(quote.choices)],
      choices: quote.choices,
      processId: dto.processId!,
      productId: null,
      supplierId: null,
      supplierName: null,
      followsBase,
      followsBaseDefault: quote.followsBaseDefault,
      measure,
      fields,
      price: quote.price,
      cost: quote.cost,
      resolved: quote.resolved,
      instructions: quote.instructions,
      suggestedPrice: null,
      markup: null,
    };
  }

  /** O produto do catálogo com a tabela de preço dele, para a linha. */
  private async partProduct(companies: string[], productId: string) {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, companyId: { in: companies } },
      select: {
        id: true,
        name: true,
        companyId: true,
        isActive: true,
        minQuantity: true,
        structure: true,
        complementLengthBy: true,
        sector: { select: { name: true } },
        items: {
          select: { unitKind: true, unitCost: true },
          orderBy: { position: 'asc' },
        },
        variations: {
          select: {
            id: true,
            name: true,
            unitPrice: true,
            priceTiers: { select: { from: true, unitPrice: true } },
          },
        },
        priceTiers: {
          where: { variationId: null },
          select: { from: true, unitPrice: true },
        },
        formatPrices: { select: { format: true, unitPrice: true } },
        complementProcess: {
          select: {
            id: true,
            isActive: true,
            complementApprovedAt: true,
            closedPrice: true,
          },
        },
        assemblies: {
          where: { variationKey: '' },
          select: { status: true, _count: { select: { blocks: true } } },
        },
      },
    });
    if (!product) return null;
    const assembly = product.assemblies[0];
    return {
      id: product.id,
      companyId: product.companyId,
      isActive: product.isActive,
      print: isPrintStructure(product.structure),
      sector: product.sector.name,
      // O produto é sempre vendável (IP-14 revisto em 29/10/2026): a
      // composição em montagem não entra no custo; só a aprovada
      composed: !!assembly?._count.blocks && assembly.status === 'RELEASED',
      name: product.name,
      unitKind: (product.items[0]?.unitKind ?? 'UNITY') as UnitKind,
      // O metro linear pelo contorno do item, quando acompanha o item
      lengthBy: product.complementLengthBy,
      rawUnitCost: product.items[0]?.unitCost ?? null,
      single: product.items.length === 1,
      minQuantity: product.minQuantity,
      variations: product.variations.map((variation) => ({
        id: variation.id,
        name: variation.name,
        unitPrice: variation.unitPrice,
        tiers: variation.priceTiers,
      })),
      tiers: product.priceTiers,
      formatPrices: product.formatPrices,
      // O processo do complemento (30/12/2026): a composição dele dá o
      // custo, os recursos e as instruções sempre, com o que estiver
      // cadastrado; o preço é escolha à parte (abaixo)
      processId: product.complementProcess?.isActive
        ? product.complementProcess.id
        : null,
      processInactive:
        !!product.complementProcess && !product.complementProcess.isActive,
      // O preço pela composição (23/12/2026; em 30/12 o "aprovado" passou a
      // querer dizer só isto): marcado, o processo vende pela conta dele;
      // sem marcar, pelo preço tabelado do cadastro
      approvedProcessId:
        product.complementProcess?.isActive &&
        product.complementProcess.complementApprovedAt
          ? product.complementProcess.id
          : null,
      // O valor fechado por faixa do complemento (a encadernação por folhas)
      closedPrice: product.complementProcess?.isActive
        ? closedPriceOf(product.complementProcess.closedPrice)
        : null,
    } satisfies PartProduct & Record<string, unknown>;
  }

  private async partQuote(
    item: ItemContext,
    dto: ItemLineDto,
    picked?: LineChoice[],
  ): Promise<LineQuote> {
    if (!dto.productId) bad('Escolha o produto');
    const product = await this.partProduct(item.companies, dto.productId!);
    if (!product) throw new NotFoundException('Produto não encontrado');
    if (!product.isActive) bad('Produto inativo não entra no orçamento');
    // O processo inativo não é mais oferecido (PAD-7, 30/12/2026). As linhas
    // que já estão nos orçamentos ficam: só a nova é recusada
    if (product.processInactive) {
      bad('Este processo está inativo e não entra no orçamento');
    }
    const { unitKind } = product;

    // A variação de gráfica sem preço não fica à venda, como na inclusão do
    // item (15/12/2026): dentro do item vale a mesma regra (21/12/2026)
    const chosen = dto.variationId
      ? product.variations.find((row) => row.id === dto.variationId)
      : null;
    if (
      chosen &&
      !variationForSale({
        print: product.print,
        productUnitPrice: product.rawUnitCost,
        unitPrice: chosen.unitPrice,
        tiers: chosen.tiers.length,
      })
    ) {
      bad(VARIATION_WITHOUT_PRICE);
    }

    // Por área ou por metro, a parte tem medida; por unidade, só quantidade.
    // Acompanhando o item, a medida (ou a quantidade) é a dele: o acabamento
    // de 500 cartões é de 500 (Maicol, 15/12/2026). O vendido por unidade só
    // acompanha quando a tela pede, para a linha antiga seguir como estava
    const measured = isMeasured(unitKind);
    const followsBase = measured
      ? (dto.followsBase ?? true)
      : dto.followsBase === true
        ? true
        : null;
    // O metro linear pelo perímetro só existe na medida do item: informado
    // à mão, o vendedor digita os metros
    const perimeter = !!followsBase && byPerimeter(unitKind, product.lengthBy);
    const measure: Measure = followsBase
      ? partMeasureOf(unitKind, item.measure, product.lengthBy)
      : measured
        ? this.ownMeasure(dto.measure, unitKind === 'AREA')
        : { quantity: dto.measure?.quantity ?? 1, width: 0, height: 0 };

    // A tabela de preço completa do produto: variação, faixa e mínimo
    const priced = pricePart(product, dto.variationId, measure, item.format);

    // O custo pela composição do produto, quando ele tem (corrige o custo
    // zero do exemplo); sem composição, o custo fica zero
    let cost = 0;
    let resolved: unknown = null;
    let instructions: Instruction[] = [];
    // Por unidade comercial, no produto que acompanha a composição (DC-14)
    let followed: number | null = null;
    if (product.composed) {
      try {
        const { snapshot, price: own } = await this.productSale.itemComposition(
          product.companyId ?? item.companies[0],
          product.id,
          null,
          {
            quantity: measure.quantity,
            width: measure.width || undefined,
            height: measure.height || undefined,
          },
          {},
        );
        cost = snapshot.cost;
        resolved = snapshot.stages;
        followed = own ? own.unitCost * COMMERCIAL_FACTOR[unitKind] : null;
        const form = await this.productSale.saleForm(
          product.companyId ?? item.companies[0],
          product.id,
        );
        instructions = (form?.instructions ?? []).map(({ stage, text }) => ({
          stage,
          text,
        }));
      } catch (error) {
        this.logger.warn(
          `Custo da parte ${product.id} não calculado: ${error.message}`,
        );
      }
    }

    // O processo do complemento (PRO). São duas coisas separadas (Maicol,
    // 30/12/2026): a composição do processo dá o custo, os recursos e as
    // instruções sempre, com o que estiver cadastrado; o preço vem dela só
    // quando o processo cobra pela composição, e do cadastro (tabelado)
    // quando não. Antes as duas andavam juntas, e o processo que vendia pelo
    // preço tabelado entrava com custo zero e sem recursos. Na medida do
    // item quando o complemento acompanha o item.
    let price = priced.price;
    let unitPrice = priced.unitPrice;
    let tierFrom = priced.tierFrom;
    let choices: ProcessChoice[] = [];
    // O preço do produto que acompanha a composição, na medida desta linha.
    // A tabela por tamanho da folha vale no lugar do preço do produto
    if (followed !== null && !priced.format) {
      const sold = partAmount(unitKind, measure) * measure.quantity;
      unitPrice = Math.round(followed);
      price = Math.round(followed * Math.max(sold, product.minQuantity ?? 0));
    }
    if (product.processId) {
      const byComposition = !!product.approvedProcessId;
      try {
        const quote = await this.processes.lineQuote(
          product.companyId ?? item.companies[0],
          product.processId,
          followsBase ? item.measure : measure,
          [],
          !!followsBase,
          // Pelo preço tabelado a conta não pode falhar por causa da
          // composição; pela composição, linha sem recurso continua erro.
          // A escolha do vendedor nas linhas "Escolha de um" vai junto
          { tolerant: !byComposition, choices: picked },
        );
        cost = quote.cost;
        resolved = quote.resolved;
        instructions = quote.instructions;
        choices = quote.choices;
        if (byComposition) {
          price = quote.price;
          const amount = partMeasure(measure);
          unitPrice = amount > 0 ? quote.price / amount : quote.price;
          tierFrom = null;
        }
      } catch (error) {
        // Processo que deixou de fechar a conta: preço do cadastro, sem custo
        this.logger.warn(
          `Complemento ${product.id} vendido pelo cadastro: ${error.message}`,
        );
      }
    }

    // Valor fechado por faixa (PRO, 23/12/2026): o valor da faixa do campo
    // informado (folhas por apostila) vezes a quantidade (apostilas). Passa
    // na frente do preço do cadastro e da conta do processo; o custo
    // continua o da composição do processo
    let fields: FieldValue[] | null = null;
    const tags = partTags(unitKind, measure, perimeter);
    if (product.closedPrice) {
      const closed = closedPriceFor(
        product.closedPrice,
        dto.extra,
        measure.quantity,
      );
      price = closed.price;
      unitPrice = closed.unitPrice;
      tierFrom = null;
      fields = [{ fieldId: CLOSED_FIELD_ID, value: dto.extra! }];
      tags.push(`${product.closedPrice.fieldName}: ${dto.extra}`);
    }
    // O que foi escolhido aparece na linha do orçamento
    tags.push(...choiceTags(choices));

    return {
      kind: 'PART',
      name: priced.name,
      sector: product.sector,
      tags,
      processId: null,
      productId: product.id,
      variationId: priced.variationId,
      supplierId: null,
      supplierName: null,
      followsBase,
      followsBaseDefault: true,
      measure,
      fields,
      price,
      cost,
      resolved,
      choices,
      instructions,
      suggestedPrice: null,
      markup: null,
      detail: {
        unitKind,
        unitPrice,
        tierFrom,
        minimum: priced.minimum,
      },
    };
  }

  private async looseQuote(
    item: ItemContext,
    dto: ItemLineDto,
    values: boolean,
  ): Promise<LineQuote> {
    const description = dto.description?.trim();
    if (!description) bad('Informe o que acrescentar');
    if (!(dto.cost! > 0)) bad('Informe o custo do terceirizado');

    let supplierName = dto.supplier?.trim() || null;
    if (dto.supplierId) {
      const supplier = await this.prisma.supplier.findFirst({
        where: { id: dto.supplierId, companyId: { in: item.companies } },
        select: { name: true },
      });
      if (!supplier) throw new NotFoundException('Fornecedor não encontrado');
      supplierName = supplier.name;
    }

    const markup = await this.settings.outsourcedMarkupOf(item.companies[0]);
    const suggestedPrice = outsourcedPrice(dto.cost!, markup);
    // O preço digitado só vale de quem vê valores; os outros gravam o sugerido
    const price =
      values && dto.price !== undefined ? dto.price : suggestedPrice;

    return {
      kind: 'LOOSE',
      name: description!,
      sector: supplierName ? `Terceirizado · ${supplierName}` : 'Terceirizado',
      tags: ['terceirizado'],
      processId: null,
      productId: null,
      supplierId: dto.supplierId ?? null,
      supplierName,
      followsBase: null,
      followsBaseDefault: null,
      measure: null,
      fields: null,
      price,
      // Vira despesa no financeiro quando a venda acontece (T-3)
      cost: dto.cost!,
      resolved: null,
      instructions: [],
      suggestedPrice,
      markup,
    };
  }
}

/**
 * Copia as linhas de um item para outro (duplicar item ou orçamento): preço,
 * custo e retrato como estavam.
 */
export async function copyItemLines(
  prisma: PrismaService,
  fromItemId: string,
  toItemId: string,
) {
  const lines = await prisma.quotationItemLine.findMany({
    where: { quotationProductId: fromItemId },
    orderBy: { createdAt: 'asc' },
  });
  if (!lines.length) return;
  await prisma.quotationItemLine.createMany({
    data: lines.map(
      ({
        id: _id,
        quotationProductId: _from,
        createdAt: _createdAt,
        updatedAt: _updatedAt,
        measure,
        fields,
        resolved,
        ...line
      }) => ({
        ...line,
        quotationProductId: toItemId,
        measure: measure ?? Prisma.DbNull,
        fields: fields ?? Prisma.DbNull,
        resolved: resolved ?? Prisma.DbNull,
      }),
    ),
  });
}
