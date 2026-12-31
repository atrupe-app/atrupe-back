import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'nestjs-prisma';
import { CompositionSheet } from '../material/print-count';
import { PIECE_DOES_NOT_FIT } from '../material/sheet-count';
import { printCounts } from '../material/print-count';
import { PricingParametersService } from '../pricing/pricing-parameters.service';
import {
  AssemblyGraph,
  AssemblyRow,
  EngineBuilder,
  ProductRow,
  assemblyFormulas,
  blockSector,
  engineVariation,
  productPricing,
} from './assembly-graph';
import { followCharges } from './charge-breakdown';
import { compositionPriceOf } from './composition-price';
import { measureMm } from './assembly-view';
import {
  FIELD_NOT_FOUND,
  LINE_NOT_FOUND,
  OPTION_NOT_FOUND,
} from './composition-lines';
import { SaleChoicesDto, SaleCompositionDto } from './dto/sale.dto';
import { MAX_PART_DEPTH, computeAssembly, orderBlocks } from './engine/compute';
import { formulaUsesName, normalizeName } from './engine/formula';
import {
  ComputedBlock,
  EngineAssembly,
  EngineBlock,
  EngineDeps,
  EngineLine,
  Measure,
  QuoteField,
  SaleRules,
} from './engine/types';
import {
  BLOCK_NOT_FOUND,
  ProductAssemblyService,
} from './product-assembly.service';

const NOT_FOR_SALE = 'Este produto não está liberado para venda';
// IP-14 revisto (29/10/2026): o produto vende sempre; a composição em
// montagem (ou só parte) não entra no item, que usa o preço do cadastro
const NOT_APPROVED =
  'A composição deste produto ainda não foi aprovada: o item usa o preço do cadastro, sem custo';
const TIME_FORMULAS = ['PER_TIME', 'EQUAL_TIME', 'TIME_TIMES_EXTRA'];

const bad = (message: string): never => {
  throw new BadRequestException(message);
};

const minutesText = (minutes: number) =>
  `${Math.floor(minutes / 60)}h${String(Math.round(minutes % 60)).padStart(2, '0')}`;

const numberText = (value: number) =>
  value.toLocaleString('pt-BR', { maximumFractionDigits: 3 });

const stageOf = (block: EngineBlock) => block.localName || block.name;

/**
 * O aproveitamento da folha nas linhas de papel da composição calculada
 * (18/11/2026): no PRO, a contagem de folhas do item vem daqui, com a
 * margem e o espaço da linha, e não da sangria do produto. Sem custo.
 */
const compositionSheetsOf = (
  computed: ReturnType<typeof computeAssembly>,
): CompositionSheet[] =>
  computed.blocks
    .flatMap((block) => [...block.partLines, ...block.lines])
    .filter((line) => !!line.selected?.sheet && !!line.sheetYield)
    .map((line) => ({
      label: line.name,
      sheetName: line.sheetYield!.sheetName,
      perSheet: line.sheetYield!.perSheet,
      sheets: line.sheetYield!.sheets,
      leftover: line.sheetYield!.leftover,
    }));

const rulesOf = (block: EngineBlock) => block.localRules ?? block.originalRules;
const hasTimeLine = (block: EngineBlock) =>
  block.lines.some((line) => TIME_FORMULAS.includes(line.formula));

/**
 * Os campos da venda que a etapa lê, com o valor vendido ("Nº de letras:
 * 6"): o tempo informado, o campo extra legado da etapa e os campos do
 * produto lidos pelas linhas dela.
 */
const stageFieldTexts = (
  block: { rules: SaleRules; lines: { fieldName?: string }[] },
  fields: QuoteField[],
) => {
  const rules = block.rules;
  const fieldNames = [
    ...new Set(
      block.lines
        .filter((line) => line.fieldName)
        .map((line) => line.fieldName!),
    ),
  ];
  return [
    rules.timeField
      ? `tempo ${minutesText(rules.timeFieldDefault || 0)}`
      : null,
    rules.extraField === 'NONE' || fieldNames.length
      ? null
      : `${rules.extraFieldName}: ${numberText(rules.extraFieldDefault)}`,
    ...fieldNames.map((name) => {
      const field = fields.find(
        (item) => normalizeName(item.name) === normalizeName(name),
      );
      return `${name}: ${numberText(field?.defaultValue ?? 0)}`;
    }),
  ].filter((text): text is string => !!text);
};

