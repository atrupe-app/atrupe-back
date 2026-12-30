import { NotFoundException } from '@nestjs/common';
import { SUGGESTED_IS_COST } from '../pricing/pricing-math';
import { ProductAssemblyService } from './product-assembly.service';
import { BASE_RULES, FINISHING_RULES } from './sale-rules';

/**
 * As decisões de escrita da composição com o Prisma simulado. As consultas
 * de verdade (vínculo, cópia, partes) passam pela fumaça contra o Postgres.
 */
const product = (extra = {}) => ({
  id: 'pr-1',
  name: 'Banner',
  code: 'BAN',
  isActive: true,
  companyId: 'c-1',
  items: [
    { id: 'i-1', unitKind: 'AREA', unitCost: 0.0045, width: 900, height: 1200 },
  ],
  priceTiers: [],
  variations: [
    {
      id: 'v-1',
      name: 'Econômico',
      unitPrice: null,
      priceTiers: [],
      assemblies: [],
    },
  ],
  ...extra,
});

const processLine = {
  id: 'l-1',
  processId: 'p-1',
  blockId: null,
  sourceLineId: null,
  overridden: false,
  addedHere: false,
  name: 'Material',
  kind: 'MATERIAL',
  mode: 'CHOOSE',
  formula: 'PER_AREA',
  perUnit: 1,
  lossPercent: 0,
  minimum: null,
  optional: false,
  optionalDefault: true,
  fieldName: null,
  formulaId: null,
  people: null,
  sheetMargin: null,
  sheetGap: null,
  chargeWholeSheets: null,
  timePrecision: null,
  selectedOptionId: 'o-1',
  position: 0,
  createdAt: new Date(),
  options: [
    {
      id: 'o-1',
      lineId: 'l-1',
      resourceId: 'material:a',
      configName: null,
      perUnit: null,
      lossPercent: null,
      minimum: null,
      position: 0,
    },
    {
      id: 'o-2',
      lineId: 'l-1',
      resourceId: 'material:b',
      configName: null,
      perUnit: null,
      lossPercent: null,
      minimum: null,
      position: 1,
    },
  ],
};

const assembly = (blocks: unknown[] = []) => ({
  id: 'a-1',
  companyId: 'c-1',
  productId: 'pr-1',
  variationId: null,
  variationKey: '',
  status: 'DRAFT',
  dimension: 'SALE',
  allowRenameStages: false,
  blocks,
  fields: [],
  formulas: [],
});

const processBlock = (extra = {}) => ({
  id: 'b-1',
  assemblyId: 'a-1',
  type: 'PROCESS',
  processId: 'p-1',
  partProductId: null,
  name: '',
  sectorId: null,
  setupMinutes: 0,
  taskType: '',
  rules: null,
  dependsOn: [],
  baseBlockId: null,
  localName: null,
  localTaskType: null,
  localRules: null,
  removedSourceLineIds: [],
  position: 0,
  createdAt: new Date(),
  sector: null,
  process: {
    id: 'p-1',
    name: 'Impressão solvente',
    afterBase: 'INHERIT',
    setupMinutes: 0,
    taskType: 'Impressão',
    isActive: true,
    rules: { ...BASE_RULES },
    sector: {
      id: 's-1',
      name: 'Impressão',
      saleUnit: 'HOUR',
      hourCost: 0,
      hourSale: 0,
    },
    lines: [processLine],
    fields: [],
    formulas: [],
  },
  lines: [],
  ...extra,
});

