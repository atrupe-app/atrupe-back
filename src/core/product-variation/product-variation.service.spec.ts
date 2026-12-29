import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  ProductVariationService,
  variationForSale,
} from './product-variation.service';

const P = '7d7f2f8e-4c1b-4d7e-9a43-0f5b1a9c2e10';
const V1 = '0a3c4f4e-1a2b-4c5d-8e9f-001122334455';
const V2 = '1b4d5e6f-2b3c-4d5e-9f00-112233445566';

const variation = (
  id: string,
  name: string,
  unitPrice: number | null,
  tiers = 0,
) => ({
  id,
  name,
  unitPrice,
  _count: { priceTiers: tiers },
});

describe('ProductVariationService', () => {
  let prisma: any;
  let service: ProductVariationService;

  beforeEach(() => {
    prisma = {
      product: {
        findFirst: jest.fn().mockResolvedValue({ id: P, _count: { items: 1 } }),
        // O produto como a lista de variações o lê, para o `forSale`
        findUnique: jest.fn().mockResolvedValue({
          structure: 'STANDARD',
          items: [{ unitCost: 1 }],
        }),
      },
      productVariation: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue({ id: V1 }),
        create: jest.fn().mockResolvedValue({}),
        update: jest.fn(async ({ where, data }) =>
          variation(where.id, data.name ?? 'M', data.unitPrice ?? null),
        ),
        delete: jest.fn().mockResolvedValue({}),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      productFormatPrice: { deleteMany: jest.fn() },
      productPriceTier: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    prisma.$transaction = jest.fn(async (run: any) => run(prisma));
    service = new ProductVariationService(prisma);
  });

  describe('produto da empresa', () => {
    it('produto de outra empresa responde 404 em toda rota', async () => {
      prisma.product.findFirst.mockResolvedValue(null);

      for (const call of [
        () => service.list('c-1', P),
        () => service.replace('c-1', P, [], true),
        () => service.update('c-1', P, V1, { name: 'G' }, true),
        () => service.remove('c-1', P, V1),
        () => service.tiers('c-1', P),
        () => service.saveTiers('c-1', P, { tiers: [] }),
      ]) {
        await expect(call()).rejects.toThrow('Produto não encontrado');
      }
      expect(prisma.product.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: P, companyId: 'c-1' } }),
      );
      expect(prisma.productVariation.deleteMany).not.toHaveBeenCalled();
      expect(prisma.productPriceTier.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('lista', () => {
    it('em ordem, com a tabela própria marcada', async () => {
      prisma.productVariation.findMany.mockResolvedValue([
        variation(V1, 'P', 4900, 2),
        variation(V2, 'M', null),
      ]);

      expect(await service.list('c-1', P)).toEqual({
        data: [
          {
            id: V1,
            name: 'P',
            unitPrice: 4900,
            paper: null,
            hasOwnAssembly: false,
            hasOwnTiers: true,
            forSale: true,
          },
          {
            id: V2,
            name: 'M',
            unitPrice: null,
            paper: null,
            hasOwnAssembly: false,
            hasOwnTiers: false,
            forSale: true,
          },
        ],
      });
      expect(prisma.productVariation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { productId: P },
          orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
        }),
      );
    });
  });

  describe('substituir a lista', () => {
    beforeEach(() => {
      prisma.productVariation.findMany.mockResolvedValueOnce([
        { id: V1, unitPrice: 4900 },
        { id: V2, unitPrice: 5200 },
      ]);
    });

    it('mantém as que vêm com id, cria as novas e tira as que ficaram de fora', async () => {
      await service.replace(
        'c-1',
        P,
        [
          { id: V2, name: ' GG ', unitPrice: 5600 },
          { name: 'XG', unitPrice: null },
        ],
        true,
      );

      expect(prisma.productVariation.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: [V1] }, productId: P },
      });
      expect(prisma.productVariation.update).toHaveBeenCalledWith({
        where: { id: V2 },
        data: { name: 'GG', unitPrice: 5600, position: 0 },
      });
      expect(prisma.productVariation.create).toHaveBeenCalledWith({
        data: { productId: P, name: 'XG', unitPrice: null, position: 1 },
      });
    });

    it('sem a permissão de valores, o preço que estava fica', async () => {
      await service.replace(
        'c-1',
        P,
        [
          { id: V1, name: 'P', unitPrice: null },
          { name: 'G', unitPrice: 9999 },
        ],
        false,
      );

      expect(
        prisma.productVariation.update.mock.calls[0][0].data.unitPrice,
      ).toBe(4900);
      expect(
        prisma.productVariation.create.mock.calls[0][0].data.unitPrice,
      ).toBeNull();
    });

    it.each([
      [[{ name: '  ' }], 'Dê um nome para cada variação'],
      [
        [{ name: 'Médio' }, { name: 'MEDIO' }],
        'Duas variações com o mesmo nome',
      ],
    ])('recusa nomes inválidos (%#)', async (rows, message) => {
      await expect(
        service.replace('c-1', P, rows as any, true),
      ).rejects.toThrow(message);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('variação que não é do produto responde 404', async () => {
      await expect(
        service.replace(
          'c-1',
          P,
          [{ id: '9e9e9e9e-9e9e-4e9e-8e9e-9e9e9e9e9e9e', name: 'P' }],
          true,
        ),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('kit não tem variação', async () => {
      prisma.product.findFirst.mockResolvedValue({
        id: P,
        _count: { items: 2 },
      });

      await expect(
        service.replace('c-1', P, [{ name: 'P' }], true),
      ).rejects.toThrow(/kit não tem variação/);
    });

    it('lista vazia num kit apaga as que houver', async () => {
      prisma.product.findFirst.mockResolvedValue({
        id: P,
        _count: { items: 2 },
      });

      await service.replace('c-1', P, [], true);

      expect(prisma.productVariation.deleteMany).toHaveBeenCalledWith({
        where: { id: { in: [V1, V2] }, productId: P },
      });
    });
  });

  describe('editar uma variação', () => {
    it('recusa o nome de outra variação, sem caixa e sem acento', async () => {
      prisma.productVariation.findMany.mockResolvedValue([{ name: 'Médio' }]);

      await expect(
        service.update('c-1', P, V1, { name: 'MEDIO' }, true),
      ).rejects.toThrow('Já existe uma variação com esse nome');
    });

    it('nome vazio é recusado', async () => {
      await expect(
        service.update('c-1', P, V1, { name: ' ' }, true),
      ).rejects.toThrow('Dê um nome à variação');
    });

    it('o preço só muda com a permissão de valores; nulo volta ao do produto', async () => {
      await service.update('c-1', P, V1, { unitPrice: 5600 }, false);
      await service.update('c-1', P, V1, { unitPrice: null }, true);

      expect(prisma.productVariation.update.mock.calls[0][0].data).toEqual({});
      expect(prisma.productVariation.update.mock.calls[1][0].data).toEqual({
        unitPrice: null,
      });
    });

    it('variação de outro produto responde 404', async () => {
      prisma.productVariation.findFirst.mockResolvedValue(null);

      await expect(
        service.update('c-1', P, V2, { name: 'G' }, true),
      ).rejects.toThrow('Variação não encontrada');
      await expect(service.remove('c-1', P, V2)).rejects.toThrow(
        'Variação não encontrada',
      );
      expect(prisma.productVariation.findFirst).toHaveBeenCalledWith({
        where: { id: V2, productId: P },
        select: { id: true },
      });
      expect(prisma.productVariation.delete).not.toHaveBeenCalled();
    });
  });

  describe('o papel da variação (Papéis no LITE, 13/10/2026)', () => {
    const PAPER = '5c6d7e8f-3a4b-4c5d-8e9f-223344556677';
    const couche = {
      id: PAPER,
      name: 'Couché 300 g',
      grammage: 300,
      sheetFormat: 'SRA3',
      sheetWidth: 320,
      sheetHeight: 450,
      usableWidth: 310,
      usableHeight: 440,
    };

    beforeEach(() => {
      prisma.material = { count: jest.fn().mockResolvedValue(1) };
    });

    it('a leitura traz o papel, sem custo nem preço', async () => {
      prisma.productVariation.findMany.mockResolvedValue([
        { ...variation(V1, 'P', 4900), paper: couche },
      ]);

      const { data } = await service.list('c-1', P);

      expect(data[0].paper).toEqual(couche);
      expect(prisma.productVariation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({
            paper: {
              select: {
                id: true,
                name: true,
                grammage: true,
                sheetFormat: true,
                sheetWidth: true,
                sheetHeight: true,
                usableWidth: true,
                usableHeight: true,
              },
            },
          }),
        }),
      );
    });

    it('liga, solta e, ausente, mantém o papel', async () => {
      prisma.productVariation.findMany.mockResolvedValueOnce([
        { id: V1, unitPrice: 4900 },
        { id: V2, unitPrice: 5200 },
      ]);

      await service.replace(
        'c-1',
        P,
        [
          { id: V1, name: 'P', paperId: PAPER },
          { id: V2, name: 'M', paperId: null },
          { name: 'G' },
        ],
        true,
      );

      expect(prisma.material.count).toHaveBeenCalledWith({
        where: { id: { in: [PAPER] }, companyId: 'c-1', shape: 'SHEET' },
      });
      expect(
        prisma.productVariation.update.mock.calls.map(
          ([{ data }]: any) => data.paperId,
        ),
      ).toEqual([PAPER, null]);
      expect(
        prisma.productVariation.create.mock.calls[0][0].data,
      ).not.toHaveProperty('paperId');

      await service.update('c-1', P, V1, { paperId: null }, false);
      expect(prisma.productVariation.update.mock.calls[2][0].data).toEqual({
        paperId: null,
      });
    });

    it('papel de outra empresa, ou material que não é papel, é recusado', async () => {
      prisma.material.count.mockResolvedValue(0);

      await expect(
        service.update('c-1', P, V1, { paperId: PAPER }, true),
      ).rejects.toThrow(new BadRequestException('Escolha um papel da empresa'));
      prisma.productVariation.findMany.mockResolvedValueOnce([
        { id: V1, unitPrice: 4900 },
      ]);
      await expect(
        service.replace(
          'c-1',
          P,
          [{ id: V1, name: 'P', paperId: PAPER }],
          true,
        ),
      ).rejects.toThrow('Escolha um papel da empresa');
      expect(prisma.productVariation.update).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('faixas de preço', () => {
    it('a do produto', async () => {
      prisma.productPriceTier.findMany.mockResolvedValue([
        { from: 1, unitPrice: 35 },
        { from: 101, unitPrice: 28 },
      ]);

      expect(await service.tiers('c-1', P)).toEqual({
        inherited: false,
        tiers: [
          { from: 1, unitPrice: 35 },
          { from: 101, unitPrice: 28 },
        ],
      });
      expect(prisma.productPriceTier.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { productId: P, variationId: null } }),
      );
    });

    it('a variação sem tabela própria herda a do produto', async () => {
      prisma.productPriceTier.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ from: 1, unitPrice: 35 }]);

      expect(await service.tiers('c-1', P, V1)).toEqual({
        inherited: true,
        tiers: [{ from: 1, unitPrice: 35 }],
      });
    });

    it('grava a tabela inteira, em ordem', async () => {
      await service.saveTiers('c-1', P, {
        tiers: [
          { from: 101, unitPrice: 28 },
          { from: 1, unitPrice: 35 },
        ],
      });

      expect(prisma.productPriceTier.deleteMany).toHaveBeenCalledWith({
        where: { productId: P, variationId: null },
      });
      expect(prisma.productPriceTier.createMany).toHaveBeenCalledWith({
        data: [
          { from: 1, unitPrice: 35, productId: P, variationId: null },
          { from: 101, unitPrice: 28, productId: P, variationId: null },
        ],
      });
    });

    it('duas faixas na mesma quantidade são recusadas', async () => {
      await expect(
        service.saveTiers('c-1', P, {
          tiers: [
            { from: 10, unitPrice: 30 },
            { from: 10, unitPrice: 25 },
          ],
        }),
      ).rejects.toThrow('Duas faixas começam na mesma quantidade');
      expect(prisma.productPriceTier.deleteMany).not.toHaveBeenCalled();
    });

    it('herdar apaga a tabela da variação', async () => {
      await service.saveTiers('c-1', P, {
        variationId: V1,
        inherit: true,
        tiers: [{ from: 1, unitPrice: 10 }],
      });

      expect(prisma.productPriceTier.deleteMany).toHaveBeenCalledWith({
        where: { productId: P, variationId: V1 },
      });
      expect(prisma.productPriceTier.createMany).not.toHaveBeenCalled();
    });

    it('herdar sem variação é recusado', async () => {
      await expect(
        service.saveTiers('c-1', P, { inherit: true, tiers: [] }),
      ).rejects.toThrow(BadRequestException);
    });

    it('variação de outro produto responde 404', async () => {
      prisma.productVariation.findFirst.mockResolvedValue(null);

      await expect(service.tiers('c-1', P, V2)).rejects.toThrow(
        'Variação não encontrada',
      );
      await expect(
        service.saveTiers('c-1', P, { variationId: V2, tiers: [] }),
      ).rejects.toThrow('Variação não encontrada');
    });
  });

  // A tabela inteira, do botão "Tabelar por quantidade" (Maicol, 15/12/2026)
  describe('tabela de preço por quantidade', () => {
    const tableProduct = (over: Record<string, unknown> = {}) => ({
      id: P,
      name: 'Cartão de visita',
      minQuantity: 500,
      structure: 'SHEET',
      items: [{ unitKind: 'UNITY', unitCost: 0 }],
      variations: [
        {
          id: V1,
          name: 'Couchê 300 · 4x0',
          unitPrice: 40,
          priceTiers: [{ from: 1000, unitPrice: 30 }],
        },
        { id: V2, name: 'Couchê 300 · 4x4', unitPrice: null, priceTiers: [] },
      ],
      priceTiers: [],
      ...over,
    });

    it('lê uma linha por variação, com o preço e as faixas', async () => {
      prisma.product.findFirst.mockResolvedValue(tableProduct());

      const table = await service.priceTable('c-1', P);

      expect(table).toEqual({
        unitKind: 'UNITY',
        single: true,
        print: true,
        minQuantity: 500,
        unitPrice: 0,
        rows: [
          {
            variationId: V1,
            name: 'Couchê 300 · 4x0',
            unitPrice: 40,
            tiers: [{ from: 1000, unitPrice: 30 }],
          },
          {
            variationId: V2,
            name: 'Couchê 300 · 4x4',
            unitPrice: null,
            tiers: [],
          },
        ],
        suggestedQuantities: [],
      });
    });

    it('sem variações, a linha é a do produto, com o preço por m²', async () => {
      prisma.product.findFirst.mockResolvedValue(
        tableProduct({
          name: 'Lona',
          structure: 'STANDARD',
          items: [{ unitKind: 'AREA', unitCost: 0.006 }],
          variations: [],
          priceTiers: [{ from: 10, unitPrice: 5000 }],
        }),
      );

      const table = await service.priceTable('c-1', P);

      expect(table).toMatchObject({
        unitKind: 'AREA',
        print: false,
        unitPrice: 6000,
        rows: [
          {
            variationId: null,
            name: 'Lona',
            unitPrice: null,
            tiers: [{ from: 10, unitPrice: 5000 }],
          },
        ],
      });
    });

    it('o produto ainda sem tabela sugere as quantidades do último tabelado', async () => {
      prisma.product.findFirst.mockResolvedValue(
        tableProduct({ variations: [] }),
      );
      prisma.productPriceTier.findFirst = jest
        .fn()
        .mockResolvedValue({ productId: 'outro' });
      prisma.productPriceTier.findMany.mockResolvedValue([
        { from: 100 },
        { from: 500 },
        { from: 1000 },
      ]);

      const table = await service.priceTable('c-1', P);

      expect(table.suggestedQuantities).toEqual([100, 500, 1000]);
      expect(prisma.productPriceTier.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { product: { companyId: 'c-1' }, productId: { not: P } },
        }),
      );
      expect(prisma.productPriceTier.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { productId: 'outro' } }),
      );
    });

    it('grava o preço, as faixas de cada linha e a quantidade mínima', async () => {
      prisma.productVariation.findMany.mockResolvedValue([
        { id: V1 },
        { id: V2 },
      ]);
      prisma.product.update = jest.fn();
      prisma.product.findFirst
        .mockResolvedValueOnce({ id: P, _count: { items: 1 } })
        .mockResolvedValue(tableProduct());

      await service.savePriceTable('c-1', P, {
        minQuantity: 0,
        rows: [
          {
            variationId: V1,
            unitPrice: 45,
            tiers: [
              { from: 1000, unitPrice: 30 },
              { from: 500, unitPrice: 38 },
            ],
          },
          { variationId: V2, unitPrice: null, tiers: [] },
        ],
      });

      expect(prisma.productVariation.update).toHaveBeenCalledWith({
        where: { id: V1 },
        data: { unitPrice: 45 },
      });
      expect(prisma.productVariation.update).toHaveBeenCalledWith({
        where: { id: V2 },
        data: { unitPrice: null },
      });
      expect(prisma.productPriceTier.createMany).toHaveBeenCalledTimes(1);
      expect(prisma.productPriceTier.createMany).toHaveBeenCalledWith({
        data: [
          { from: 500, unitPrice: 38, productId: P, variationId: V1 },
          { from: 1000, unitPrice: 30, productId: P, variationId: V1 },
        ],
      });
      expect(prisma.productPriceTier.deleteMany).toHaveBeenCalledWith({
        where: { productId: P, variationId: V2 },
      });
      // É uma tabela ou a outra: com faixa, o preço por tamanho sai
      expect(prisma.productFormatPrice.deleteMany).toHaveBeenCalledWith({
        where: { productId: P },
      });
      // Zero tira a quantidade mínima
      expect(prisma.product.update).toHaveBeenCalledWith({
        where: { id: P },
        data: { minQuantity: null },
      });
    });

    it('sem o preço e sem a quantidade mínima no corpo, não mexe neles', async () => {
      prisma.productVariation.findMany.mockResolvedValue([{ id: V1 }]);
      prisma.product.update = jest.fn();
      prisma.product.findFirst
        .mockResolvedValueOnce({ id: P, _count: { items: 1 } })
        .mockResolvedValue(tableProduct());

      await service.savePriceTable('c-1', P, {
        rows: [{ variationId: V1, tiers: [] }],
      });

      expect(prisma.productVariation.update).not.toHaveBeenCalled();
      expect(prisma.product.update).not.toHaveBeenCalled();
    });

    it('recusa variação de outro produto, linha repetida e a linha do produto com variações', async () => {
      prisma.productVariation.findMany.mockResolvedValue([{ id: V1 }]);

      await expect(
        service.savePriceTable('c-1', P, {
          rows: [{ variationId: V2, tiers: [] }],
        }),
      ).rejects.toThrow(NotFoundException);
      await expect(
        service.savePriceTable('c-1', P, {
          rows: [
            { variationId: V1, tiers: [] },
            { variationId: V1, tiers: [] },
          ],
        }),
      ).rejects.toThrow('A mesma variação veio duas vezes');
      await expect(
        service.savePriceTable('c-1', P, { rows: [{ tiers: [] }] }),
      ).rejects.toThrow('Com variações, a tabela é de cada variação');
      await expect(
        service.savePriceTable('c-1', P, {
          rows: [
            {
              variationId: V1,
              tiers: [
                { from: 100, unitPrice: 1 },
                { from: 100, unitPrice: 2 },
              ],
            },
          ],
        }),
      ).rejects.toThrow('Duas faixas começam na mesma quantidade');
      expect(prisma.productPriceTier.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('na gráfica, a variação sem preço não fica à venda', () => {
    const base = {
      print: true,
      productUnitPrice: 0,
      unitPrice: null,
      tiers: 0,
    };

    it('sem preço próprio, sem preço no produto e sem faixa: fora', () => {
      expect(variationForSale(base)).toBe(false);
      expect(variationForSale({ ...base, unitPrice: 0 })).toBe(false);
      expect(variationForSale({ ...base, productUnitPrice: null })).toBe(false);
    });

    it('com preço próprio, com preço no produto ou com faixa: vende', () => {
      expect(variationForSale({ ...base, unitPrice: 40 })).toBe(true);
      expect(variationForSale({ ...base, productUnitPrice: 0.5 })).toBe(true);
      expect(variationForSale({ ...base, tiers: 2 })).toBe(true);
    });

    it('fora da gráfica, a regra não vale', () => {
      expect(variationForSale({ ...base, print: false })).toBe(true);
    });
  });
});