/** O tipo de tarefa da etapa (IP-23): o do processo, ou o próprio. */
const taskTypeOf = (row?: {
  type: string;
  taskType: string;
  localTaskType: string | null;
  process?: { taskType: string } | null;
}) =>
  row?.type === 'PROCESS' && row.process
    ? (row.localTaskType ?? row.process.taskType)
    : (row?.taskType ?? '');

/** A caixa de dentro da parte no retrato (FL-10): sem custo nem preço. */
type PartStage = {
  blockId: string;
  name: string;
  sector: string;
  sectorId: string | null;
  taskType: string;
  dependsOn: string[];
  baseBlockId: string | null;
  setupMinutes: number;
  lines: {
    lineId: string;
    name: string;
    kind: string;
    resourceId: string | null;
    resource: string | null;
    quantity: number | null;
    unit: string;
  }[];
  parts: PartStage[] | null;
};

/**
 * As caixas de dentro da parte (FL-10), cada uma com o seu setor e o seu
 * tipo de tarefa, na medida da etapa: o projeto de produção faz uma tarefa
 * de cada. As linhas continuam somadas na etapa da parte (custo, consumo e
 * resultado leem só a etapa).
 */
const partStagesOf = (
  graph: AssemblyGraph,
  builder: EngineBuilder,
  deps: EngineDeps,
  block: ComputedBlock,
  depth = 1,
): PartStage[] | null => {
  if (!block.partProductId || depth >= MAX_PART_DEPTH) return null;
  const source = builder.partOf(block.partProductId);
  const rows = graph.parts.get(block.partProductId)?.assembly?.blocks ?? [];
  if (!source || !rows.length) return null;
  const part = computeAssembly(
    { ...source, measure: block.measure },
    deps,
    null,
    depth,
  );
  const rowOf = new Map(rows.map((row) => [row.id, row]));
  return part.blocks.map((inner) => {
    const row = rowOf.get(inner.id);
    return {
      blockId: inner.id,
      name: stageOf(inner),
      sector: inner.sector,
      sectorId: row ? (blockSector(row)?.id ?? null) : null,
      taskType: taskTypeOf(row),
      dependsOn: inner.dependsOn,
      baseBlockId: inner.baseBlockId,
      setupMinutes: inner.setupMinutes + inner.partSetupMinutes,
      lines: [...inner.partLines, ...inner.lines].map((line) => ({
        lineId: line.id,
        name: line.name,
        kind: line.kind,
        resourceId: line.selected?.resourceId ?? null,
        resource: line.selected?.name ?? null,
        // A marca e a cor escolhidas na venda, para a O.S. e a proposta
        ...(line.variationsOf ? { chosen: true } : {}),
        quantity: line.quantity,
        unit: line.selected?.unit ?? line.options[0]?.unit ?? '',
      })),
      parts: partStagesOf(graph, builder, deps, inner, depth + 1),
    };
  });
};

/**
 * O produto na venda (IP-36): o formulário do vendedor e o relatório da
 * composição daquela venda. Nenhuma das duas devolve custo, nem preço por
 * linha ou por recurso (ORC-7, SEG-6); a única exceção é a venda sugerida da
 * etapa no relatório, que a proposta usa para repartir o valor do item.
 */
