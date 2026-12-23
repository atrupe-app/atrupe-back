import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  COMPLEMENT_OF_COMPLEMENT,
  NOT_A_COMPLEMENT,
  ProductComplementService,
} from './product-complement.service';

describe('ProductComplementService (complementos do produto)', () => {
  let prisma: any;
  let service: ProductComplementService;
  const row = (id: string, extra = {}) => ({
    id,
    name: `Complemento ${id}`,
    code: id.toUpperCase(),
    isActive: true,
    sectorId: 's-1',
    complementFollowsItem: true,
    sector: { name: 'Acabamento' },
    items: [
      {
        unitKind: 'UNITY',
        unitCost: 250,
        sectorId: 's-1',
        sector: { name: 'Acabamento' },
      },
    ],
    _count: { priceTiers: 0, complementOf: 2 },
    ...extra,
  });

  beforeEach(() => {
    prisma = {
      product: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ id: 'p-1', isComplement: false }),
        findMany: jest.fn().mockResolvedValue([row('a')]),
        count: jest.fn().mockResolvedValue(2),
      },
      productComplement: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { complement: row('a') },
            { complement: row('b') },
          ]),
        deleteMany: jest.fn().mockResolvedValue({}),
        upsert: jest.fn().mockResolvedValue({}),
      },
      $transaction: jest.fn(async (run: any) => run(prisma)),
    };
    service = new ProductComplementService(prisma);
  });

  it('lista os complementos do produto com o preço por unidade comercial', async () => {
    const { data } = await service.list('c-1', 'p-1');
    expect(data.map((item) => item.id)).toEqual(['a', 'b']);
    expect(data[0]).toMatchObject({
      sector: 'Acabamento',
      stageSectorId: 's-1',
      stage: 'Acabamento',
      unitKind: 'UNITY',
      unitPrice: 250,
      followsItem: true,
      usedIn: 2,
    });
  });

  it('grava a lista na ordem e tira o que não veio', async () => {
    await service.replace('c-1', 'p-1', ['b', 'a']);
    expect(prisma.productComplement.deleteMany).toHaveBeenCalledWith({
      where: { productId: 'p-1', complementId: { notIn: ['b', 'a'] } },
    });
    expect(prisma.productComplement.upsert).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        create: { productId: 'p-1', complementId: 'b', position: 0 },
      }),
    );
    expect(prisma.productComplement.upsert).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        create: { productId: 'p-1', complementId: 'a', position: 1 },
      }),
    );
  });

  it('recusa o que não é complemento da empresa', async () => {
    prisma.product.count.mockResolvedValue(1);
    await expect(service.replace('c-1', 'p-1', ['a', 'x'])).rejects.toThrow(
      new BadRequestException(NOT_A_COMPLEMENT),
    );
    expect(prisma.productComplement.upsert).not.toHaveBeenCalled();
  });

  it('um complemento não recebe complementos', async () => {
    prisma.product.findFirst.mockResolvedValue({
      id: 'p-1',
      isComplement: true,
    });
    await expect(service.replace('c-1', 'p-1', ['a'])).rejects.toThrow(
      new BadRequestException(COMPLEMENT_OF_COMPLEMENT),
    );
  });

  it('produto de outra empresa responde como o que não existe', async () => {
    prisma.product.findFirst.mockResolvedValue(null);
    await expect(service.list('c-2', 'p-1')).rejects.toThrow(NotFoundException);
  });
});
