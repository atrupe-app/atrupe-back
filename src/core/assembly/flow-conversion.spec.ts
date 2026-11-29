import { convertCompanyFlows } from './flow-conversion';

describe('convertCompanyFlows (troca do LITE para o PRO)', () => {
  let prisma: any;
  let tx: any;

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
    prisma = {
      company: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      companySector: {
        findMany: jest.fn().mockResolvedValue([
          { id: 's-1', name: 'Criação' },
          { id: 's-2', name: 'Impressão' },
        ]),
      },
      product: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'p-1',
            productionStages: [{ id: 's-1', isActive: true }],
            items: [{ id: 'u-1', name: 'Lona', sectorId: 's-2' }],
          },
          // Sem fluxo: fica sem composição
          { id: 'p-2', productionStages: null, items: [] },
        ]),
      },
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
    expect(prisma.product.findMany).toHaveBeenCalledTimes(1);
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
});
