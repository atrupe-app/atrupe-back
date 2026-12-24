import { convertCompanyFlows } from './flow-conversion';

describe('convertCompanyFlows (troca do LITE para o PRO)', () => {
  let prisma: any;
  let tx: any;
  let products: any[];
  let complements: any[];

  beforeEach(() => {
    tx = {
      productAssembly: {
        upsert: jest.fn(async ({ where }) => ({
          id: `a-${where.productId_variationKey.productId}`,
          _count: { blocks: 0 },
        })),
      },
      assemblyBlock: { createMany: jest.fn() },
      $executeRaw: jest.fn(),
    };
    complements = [];
    products = [
      {
        id: 'p-1',
        productionStages: [{ id: 's-1', isActive: true }],
        items: [{ id: 'u-1', name: 'Lona', sectorId: 's-2' }],
      },
      // Sem fluxo: fica sem composição
      { id: 'p-2', productionStages: null, items: [] },
    ];
    prisma = {
      company: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      companySector: {
        findMany: jest.fn().mockResolvedValue([
          { id: 's-1', name: 'Criação' },
          { id: 's-2', name: 'Impressão' },
        ]),
      },
      product: {
        // A segunda leitura é a dos complementos sem processo
        findMany: jest.fn(async ({ where }) =>
          where.isComplement === true ? complements : products,
        ),
      },
      process: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
      $transaction: jest.fn(async (fn) => fn(tx)),
    };
  });

  it('todos os produtos com fluxo ganham a composição em montagem', async () => {
    expect(await convertCompanyFlows(prisma, 'c-1')).toEqual({ converted: 1 });
    expect(tx.assemblyBlock.createMany).toHaveBeenCalledTimes(1);
    const rows = tx.assemblyBlock.createMany.mock.calls[0][0].data;
    expect(rows.map((row) => [row.name, row.chargeItemId])).toEqual([
      ['Criação', null],
      ['Impressão', 'u-1'],
    ]);
    expect(rows[1].dependsOn).toEqual([rows[0].id]);
    // Só busca o produto que ainda não tem etapas na composição
    expect(prisma.product.findMany.mock.calls[0][0].where.NOT).toEqual({
      assemblies: { some: { variationKey: '', blocks: { some: {} } } },
    });
  });

  it('a marca é gravada no fim, só se ainda não havia', async () => {
    await convertCompanyFlows(prisma, 'c-2');
    expect(prisma.company.updateMany).toHaveBeenCalledWith({
      where: { id: 'c-2', flowsConvertedAt: null },
      data: { flowsConvertedAt: expect.any(Date) },
    });
    // Cada produto é convertido com a trava dele
    expect(tx.$executeRaw).toHaveBeenCalled();
  });

  it('duas chamadas juntas na mesma API: a segunda não roda', async () => {
    const [first, second] = await Promise.all([
      convertCompanyFlows(prisma, 'c-3'),
      convertCompanyFlows(prisma, 'c-3'),
    ]);
    expect([first, second]).toContainEqual(null);
    // Uma conversão só: os produtos e os complementos, uma leitura cada
    expect(prisma.product.findMany).toHaveBeenCalledTimes(2);
  });

  it('se falhar, fica sem a marca e espera uma hora para tentar de novo', async () => {
    prisma.product.findMany.mockRejectedValue(new Error('banco'));
    const at = 1_000_000;
    await expect(convertCompanyFlows(prisma, 'c-4', at)).rejects.toThrow(
      'banco',
    );
    expect(prisma.company.updateMany).not.toHaveBeenCalled();
    expect(await convertCompanyFlows(prisma, 'c-4', at + 60_000)).toBeNull();
    expect(prisma.product.findMany).toHaveBeenCalledTimes(1);
    prisma.product.findMany.mockResolvedValue([]);
    expect(await convertCompanyFlows(prisma, 'c-4', at + 61 * 60_000)).toEqual({
      converted: 0,
    });
  });

  it('o complemento não ganha composição: vira processo marcado, no setor da etapa dele', async () => {
    complements = [
      {
        id: 'k-1',
        name: 'Plastificação',
        isActive: true,
        complementFollowsItem: true,
        sector: { id: 's-9', name: 'Comercial' },
        items: [{ sector: { id: 's-2', name: 'Impressão' } }],
      },
      // Sem etapa de produção (um pedágio): fica no setor do cadastro
      {
        id: 'k-2',
        name: 'Pedágio',
        isActive: true,
        complementFollowsItem: false,
        sector: { id: 's-9', name: 'Comercial' },
        items: [{ sector: null }],
      },
    ];
    await convertCompanyFlows(prisma, 'c-5');
    expect(prisma.product.findMany.mock.calls[0][0].where.isComplement).toBe(
      false,
    );
    const { data, skipDuplicates } = prisma.process.createMany.mock.calls[0][0];
    expect(skipDuplicates).toBe(true);
    expect(
      data.map((row) => [
        row.name,
        row.sectorId,
        row.afterBase,
        row.complementProductId,
      ]),
    ).toEqual([
      ['Plastificação', 's-2', 'INHERIT', 'k-1'],
      ['Pedágio', 's-9', 'OWN', 'k-2'],
    ]);
  });
});
