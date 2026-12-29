import { PRODUCT_NOT_SAVED, ProductService } from './product.service';

/**
 * PATCH parcial do produto. O "Salvar no produto" da nota mandava só os itens
 * e zerava as etapas de produção; um corpo sem `items` contava como "nenhum
 * item enviado" e apagava todos, junto com as composições das O.S.
 */
describe('ProductService.update', () => {
  const prisma = {
    product: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    process: { updateMany: jest.fn() },
    productItem: { deleteMany: jest.fn() },
    quotationProductItem: { deleteMany: jest.fn() },
  };
  const service = new ProductService(prisma as any, {} as any);
  const dadosGravados = () => prisma.product.update.mock.calls[0][0].data;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    prisma.product.findUnique.mockResolvedValue({
      id: 'produto-1',
      code: 'PS2',
      companyId: 'empresa-1',
      items: [{ id: 'item-1' }, { id: 'item-2' }],
    });
    prisma.product.update.mockResolvedValue({ id: 'produto-1' });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('o nome é um só: mudar o do cadastro muda o do processo dele (29/12/2026)', async () => {
    await service.update('produto-1', { name: 'Bainha' } as any);

    expect(prisma.process.updateMany).toHaveBeenCalledWith({
      where: { complementProductId: 'produto-1' },
      data: { name: 'Bainha' },
    });
  });

  it('corpo sem itens não apaga itens nem composições das O.S.', async () => {
    await service.update('produto-1', { name: 'Placa PS2mm' });

    expect(prisma.quotationProductItem.deleteMany).not.toHaveBeenCalled();
    expect(prisma.productItem.deleteMany).not.toHaveBeenCalled();
    expect(dadosGravados()).not.toHaveProperty('items');
  });

  it('corpo sem etapas mantém as etapas de produção', async () => {
    await service.update('produto-1', { name: 'Placa PS2mm' });

    expect(dadosGravados()).not.toHaveProperty('productionStages');
  });

  it('etapas enviadas, mesmo vazias, substituem as gravadas', async () => {
    await service.update('produto-1', { productionStages: [] });

    expect(dadosGravados().productionStages).toEqual([]);
  });

  it('descritivo técnico apagado na tela grava null', async () => {
    for (const vazio of ['', '   ', null]) {
      prisma.product.update.mockClear();

      await service.update('produto-1', { technicalDescription: vazio });

      expect(dadosGravados().technicalDescription).toBeNull();
    }
  });

  it('descritivo técnico preenchido grava como foi digitado', async () => {
    await service.update('produto-1', {
      technicalDescription: 'Couché 300g\nVerniz total',
    });

    expect(dadosGravados().technicalDescription).toBe(
      'Couché 300g\nVerniz total',
    );
  });

  it('corpo sem descritivo não mexe nele', async () => {
    await service.update('produto-1', { name: 'Placa PS2mm' });

    expect(dadosGravados()).not.toHaveProperty('technicalDescription');
  });

  it('com itens no corpo, remove só os que ficaram de fora', async () => {
    await service.update('produto-1', {
      items: [{ id: 'item-1', name: 'Placa', unitKind: 'AREA' }],
    } as any);

    expect(prisma.productItem.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['item-2'] } },
    });
    expect(dadosGravados().items.update).toHaveLength(1);
    expect(dadosGravados().items.upsert).toHaveLength(0);
  });

  it('valor de venda sem o nome do item só atualiza (29/12/2026)', async () => {
    // O corpo que a composição manda: o upsert exigia o nome e recusava
    await service.update('produto-1', {
      items: [{ id: 'item-1', unitCost: 0.007767 }, { id: 'item-2' }],
    } as any);

    const { update, upsert, create } = dadosGravados().items;
    expect(upsert).toEqual([]);
    expect(create).toEqual([]);
    expect(update[0]).toMatchObject({
      where: { id: 'item-1' },
      data: { unitCost: 0.007767 },
    });
    expect(update[1].where).toEqual({ id: 'item-2' });
  });

  it('preço informado deixa de acompanhar a composição (DC-14)', async () => {
    const gravou = async (body: Record<string, unknown>) => {
      prisma.product.update.mockClear();
      await service.update('produto-1', body as any);
      return dadosGravados().priceFromComposition;
    };
    const stored = {
      ...(await prisma.product.findUnique({})),
      priceFromComposition: true,
      items: [{ id: 'item-1', name: 'Placa', unitCost: 0.0045 }],
    };
    prisma.product.findUnique.mockResolvedValue(stored);

    // Salvar o cadastro sem mexer no preço não muda nada
    expect(await gravou({ name: 'Lona' })).toBeUndefined();
    expect(
      await gravou({ items: [{ id: 'item-1', unitCost: 4500 / 1_000_000 }] }),
    ).toBeUndefined();
    // Preço novo, mais uma cobrança ou o aviso da tela da composição
    expect(await gravou({ items: [{ id: 'item-1', unitCost: 0.005 }] })).toBe(
      false,
    );
    expect(
      await gravou({
        items: [{ id: 'item-1', unitCost: 0.0045 }, { name: 'Instalação' }],
      }),
    ).toBe(false);
    expect(await gravou({ priceFromComposition: false })).toBe(false);
  });

  it('erro do banco vira um aviso legível, e não "Erro desconhecido"', async () => {
    prisma.product.update.mockRejectedValue(new Error('Argument missing'));

    await expect(
      service.update('produto-1', { name: 'Lona' } as any),
    ).rejects.toThrow(PRODUCT_NOT_SAVED);
  });
});
