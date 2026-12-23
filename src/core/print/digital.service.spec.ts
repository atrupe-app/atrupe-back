import { DigitalPrintService } from './digital.service';

describe('DigitalPrintService: a tabela de papel e cores nasce da composição', () => {
  let prisma: any;
  let service: DigitalPrintService;
  let variations: any[];
  let created: any[];
  let deleted: string[];

  const printLine = {
    kind: 'MACHINE',
    options: [{ resourceId: 'machine:cor' }],
  };
  const paperLine = (ids: string[]) => ({
    kind: 'MATERIAL',
    options: ids.map((id) => ({ resourceId: `material:${id}` })),
  });
  const row = (id: string, paperId: string, colors: string, extra = {}) => ({
    id,
    name: `${paperId} · ${colors}`,
    paperId,
    colors,
    unitPrice: null,
    position: 0,
    _count: { priceTiers: 0, assemblies: 0 },
    ...extra,
  });

  const setup = (papers: string[], print = true, both = true) => {
    prisma.assemblyLine.findMany.mockImplementation(async ({ where }: any) =>
      where.formula.in.includes('SHEET_YIELD')
        ? papers.length
          ? [paperLine(papers)]
          : []
        : print
          ? [printLine]
          : [],
    );
    prisma.asset.findMany.mockResolvedValue([
      {
        id: 'a-1',
        name: 'Laser',
        group: null,
        digitalPrint: {
          colorSetupId: 'cor',
          blackSetupId: both ? 'preto' : null,
        },
      },
    ]);
  };

  beforeEach(() => {
    variations = [];
    created = [];
    deleted = [];
    prisma = {
      assemblyLine: { findMany: jest.fn() },
      asset: { findMany: jest.fn() },
      material: {
        findMany: jest.fn(async ({ where }: any) =>
          where.id.in.map((id: string) => ({ id, name: `Papel ${id}` })),
        ),
      },
      product: {
        findFirst: jest.fn().mockResolvedValue({
          structure: 'SHEET',
          items: [{ width: null, height: null }],
          _count: { items: 1 },
        }),
      },
      productVariation: {
        findMany: jest.fn(async () => variations),
        deleteMany: jest.fn(async ({ where }: any) => {
          deleted.push(...where.id.in);
        }),
        createMany: jest.fn(async ({ data }: any) => {
          created.push(...data);
        }),
      },
      $transaction: jest.fn(async (run: any) => run(prisma)),
    };
    service = new DigitalPrintService(prisma);
  });

  it('os papéis do produto vêm da linha de material da composição', async () => {
    setup(['p1', 'p2']);
    const offer = await service.forProduct('c-1', 'prod');
    expect(offer.paperIds).toEqual(['p1', 'p2']);
    expect(offer.colors).toEqual(['4x0', '4x1', '4x4', '1x0', '1x1']);
  });

  it('cada papel novo ganha as cores que a impressora vende, sem o 4x1', async () => {
    setup(['p1', 'p2']);
    await service.syncTable('c-1', 'prod');
    expect(created.map((item) => `${item.paperId}|${item.colors}`)).toEqual([
      'p1|4x0',
      'p1|4x4',
      'p1|1x0',
      'p1|1x1',
      'p2|4x0',
      'p2|4x4',
      'p2|1x0',
      'p2|1x1',
    ]);
    expect(created[0].name).toBe('Papel p1 · 4x0');
  });

  it('a impressora que só vende colorido dá um valor por lado', async () => {
    setup(['p1'], true, false);
    await service.syncTable('c-1', 'prod');
    expect(created.map((item) => item.colors)).toEqual(['4x0', '4x4']);
  });

  it('a combinação desmarcada não volta: o papel já tem as dele', async () => {
    setup(['p1']);
    variations = [row('v-1', 'p1', '4x0')];
    await service.syncTable('c-1', 'prod');
    expect(created).toEqual([]);
    expect(deleted).toEqual([]);
  });

  it('o papel que saiu leva as combinações sem preço; a com preço fica', async () => {
    setup(['p1']);
    variations = [
      row('v-1', 'p1', '4x0'),
      row('v-2', 'p9', '4x0'),
      row('v-3', 'p9', '4x4', { unitPrice: 120 }),
      row('v-4', 'p9', '1x0', { _count: { priceTiers: 2, assemblies: 0 } }),
    ];
    await service.syncTable('c-1', 'prod');
    expect(deleted).toEqual(['v-2']);
    expect(created).toEqual([]);
  });

  it('sem a impressora na composição, nada entra', async () => {
    setup(['p1'], false);
    await service.syncTable('c-1', 'prod');
    expect(created).toEqual([]);
  });

  it('não mexe no produto que não é do tipo Gráfica nem no kit', async () => {
    setup(['p1']);
    prisma.product.findFirst.mockResolvedValue({
      structure: 'STANDARD',
      items: [],
      _count: { items: 1 },
    });
    await service.syncTable('c-1', 'prod');
    prisma.product.findFirst.mockResolvedValue({
      structure: 'SHEET',
      items: [{ width: null, height: null }],
      _count: { items: 2 },
    });
    await service.syncTable('c-1', 'prod');
    expect(created).toEqual([]);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