describe('ProductAssemblyService', () => {
  let prisma: any;
  let tx: any;
  let service: ProductAssemblyService;

  beforeEach(() => {
    tx = {
      // A trava da composição do produto (o "Criar pelo fluxo" e a conversão)
      $executeRaw: jest.fn(),
      assemblyBlock: {
        create: jest.fn(),
        createMany: jest.fn(),
        update: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
      },
      assemblyLine: { create: jest.fn(), update: jest.fn(), delete: jest.fn() },
    };
    prisma = {
      product: { findFirst: jest.fn().mockResolvedValue(product()) },
      productAssembly: {
        findUnique: jest.fn().mockResolvedValue(assembly()),
        update: jest.fn(async ({ data }) => ({
          status: 'DRAFT',
          dimension: 'SALE',
          allowRenameStages: false,
          ...data,
        })),
        upsert: jest.fn(),
      },
      process: { findFirst: jest.fn() },
      companySector: { findFirst: jest.fn() },
      assemblyBlock: { update: jest.fn() },
      assemblyLine: { create: jest.fn(), update: jest.fn() },
      productItem: { count: jest.fn().mockResolvedValue(1) },
      $transaction: jest.fn(async (fn) => fn(tx)),
    };
    service = new ProductAssemblyService(
      prisma,
      { resolve: jest.fn().mockResolvedValue(new Map()) } as any,
      { referenceMarkupOf: jest.fn().mockResolvedValue(1) } as any,
    );
  });

  const ctx = { companyId: 'c-1', productId: 'pr-1' };

  // Sem impostos nem margem, o sugerido sai igual ao custo (29/12/2026)
  it('o sugerido que não passa do custo não vira valor de venda', async () => {
    prisma.productAssembly.findMany = jest.fn().mockResolvedValue([]);
    prisma.productItem.update = jest.fn();
    prisma.product.update = jest.fn();
    (service as any).loadGraph = jest.fn().mockResolvedValue({});
    const compute = jest.spyOn(service as any, 'compute');

    compute.mockReturnValue({
      cost: 2942,
      suggestedPrice: 2942,
      suggestedUnitPrice: 2942,
    });
    await expect(service.adoptSuggestedPrice(ctx)).rejects.toThrow(
      SUGGESTED_IS_COST,
    );
    expect(prisma.productItem.update).not.toHaveBeenCalled();

    compute.mockReturnValue({
      cost: 2942,
      suggestedPrice: 7767,
      suggestedUnitPrice: 7767,
    });
    expect((await service.adoptSuggestedPrice(ctx)).unitPrice).toBe(7767);
    expect(prisma.productItem.update).toHaveBeenCalled();
    // Com variação, o preço continua tabelado (DC-14)
    expect(prisma.product.update).not.toHaveBeenCalled();

    // Sem variação, daqui em diante ele acompanha a composição
    prisma.product.findFirst.mockResolvedValue({
      ...product(),
      structure: 'STANDARD',
      items: product().items.slice(0, 1),
      variations: [],
    });
    await service.adoptSuggestedPrice(ctx);
    expect(prisma.product.update).toHaveBeenCalledWith({
      where: { id: 'pr-1' },
      data: { priceFromComposition: true },
    });
  });

  it('a variação sem composição própria não recebe escrita', async () => {
    await expect(
      service.addBlock(
        { ...ctx, variationId: 'v-1' },
        { type: 'OWN', name: 'X' },
      ),
    ).rejects.toThrow('crie a composição própria dela primeiro');
    await expect(
      service.addBlock(
        { ...ctx, variationId: 'v-9' },
        { type: 'OWN', name: 'X' },
      ),
    ).rejects.toThrow(new NotFoundException('Variação não encontrada'));
  });

  it('liberar pede etapas e opção padrão nas escolhas (IP-14)', async () => {
    await expect(
      service.updateHeader(ctx, { status: 'RELEASED' }),
    ).rejects.toThrow(
      'Monte a composição antes de liberar o produto para venda',
    );
    prisma.productAssembly.findUnique.mockResolvedValue(
      assembly([
        processBlock({
          process: {
            ...processBlock().process,
            lines: [{ ...processLine, selectedOptionId: null }],
          },
        }),
      ]),
    );
    await expect(
      service.updateHeader(ctx, { status: 'RELEASED' }),
    ).rejects.toThrow(
      'Há linhas de escolha sem opção padrão. Escolha antes de liberar',
    );
  });

  it('o fluxo do produto cria as etapas vazias, na ordem dos ícones (PRO)', async () => {
    prisma.product.findFirst
      .mockResolvedValueOnce(product())
      .mockResolvedValueOnce({
        productionStages: [
          { id: 's-2', isActive: true },
          { id: 's-1', isActive: true },
          { id: 's-x', isActive: false },
        ],
      });
    prisma.companySector.findMany = jest.fn().mockResolvedValue([
      { id: 's-1', name: 'Impressão' },
      { id: 's-2', name: 'Criação' },
    ]);

    expect(await service.fromFlow(ctx)).toEqual({ created: 2 });
    const created = tx.assemblyBlock.createMany.mock.calls[0][0].data.map(
      (row) => [row.name, row.position, row.type],
    );
    expect(created).toEqual([
      ['Criação', 0, 'OWN'],
      ['Impressão', 1, 'OWN'],
    ]);
  });

  it('o fluxo encadeia cada etapa à anterior, na ordem dos ícones', async () => {
    prisma.product.findFirst
      .mockResolvedValueOnce(product())
      .mockResolvedValueOnce({
        productionStages: JSON.stringify([
          { id: 's-1', isActive: true },
          { id: 's-2', isActive: true },
          { id: 's-3', isActive: true },
        ]),
      });
    prisma.companySector.findMany = jest.fn().mockResolvedValue([
      { id: 's-3', name: 'Acabamento' },
      { id: 's-1', name: 'Criação' },
      { id: 's-2', name: 'Impressão' },
    ]);

    expect(await service.fromFlow(ctx)).toEqual({ created: 3 });
    const [first, second, third] =
      tx.assemblyBlock.createMany.mock.calls[0][0].data;
    expect([first.name, second.name, third.name]).toEqual([
      'Criação',
      'Impressão',
      'Acabamento',
    ]);
    // A primeira começa o caminho; cada seguinte espera a anterior (no
    // ELITE, não nascem todas liberadas)
    expect(first.dependsOn).toEqual([]);
    expect(first.baseBlockId).toBeNull();
    expect(first.rules).toEqual(BASE_RULES);
    expect(second.dependsOn).toEqual([first.id]);
    expect(second.baseBlockId).toBe(first.id);
    expect(second.rules).toEqual(FINISHING_RULES);
    expect(third.dependsOn).toEqual([second.id]);
    expect(third.baseBlockId).toBe(second.id);
  });

  // Cada etapa do LITE vira uma etapa, uma a uma (27/11/2026)
  it('duas cobranças no mesmo setor viram duas etapas, cada uma com a sua cobrança', async () => {
    prisma.product.findFirst
      .mockResolvedValueOnce(product())
      .mockResolvedValueOnce({
        productionStages: [{ id: 's-1', isActive: true }],
        items: [
          { id: 'u-imp', name: 'Impressão por m²', sectorId: 's-2' },
          { id: 'u-lam', name: 'Laminação por m²', sectorId: 's-2' },
          { id: 'u-inst', name: 'Instalação', sectorId: 's-3' },
          { id: 'u-frete', name: 'Frete', sectorId: null },
        ],
      });
    prisma.companySector.findMany = jest.fn().mockResolvedValue([
      { id: 's-1', name: 'Criação' },
      { id: 's-2', name: 'Impressão' },
      { id: 's-3', name: 'Instalação' },
    ]);

    expect(await service.fromFlow(ctx)).toEqual({ created: 4 });
    const created = tx.assemblyBlock.createMany.mock.calls[0][0].data.map(
      (row) => [row.name, row.sectorId, row.chargeItemId],
    );
    expect(created).toEqual([
      // O ícone livre: sem cobrança
      ['Criação', 's-1', null],
      // O setor com duas cobranças: uma etapa para cada, com o nome dela
      ['Impressão por m²', 's-2', 'u-imp'],
      ['Laminação por m²', 's-2', 'u-lam'],
      // Uma cobrança só no setor: o nome do setor, ligada à cobrança
      ['Instalação', 's-3', 'u-inst'],
    ]);
  });

  it('o fluxo não mexe na composição que já tem etapas', async () => {
    prisma.productAssembly.findUnique.mockResolvedValue(
      assembly([processBlock()]),
    );
    await expect(service.fromFlow(ctx)).rejects.toThrow(
      'A composição já tem etapas',
    );
  });

  it('etapa própria nasce com as regras pela posição e o tipo de tarefa do setor', async () => {
    prisma.productAssembly.findUnique.mockResolvedValue(
      assembly([processBlock()]),
    );
    prisma.companySector.findFirst.mockResolvedValue({
      id: 's-1',
      name: 'Acabamento',
    });

    await service.addBlock(ctx, {
      type: 'OWN',
      name: ' Corte ',
      sectorId: 's-1',
      dependsOn: ['b-1'],
    });

    expect(tx.assemblyBlock.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: 'OWN',
        name: 'Corte',
        sectorId: 's-1',
        taskType: 'Acabamento',
        dependsOn: ['b-1'],
        baseBlockId: 'b-1',
        rules: FINISHING_RULES,
      }),
    });
    await expect(
      service.addBlock(ctx, { type: 'OWN', name: ' ' }),
    ).rejects.toThrow('Informe o nome da etapa');
  });

  it('processo inativo ou de outra empresa não entra', async () => {
    prisma.process.findFirst.mockResolvedValue(null);
    await expect(
      service.addBlock(ctx, { type: 'PROCESS', processId: 'p-9' }),
    ).rejects.toThrow(new NotFoundException('Processo não encontrado'));
    expect(prisma.process.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'p-9', companyId: 'c-1', isActive: true },
      }),
    );
  });

  it('inserir no meio religa a etapa seguinte à nova (FL-5)', async () => {
    prisma.productAssembly.findUnique.mockResolvedValue(
      assembly([
        processBlock(),
        processBlock({ id: 'b-2', dependsOn: ['b-1'], baseBlockId: 'b-1' }),
      ]),
    );
    prisma.process.findFirst.mockResolvedValue({ id: 'p-1', lines: [] });

    const { id } = await service.addBlock(ctx, {
      type: 'PROCESS',
      processId: 'p-1',
      dependsOn: ['b-1'],
      insertBefore: 'b-2',
    });

    expect(tx.assemblyBlock.update).toHaveBeenCalledWith({
      where: { id: 'b-2' },
      data: { dependsOn: [id], baseBlockId: id },
    });
  });

  it('trocar só a opção da linha do processo não a ajusta (CP-21)', async () => {
    prisma.productAssembly.findUnique.mockResolvedValue(
      assembly([processBlock()]),
    );

    const result = await service.updateLine(ctx, 'b-1', 'l-1', {
      selectedId: 'o-2',
      variationId: null,
    });

    expect(result).toEqual({ id: 'l-1', overridden: false });
    expect(prisma.assemblyLine.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        blockId: 'b-1',
        sourceLineId: 'l-1',
        overridden: false,
        selectedOptionId: 'o-2',
      }),
    });
  });

  it('linha que não é da etapa não é encontrada', async () => {
    prisma.productAssembly.findUnique.mockResolvedValue(
      assembly([processBlock()]),
    );
    await expect(
      service.updateLine(ctx, 'b-1', 'l-9', { perUnit: 2 }),
    ).rejects.toThrow(new NotFoundException('Linha não encontrada'));
    await expect(
      service.updateLine(ctx, 'b-9', 'l-1', { perUnit: 2 }),
    ).rejects.toThrow(new NotFoundException('Etapa não encontrada'));
  });

  it('a linha tirada do processo entra nas removidas deste produto', async () => {
    prisma.productAssembly.findUnique.mockResolvedValue(
      assembly([processBlock()]),
    );
    await service.removeLine(ctx, 'b-1', 'l-1');
    expect(tx.assemblyBlock.update).toHaveBeenCalledWith({
      where: { id: 'b-1' },
      data: { removedSourceLineIds: ['l-1'] },
    });
  });

  it('a variação com composição: nome, repetida e kit', async () => {
    await expect(service.createVariation(ctx, { name: ' ' })).rejects.toThrow(
      'Dê um nome à variação (P, M, G…)',
    );
    await expect(
      service.createVariation(ctx, { name: 'ECONOMICO' }),
    ).rejects.toThrow('Já existe uma variação com esse nome');
    prisma.productItem.count.mockResolvedValue(2);
    await expect(service.createVariation(ctx, { name: 'G' })).rejects.toThrow(
      'kit não tem variação',
    );
  });
});