@Injectable()
export class ProductSaleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly assemblies: ProductAssemblyService,
    private readonly pricing: PricingParametersService,
  ) {}

  /** As escolhas do produto no item do orçamento; nulo sem composição. */
  async saleForm(companyId: string, productId: string, variationId?: string) {
    const { product, variation, assembly, builder } = await this.load(
      companyId,
      productId,
      variationId,
    );
    if (!assembly?.blocks.length) return null;
    // Inativo não é vendável (PAD-7); em montagem ou só parte, o item não
    // leva composição: vende pelo cadastro (IP-14 revisto em 29/10/2026)
    if (!product.isActive) bad(NOT_FOR_SALE);
    if (assembly.status !== 'RELEASED') return null;

    const engine = builder.build(
      product,
      assembly,
      productPricing(product).measure,
    );
    const rows = new Map(assembly.blocks.map((block) => [block.id, block]));
    const blocks = orderBlocks(engine.blocks);
    const formulas = assemblyFormulas(assembly);
    const reads = (name: string) =>
      engine.blocks.some((block) =>
        block.lines.some((line) => {
          if (
            line.fieldName &&
            normalizeName(line.fieldName) === normalizeName(name)
          ) {
            return true;
          }
          if (line.formula !== 'CUSTOM' || !line.formulaId) return false;
          const formula = formulas.find((item) => item.id === line.formulaId);
          return !!formula && formulaUsesName(formula.expression, name);
        }),
      );

    const form = {
      stages: blocks.map((block) => ({
        blockId: block.id,
        name: stageOf(block),
        sector: block.sector,
      })),
      // Todos os campos do produto, uma vez só (IP-6); `used` diz se alguma
      // linha lê o campo: o que nenhuma etapa usa vai à tela desabilitado
      // (20/11/2026). Inteiro por padrão, com fração quando o campo aceita
      // (IP-19)
      extras: (engine.fields ?? []).map((field) => ({
        fieldId: field.id,
        name: field.name,
        kind: field.allowsFraction ? 'DECIMAL' : 'INTEGER',
        defaultValue: field.defaultValue,
        used: reads(field.name),
      })) as {
        fieldId: string;
        name: string;
        kind: string;
        defaultValue: number;
        used: boolean;
      }[],
      times: [] as { blockId: string; name: string; defaultMinutes: number }[],
      choices: [] as unknown[],
      optionals: [] as unknown[],
      lists: [] as unknown[],
      instructions: [] as { blockId: string; stage: string; text: string }[],
      requiresMeasure: this.requiresMeasure(product),
      // A medida é a do cadastro (18/12/2026): nenhuma etapa deixa a largura
      // e a altura livres, então a venda não pede a medida. É o caso do
      // impresso de tamanho fixo, como o cartão de visita
      // A etapa vazia, sem recurso nenhum, não conta
      fixedSize: blocks
        .filter((block) => block.lines.length > 0)
        .every((block) => {
          const { dimension } = rulesOf(block);
          return dimension !== 'FREE_SIZE' && dimension !== 'FREE_AREA';
        }),
      // A variação com papel: peças por folha na medida padrão, uma peça
      // (o relatório conta as folhas da quantidade vendida)
      sheetCount: this.sheetCount(product, variation, null, 1),
    };

    for (const block of blocks) {
      const stage = stageOf(block);
      const rules = rulesOf(block);
      // As instruções ao vendedor do processo da etapa (CP-13)
      const text = rows.get(block.id)?.process?.sellerInstructions?.trim();
      if (text) form.instructions.push({ blockId: block.id, stage, text });

      if (rules.timeField || hasTimeLine(block)) {
        const timeLine = block.lines.find((line) =>
          TIME_FORMULAS.includes(line.formula),
        );
        form.times.push({
          blockId: block.id,
          name: `Tempo · ${stage}`,
          defaultMinutes: rules.timeFieldDefault || timeLine?.perUnit || 0,
        });
      }
      // Legado: a etapa com campo extra próprio e nenhuma linha lendo um
      // campo do produto
      if (
        rules.extraField !== 'NONE' &&
        !block.lines.some((line) => line.fieldName)
      ) {
        form.extras.push({
          fieldId: `block:${block.id}`,
          name: rules.extraFieldName || stage,
          kind: rules.extraField,
          defaultValue: rules.extraFieldDefault,
          used: true,
        });
      }

      for (const line of block.lines) {
        // Linha sem recurso é erro de cadastro: não chega à venda (IP-37)
        if (!line.options.length) continue;
        const ref = {
          blockId: block.id,
          lineId: line.id,
          name: line.name,
          stage,
        };
        if (line.optional) {
          form.optionals.push({
            ...ref,
            defaultIncluded: !!line.optionalDefault,
          });
        }
        // O papel da variação já escolhe a folha (18/12/2026): a linha da
        // folha não pergunta de novo no orçamento
        const paperFromVariation =
          line.kind === 'MATERIAL' &&
          line.formula === 'SHEET_YIELD' &&
          product.variations.some((item) => item.paper);
        if (line.mode === 'CHOOSE' && !paperFromVariation) {
          form.choices.push({
            ...ref,
            defaultId: line.selectedId || line.options[0].id,
            // A marca e a cor do material: o vendedor escolhe sempre
            required: !!line.variationsOf,
            options: line.options.map(({ id, name, brand, color }) => ({
              id,
              name,
              ...(line.variationsOf ? { brand, color } : {}),
            })),
          });
        }
        if (line.mode === 'LIST') {
          form.lists.push({
            ...ref,
            options: line.options.map(({ id, name, unit }) => ({
              id,
              name,
              unit,
            })),
          });
        }
      }
    }
    return form;
  }

  /**
   * O relatório da composição daquela venda: aplica as escolhas numa cópia,
   * roda o motor e devolve o que vai ser feito, sem custo. Não grava nada.
   */
  async saleComposition(
    companyId: string,
    productId: string,
    dto: SaleCompositionDto,
  ) {
    const { product, variation, assembly, builder, graph } = await this.load(
      companyId,
      productId,
      dto.variationId ?? undefined,
    );
    if (!assembly?.blocks.length) bad('Este produto não tem composição');
    if (
      this.requiresMeasure(product) &&
      !(dto.measure?.width && dto.measure?.height)
    ) {
      bad('Informe a medida do item');
    }
    // Vendido por unidade, vale a quantidade informada na medida padrão
    const standard = productPricing(product).measure;
    const measure: Measure = dto.measure
      ? {
          quantity: dto.measure.quantity,
          width: dto.measure.width || standard.width,
          height: dto.measure.height || standard.height,
        }
      : standard;
    const engine = builder.build(product, assembly, measure);
    this.applyChoices(engine, dto);

    const markup = await this.pricing.referenceMarkupOf(companyId);
    const computed = computeAssembly(
      engine,
      {
        referenceMarkup: markup,
        partOf: builder.partOf,
        resourceName: (id) => graph.resources.get(id)?.name,
      },
      engineVariation(variation),
    );
    const rows = new Map(assembly!.blocks.map((block) => [block.id, block]));
    const fields = engine.fields ?? [];
    const detail = await this.prisma.product.findUnique({
      where: { id: product.id },
      select: { technicalDescription: true },
    });
    // Com linha de papel, a contagem é a da composição (18/11/2026)
    const [sheet] = compositionSheetsOf(computed);

    // O preço do item quando o produto acompanha a composição (DC-14); nulo,
    // vale o preço do cadastro
    const price =
      assembly!.status === 'RELEASED'
        ? compositionPriceOf(
            product,
            computed,
            this.listTotals(engine, dto, markup),
          )
        : null;

    return {
      name: product.name,
      price,
      technicalDescription: detail?.technicalDescription ?? '',
      measure,
      variation: variation?.name ?? null,
      // A variação com papel: peças por folha e folhas desta venda, sem custo
      sheetCount: sheet
        ? {
            paperName: sheet.sheetName,
            piecesPerSheet: sheet.perSheet,
            sheets: sheet.sheets,
            warning: sheet.perSheet > 0 ? null : PIECE_DOES_NOT_FIT,
          }
        : this.sheetCount(
            product,
            variation,
            dto.measure ?? null,
            measure.quantity,
          ),
      blocks: computed.blocks.map((block) => {
        const row = rows.get(block.id);
        const extra = stageFieldTexts(block, fields).join(' · ');
        const base = computed.blocks.find(
          (item) => item.id === block.baseBlockId,
        );
        return {
          id: block.id,
          name: stageOf(block),
          sector: block.sector,
          taskType: taskTypeOf(row),
          role: block.dependsOn.length ? 'FINISHING' : 'BASE',
          baseName: base ? stageOf(base) : null,
          measure: measureMm(block.measure),
          extra: extra || null,
          note:
            dto.notes?.find((item) => item.blockId === block.id)?.text.trim() ||
            null,
          // O preparo da parte entra junto (GP-16)
          setupMinutes: block.setupMinutes + block.partSetupMinutes,
          sale: block.sale,
          lines: [...block.partLines, ...block.lines].map((line) => ({
            id: line.id,
            name: line.name,
            kind: line.kind,
            resource:
              line.mode === 'LIST' ? null : (line.selected?.name ?? null),
            quantity: line.quantity,
            unit: line.selected?.unit || line.options[0]?.unit || '',
            entries:
              line.mode === 'LIST'
                ? line.options
                    .map((option) => ({
                      name: option.name,
                      unit: option.unit,
                      quantity:
                        dto.lists?.find(
                          (item) =>
                            item.blockId === block.id &&
                            item.lineId === line.id &&
                            item.optionId === option.id,
                        )?.quantity || 0,
                    }))
                    .filter((entry) => entry.quantity > 0)
                : null,
            // Só na linha da própria folha ou chapa (AP-5)
            sheetYield: line.selected?.sheet ? line.sheetYield : null,
          })),
        };
      }),
    };
  }

  /**
   * A composição escolhida no item do orçamento (IP-36) e o retrato da
   * venda (ORC-10): aplica as escolhas na medida do item e guarda o custo
   * e a venda de cada etapa e de cada linha. O retrato tem custo: fica no
   * item e nunca sai para a tela do orçamento (ORC-7).
   */
  async itemComposition(
    companyId: string,
    productId: string,
    variationId: string | null | undefined,
    // A medida do item em mm; a que faltar vem do padrão do produto
    itemMeasure: { quantity: number; width?: number; height?: number },
    choices: SaleChoicesDto,
    // Quanto o item vendeu de cada cobrança (10 m², 4 h): a etapa paga por
    // uma cobrança por hora ou por unidade segue o vendido
    chargeAmounts: Record<string, number> = {},
  ) {
    const { product, variation, assembly, builder, graph } = await this.load(
      companyId,
      productId,
      variationId ?? undefined,
    );
    if (!assembly?.blocks.length || !product.isActive) bad(NOT_FOR_SALE);
    if (assembly.status !== 'RELEASED') bad(NOT_APPROVED);
    // Na lista, o vendedor informa quanto vai de cada item (IP-8)
    if ((choices.lists ?? []).some((entry) => !(entry.quantity > 0))) {
      bad('Informe a quantidade de cada item da lista');
    }

    const standard = productPricing(product).measure;
    const measure: Measure = {
      quantity: itemMeasure.quantity || 1,
      width: itemMeasure.width || standard.width,
      height: itemMeasure.height || standard.height,
    };
    const engine = followCharges(
      builder.build(product, assembly, measure),
      product.items,
      new Map(assembly!.blocks.map((row) => [row.id, row.chargeItemId])),
      chargeAmounts,
    );
    // Os nomes antes de a cópia perder a opcional desmarcada
    const lines = new Map(
      engine.blocks.flatMap((block) =>
        block.lines.map((line) => [`${block.id}:${line.id}`, line] as const),
      ),
    );
    this.applyChoices(engine, choices);
    const rows = new Map(assembly!.blocks.map((block) => [block.id, block]));
    const deps: EngineDeps = {
      referenceMarkup: await this.pricing.referenceMarkupOf(companyId),
      partOf: builder.partOf,
      resourceName: (id) => graph.resources.get(id)?.name,
    };
    const computed = computeAssembly(engine, deps, engineVariation(variation));

    const optionName = (blockId: string, lineId: string, optionId: string) =>
      lines
        .get(`${blockId}:${lineId}`)
        ?.options.find((option) => option.id === optionId)?.name;
    const blockOf = (blockId: string) =>
      engine.blocks.find((block) => block.id === blockId);
    // O campo do produto, ou o campo extra legado da etapa ("block:<id>")
    const extraName = (fieldId: string) => {
      if (fieldId.startsWith('block:')) {
        const block = blockOf(fieldId.slice('block:'.length));
        return block ? rulesOf(block).extraFieldName || stageOf(block) : null;
      }
      return engine.fields?.find((field) => field.id === fieldId)?.name;
    };
    // O resumo do que foi escolhido, para a lista de itens (IP-36)
    const summary = [
      ...(choices.times ?? []).map((item) => {
        const block = blockOf(item.blockId);
        return block
          ? `Tempo · ${stageOf(block)}: ${minutesText(item.minutes)}`
          : null;
      }),
      ...(choices.extras ?? []).map((item) => {
        const name = extraName(item.fieldId);
        return name ? `${name}: ${numberText(item.value)}` : null;
      }),
      ...(choices.choices ?? []).map((item) =>
        optionName(item.blockId, item.lineId, item.optionId),
      ),
      ...(choices.lists ?? []).map((item) => {
        const name = optionName(item.blockId, item.lineId, item.optionId);
        return name ? `${name}: ${numberText(item.quantity)}` : null;
      }),
      ...(choices.optionals ?? [])
        .filter((item) => item.included)
        .map((item) => lines.get(`${item.blockId}:${item.lineId}`)?.name),
    ].filter((item): item is string => !!item);

    // As entradas da lista entram no retrato pelo custo do recurso
    const listEntries = (blockId: string, lineId: string) =>
      (choices.lists ?? [])
        .filter((item) => item.blockId === blockId && item.lineId === lineId)
        .map((item) => {
          const option = lines
            .get(`${blockId}:${lineId}`)
            ?.options.find((entry) => entry.id === item.optionId);
          const unitCost = option?.unitCost ?? 0;
          return {
            optionId: item.optionId,
            resourceId: option?.resourceId ?? null,
            name: option?.name ?? '',
            unit: option?.unit ?? '',
            quantity: item.quantity,
            unitCost,
            cost: Math.round(unitCost * item.quantity),
          };
        });
    const stages = computed.blocks.map((block) => {
      const stageLines = [...block.partLines, ...block.lines].map((line) => {
        const entries =
          line.mode === 'LIST' ? listEntries(block.id, line.id) : null;
        return {
          lineId: line.id,
          name: line.name,
          kind: line.kind,
          // A fórmula e o consumo por unidade: o plano de corte tira as
          // peças daqui (CP-20)
          formula: line.formula,
          perUnit: line.effective.perUnit,
          resourceId: line.selected?.resourceId ?? null,
          resource: line.selected?.name ?? null,
          // A marca e a cor escolhidas na venda, para a O.S. e a proposta
          ...(line.variationsOf ? { chosen: true } : {}),
          quantity: line.quantity,
          unit: line.selected?.unit ?? line.options[0]?.unit ?? '',
          unitCost: line.selected?.unitCost ?? null,
          cost: entries
            ? entries.reduce((sum, entry) => sum + entry.cost, 0)
            : line.cost,
          sale: line.sale,
          entries,
          // O apontamento da produção preenche depois (ORC-9)
          actualQuantity: null,
          actualCost: null,
        };
      });
      const listCost = stageLines
        .filter((line) => line.entries)
        .reduce((sum, line) => sum + (line.cost ?? 0), 0);
      const row = rows.get(block.id);
      return {
        blockId: block.id,
        name: stageOf(block),
        sector: block.sector,
        // A medida da etapa, em milímetros, para o plano de corte (CP-20)
        measure: measureMm(block.measure),
        // O que o projeto de produção lê (Fase 6): setor, tipo de tarefa,
        // o fluxo dentro do item, os campos vendidos e a observação
        sectorId: row ? (blockSector(row)?.id ?? null) : null,
        taskType: taskTypeOf(row),
        dependsOn: block.dependsOn,
        baseBlockId: block.baseBlockId,
        fields: stageFieldTexts(block, computed.fields),
        note:
          choices.notes
            ?.find((item) => item.blockId === block.id)
            ?.text.trim() || null,
        setupMinutes: block.setupMinutes + block.partSetupMinutes,
        cost: block.cost + listCost,
        sale: block.sale,
        lines: stageLines,
        parts: partStagesOf(graph, builder, deps, block),
      };
    });

    const [main] = product.items;
    const price = compositionPriceOf(
      product,
      computed,
      this.listTotals(engine, choices, deps.referenceMarkup),
      main ? chargeAmounts[main.id] : undefined,
    );

    return {
      // O preço do item quando o produto acompanha a composição (DC-14)
      price,
      composition: {
        extras: choices.extras ?? [],
        times: choices.times ?? [],
        choices: choices.choices ?? [],
        optionals: choices.optionals ?? [],
        lists: choices.lists ?? [],
        notes: choices.notes ?? [],
        // As imagens de produção por etapa (28/12/2026)
        images: choices.images ?? [],
        summary,
        // A contagem de folhas do item (orçamento, O.S. e PDF), sem custo
        sheets: compositionSheetsOf(computed),
      },
      snapshot: {
        computedAt: new Date().toISOString(),
        measure,
        variationId: variation?.id ?? null,
        cost: stages.reduce((sum, stage) => sum + stage.cost, 0),
        suggestedPrice: computed.suggestedPrice,
        // O preço base do limite de desconto (ALT-8), no lugar do cadastro
        compositionPrice: price?.total ?? null,
        stages,
      },
    };
  }

  /**
   * O retrato do item montado na hora (ORC-11, Fase 4.5): a composição do
   * rascunho na medida do item, com o custo e a venda de cada etapa. O
   * preço do item é a soma das etapas (o sugerido). Sem etapa, o item fica
   * marcado para atenção (MS-12) e vale zero. Cada etapa leva também o id
   * do setor, para a agenda e o resultado por setor.
   */
  async draftComposition(
    companyId: string,
    draftId: string,
    itemMeasure: { quantity: number; width?: number; height?: number },
  ) {
    const owner = await this.assemblies.product({
      companyId,
      productId: draftId,
      draftId,
    });
    const assembly = await this.assemblies.assemblyOf(owner, '');
    const standard = productPricing(owner).measure;
    const measure: Measure = {
      quantity: itemMeasure.quantity || 1,
      width: itemMeasure.width || standard.width,
      height: itemMeasure.height || standard.height,
    };
    const computedAt = new Date().toISOString();
    if (!assembly?.blocks.length) {
      return {
        price: 0,
        attention: true,
        snapshot: {
          computedAt,
          measure,
          variationId: null,
          cost: 0,
          suggestedPrice: 0,
          stages: [],
        },
      };
    }

    const graph = await this.assemblies.loadGraph(companyId, [assembly]);
    const builder = new EngineBuilder(graph);
    const deps: EngineDeps = {
      referenceMarkup: await this.pricing.referenceMarkupOf(companyId),
      partOf: builder.partOf,
      resourceName: (id) => graph.resources.get(id)?.name,
    };
    const computed = computeAssembly(
      builder.build(owner, assembly, measure),
      deps,
      engineVariation(undefined),
    );
    const rows = new Map(assembly.blocks.map((block) => [block.id, block]));
    const stages = computed.blocks.map((block) => ({
      blockId: block.id,
      name: stageOf(block),
      sector: block.sector,
      sectorId: rows.has(block.id)
        ? (blockSector(rows.get(block.id)!)?.id ?? null)
        : null,
      taskType: taskTypeOf(rows.get(block.id)),
      dependsOn: block.dependsOn,
      baseBlockId: block.baseBlockId,
      fields: stageFieldTexts(block, computed.fields),
      note: null,
      setupMinutes: block.setupMinutes + block.partSetupMinutes,
      cost: block.cost,
      sale: block.sale,
      lines: [...block.partLines, ...block.lines].map((line) => ({
        lineId: line.id,
        name: line.name,
        kind: line.kind,
        resourceId: line.selected?.resourceId ?? null,
        resource: line.selected?.name ?? null,
        // A marca e a cor escolhidas na venda, para a O.S. e a proposta
        ...(line.variationsOf ? { chosen: true } : {}),
        quantity: line.quantity,
        unit: line.selected?.unit ?? line.options[0]?.unit ?? '',
        unitCost: line.selected?.unitCost ?? null,
        cost: line.cost,
        sale: line.sale,
        entries: null,
        // O apontamento da produção preenche depois (ORC-9)
        actualQuantity: null,
        actualCost: null,
      })),
      parts: partStagesOf(graph, builder, deps, block),
    }));
    return {
      price: Math.round(computed.suggestedPrice),
      attention: false,
      snapshot: {
        computedAt,
        measure,
        variationId: null,
        cost: stages.reduce((sum, stage) => sum + stage.cost, 0),
        suggestedPrice: computed.suggestedPrice,
        stages,
      },
    };
  }

  /* ------------------------------------------------------------------ apoio */

  private async load(
    companyId: string,
    productId: string,
    variationId?: string,
  ) {
    const product = await this.assemblies.product({ companyId, productId });
    const variation = this.assemblies.variationOf(product, variationId);
    const key = variation?.assemblies.length ? variation.id : '';
    const assembly: AssemblyRow | null = await this.assemblies.assemblyRow(
      product.id,
      key,
    );
    const graph = await this.assemblies.loadGraph(companyId, [assembly]);
    return {
      product,
      variation,
      assembly,
      graph,
      builder: new EngineBuilder(graph),
    };
  }

  /**
   * A contagem de folhas da variação com papel (Papéis no LITE, 13/10/2026):
   * a peça é a medida informada na venda ou a do cadastro, em mm (sem a
   * medida, o aviso). Nula sem papel. Sem custo.
   */
  private sheetCount(
    product: ProductRow,
    variation: ProductRow['variations'][number] | undefined,
    measure: { width?: number; height?: number } | null,
    quantity: number,
  ) {
    if (!variation?.paper) return null;
    const item = product.items[0];
    // A mesma contagem do orçamento: a peça com a sangria, mais o acerto
    const [count] = printCounts({
      piece: {
        width: measure?.width || item?.width || null,
        height: measure?.height || item?.height || null,
      },
      pieces: quantity,
      paper: variation.paper,
      product,
      spec: null,
    });
    return count ?? null;
  }

  /** Sem medida padrão no cadastro, a venda informa a medida (IP-15, IP-16). */
  private requiresMeasure(product: ProductRow) {
    const item = product.items[0];
    return item?.unitKind === 'AREA' && !(item.width && item.height);
  }

  /** As escolhas do vendedor numa cópia, só para esta venda. */
  /** O custo e a venda do que o vendedor escolheu nas listas (IP-8). */
  private listTotals(
    engine: EngineAssembly,
    choices: SaleChoicesDto,
    markup: number,
  ) {
    const totals = { cost: 0, sale: 0 };
    for (const entry of choices.lists ?? []) {
      const option = engine.blocks
        .find((block) => block.id === entry.blockId)
        ?.lines.find((line) => line.id === entry.lineId)
        ?.options.find((item) => item.id === entry.optionId);
      if (!option) continue;
      totals.cost += Math.round(option.unitCost * entry.quantity);
      totals.sale += Math.round(
        (option.unitSale ?? option.unitCost * markup) * entry.quantity,
      );
    }
    return totals;
  }

  private applyChoices(engine: EngineAssembly, dto: SaleCompositionDto) {
    const blockOf = (blockId: string) => {
      const block = engine.blocks.find((item) => item.id === blockId);
      if (!block) throw new NotFoundException(BLOCK_NOT_FOUND);
      return block;
    };
    const lineOf = (blockId: string, lineId: string): EngineLine => {
      const line = blockOf(blockId).lines.find((item) => item.id === lineId);
      if (!line) throw new NotFoundException(LINE_NOT_FOUND);
      return line;
    };
    const optionOf = (line: EngineLine, optionId: string) => {
      if (!line.options.some((option) => option.id === optionId)) {
        throw new NotFoundException(OPTION_NOT_FOUND);
      }
    };
    const withRules = (block: EngineBlock, patch: object) => {
      block.localRules = { ...rulesOf(block), ...patch };
    };

    for (const item of dto.extras ?? []) {
      if (item.fieldId.startsWith('block:')) {
        const block = blockOf(item.fieldId.slice('block:'.length));
        if (
          rulesOf(block).extraField === 'INTEGER' &&
          !Number.isInteger(item.value)
        ) {
          bad('Só número inteiro');
        }
        withRules(block, { extraFieldDefault: item.value });
        continue;
      }
      const field = (engine.fields ?? []).find((f) => f.id === item.fieldId);
      if (!field) throw new NotFoundException(FIELD_NOT_FOUND);
      // Campo inteiro recusa decimal (IP-19)
      if (!field.allowsFraction && !Number.isInteger(item.value)) {
        bad('Só número inteiro');
      }
      field.defaultValue = item.value;
    }
    for (const item of dto.times ?? []) {
      withRules(blockOf(item.blockId), { timeFieldDefault: item.minutes });
    }
    for (const item of dto.choices ?? []) {
      const line = lineOf(item.blockId, item.lineId);
      optionOf(line, item.optionId);
      line.selectedId = item.optionId;
    }
    for (const item of dto.optionals ?? []) {
      lineOf(item.blockId, item.lineId).optionalDefault = item.included;
    }
    for (const item of dto.lists ?? []) {
      optionOf(lineOf(item.blockId, item.lineId), item.optionId);
    }
    for (const item of dto.notes ?? []) blockOf(item.blockId);
    for (const item of dto.images ?? []) blockOf(item.blockId);

    // O relatório mostra o que foi vendido: sem linha vazia e sem a
    // opcional que ficou de fora
    for (const block of engine.blocks) {
      block.lines = block.lines.filter(
        (line) =>
          line.options.length && (!line.optional || line.optionalDefault),
      );
    }
  }
}
