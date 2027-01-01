import { Test, TestingModule } from '@nestjs/testing';
import {
  QuotationItemsService,
  SUPPLIER_NOT_OF_PRODUCT,
  compositionMeasure,
} from './quotation-items.service';
import { PrismaService } from 'nestjs-prisma';
import { NotFoundException, BadRequestException } from '@nestjs/common';
import { QuotationStatus } from '@prisma/client';
import { ProductSaleService } from '../../assembly/product-sale.service';
import { QuotationLinesService } from './quotation-lines.service';
import { itemValue } from './quotation-totals';

const mockQuotationId = 'quotation-uuid-456';
const mockProductId = 'product-uuid-123';
const mockQuotationProductId = 'quotation-product-uuid-789';

const mockProduct = {
  id: mockProductId,
  name: 'Test Product',
  isActive: true,
  companyId: 'company-uuid-1',
  price: 10000,
  productItem: [
    { id: 'item-1', price: 5000, value: 5000 },
    { id: 'item-2', price: 5000, value: 5000 },
  ],
};

const mockQuotation = {
  id: mockQuotationId,
  companyId: 'company-uuid-1',
  subCompanyId: 'company-uuid-1',
  status: QuotationStatus.OPEN,
  totalValue: 10000,
};

const mockQuotationProduct = {
  id: mockQuotationProductId,
  quotationId: mockQuotationId,
  productId: mockProductId,
  quantity: 1,
  totalValue: 10000,
  finalValue: 10000,
  discount: 0,
  discountType: null,
  quotation: mockQuotation,
  items: [
    {
      id: 'qp-item-1',
      name: 'Item 1',
      value: 5000,
      totalValue: 5000,
      salePrice: 5000,
      quantity: 1,
      originalQuantity: 1,
    },
    {
      id: 'qp-item-2',
      name: 'Item 2',
      value: 5000,
      totalValue: 5000,
      salePrice: 5000,
      quantity: 1,
      originalQuantity: 1,
    },
  ],
};

const createMockPrismaService = () => ({
  quotation: {
    findUnique: jest.fn(),
    update: jest.fn(),
  },
  product: {
    findUnique: jest.fn(),
    findFirst: jest.fn(),
  },
  quotationProduct: {
    findFirst: jest.fn(),
    findUnique: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    findMany: jest.fn(),
  },
  quotationProductItem: {
    createMany: jest.fn(),
    deleteMany: jest.fn(),
    updateMany: jest.fn(),
    update: jest.fn(),
    findMany: jest.fn(),
  },
  quotationPayment: {
    update: jest.fn(),
  },
  productVariation: {
    findMany: jest.fn().mockResolvedValue([]),
  },
  productAssembly: {
    findFirst: jest.fn().mockResolvedValue(null),
  },
  quotationItemLine: {
    findMany: jest.fn().mockResolvedValue([]),
    createMany: jest.fn(),
  },
});

describe('QuotationItemsService', () => {
  let service: QuotationItemsService;
  let prisma: ReturnType<typeof createMockPrismaService>;
  let productSale: { itemComposition: jest.Mock };
  let lines: {
    recalculate: jest.Mock;
    refreshItem: jest.Mock;
    approvedEditable: jest.Mock;
    afterItemChange: jest.Mock;
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    prisma = createMockPrismaService();
    lines = {
      recalculate: jest.fn().mockResolvedValue(0),
      refreshItem: jest.fn().mockResolvedValue({}),
      afterItemChange: jest.fn().mockResolvedValue(undefined),
      // Com estoque: a O.S. aprovada fica como foi vendida
      approvedEditable: jest.fn().mockResolvedValue(false),
    };
    productSale = {
      itemComposition: jest.fn().mockResolvedValue({
        composition: { choices: [], summary: ['Lona 440'] },
        snapshot: { cost: 1500, stages: [] },
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        QuotationItemsService,
        {
          provide: PrismaService,
          useValue: prisma,
        },
        { provide: ProductSaleService, useValue: productSale },
        { provide: QuotationLinesService, useValue: lines },
      ],
    }).compile();

    service = module.get<QuotationItemsService>(QuotationItemsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('item com variação, composição e acréscimo (Fase 4.1)', () => {
    const add = (extra: Record<string, unknown> = {}) =>
      service.addProductToQuotation(mockQuotationId, {
        productId: mockProductId,
        quantity: 2,
        items: [{ id: 'item-1', salePrice: 5000, width: 900, height: 1200 }],
        ...extra,
      } as any);

    beforeEach(() => {
      prisma.quotation.findUnique.mockResolvedValue(mockQuotation);
      prisma.product.findFirst.mockResolvedValue({
        ...mockProduct,
        items: mockProduct.productItem,
      });
      prisma.quotationProduct.create.mockResolvedValue(mockQuotationProduct);
      prisma.quotationProduct.findMany.mockResolvedValue([]);
    });

    it('na gráfica, a variação sem preço não entra no orçamento (15/12/2026)', async () => {
      prisma.product.findFirst.mockResolvedValue({
        ...mockProduct,
        items: [mockProduct.productItem[0]],
      });
      prisma.productVariation.findMany.mockResolvedValue([{ id: 'v-1' }]);
      const priced = (unitPrice: number | null, structure = 'SHEET') => ({
        structure,
        items: [{ unitCost: 0 }],
        variations: [{ unitPrice, _count: { priceTiers: 0 } }],
      });
      prisma.product.findUnique = jest.fn().mockResolvedValue(priced(null));
      await expect(add({ variationId: 'v-1' })).rejects.toThrow(
        'Esta variação está sem preço e não fica à venda',
      );
      expect(prisma.quotationProduct.create).not.toHaveBeenCalled();

      // Fora da gráfica, e na gráfica com preço, entra
      prisma.product.findUnique.mockResolvedValue(priced(null, 'STANDARD'));
      await add({ variationId: 'v-1' });
      prisma.product.findUnique.mockResolvedValue(priced(40));
      await add({ variationId: 'v-1' });
      expect(prisma.quotationProduct.create).toHaveBeenCalledTimes(2);
    });

    it('produto inativo não entra (PAD-7)', async () => {
      prisma.product.findFirst.mockResolvedValue({
        ...mockProduct,
        isActive: false,
        items: [],
      });
      await expect(add()).rejects.toThrow(
        'Produto inativo não entra no orçamento',
      );
    });

    it('o produto de vários itens entra sem variação (LITE part3, item 5)', async () => {
      // O produto padrão do teste tem dois itens
      prisma.productVariation.findMany.mockResolvedValue([{ id: 'v-1' }]);
      await add();
      expect(prisma.quotationProduct.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ variationId: null }),
      });
    });

    it('o produto de um item com variações exige uma, e ela é dele (PV-6)', async () => {
      prisma.product.findFirst.mockResolvedValue({
        ...mockProduct,
        items: [mockProduct.productItem[0]],
      });
      prisma.productVariation.findMany.mockResolvedValue([{ id: 'v-1' }]);
      await expect(add()).rejects.toThrow('Escolha a variação do produto');
      await expect(add({ variationId: 'v-9' })).rejects.toThrow(
        new NotFoundException('Variação não encontrada'),
      );
      await add({ variationId: 'v-1' });
      expect(prisma.quotationProduct.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ variationId: 'v-1' }),
      });
    });

    it('a composição escolhida e o retrato vão no item (ORC-10)', async () => {
      const composition = {
        choices: [{ blockId: 'b', lineId: 'l', optionId: 'o' }],
      };
      await add({ composition });
      expect(productSale.itemComposition).toHaveBeenCalledWith(
        'company-uuid-1',
        mockProductId,
        null,
        { quantity: 2, width: 900, height: 1200 },
        composition,
        // Quanto o item vendeu de cada cobrança
        expect.any(Object),
      );
      expect(prisma.quotationProduct.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          composition: { choices: [], summary: ['Lona 440'] },
          // O retrato vai para a tabela própria (ORC-7)
          snapshot: { create: { data: { cost: 1500, stages: [] } } },
        }),
      });
    });

    it('a composição usa as peças da linha: 4 un · 1 × 0,5 m com o produto em 1', async () => {
      prisma.product.findFirst.mockResolvedValue({
        ...mockProduct,
        items: [mockProduct.productItem[0]],
      });
      const composition = { choices: [] };
      await add({
        quantity: 1,
        items: [
          {
            id: 'item-1',
            salePrice: 5688,
            width: 1000,
            height: 500,
            quantity: 4,
          },
        ],
        composition,
      });
      expect(productSale.itemComposition).toHaveBeenCalledWith(
        'company-uuid-1',
        mockProductId,
        null,
        { quantity: 4, width: 1000, height: 500 },
        composition,
        expect.any(Object),
      );
    });

    it('sem escolhas, o produto com composição liberada ganha o retrato padrão', async () => {
      prisma.productAssembly.findFirst.mockResolvedValue({ id: 'a-1' });
      await add();
      expect(productSale.itemComposition.mock.calls[0][4]).toEqual({});

      productSale.itemComposition.mockClear();
      prisma.productAssembly.findFirst.mockResolvedValue(null);
      await add();
      expect(productSale.itemComposition).not.toHaveBeenCalled();
    });

    it('o acréscimo soma por fora do desconto (ALT-25)', async () => {
      prisma.quotationProduct.findUnique
        .mockResolvedValueOnce({
          ...mockQuotationProduct,
          addition: 0,
          composition: null,
          snapshot: null,
          variationId: null,
          product: { ...mockProduct },
        })
        .mockResolvedValue({
          ...mockQuotationProduct,
          totalValue: 10000,
          discount: 1000,
          discountType: 'VALUE',
          addition: 2500,
        });
      prisma.quotationProduct.update.mockResolvedValue(mockQuotationProduct);

      await service.updateProductInQuotation(mockQuotationProductId, {
        addition: 2500,
      } as any);

      // O valor do item é refeito com o acréscimo e as linhas
      expect(lines.refreshItem).toHaveBeenCalledWith(mockQuotationProductId);
      expect(itemValue(10000, 1000, 'VALUE', 2500)).toBe(11500);
    });

    it('as linhas somam por fora do desconto, e o valor nunca fica negativo (ORC-5)', () => {
      expect(itemValue(10000, 10, 'PERCENT', 0, 5000)).toBe(14000);
      expect(itemValue(10000, 1000, 'VALUE', 2500, 3000)).toBe(14500);
      expect(itemValue(1000, 5000, 'VALUE', 0, 0)).toBe(0);
    });

    it('medida nova refaz as linhas que acompanham a base e o valor do item', async () => {
      prisma.quotationProduct.findUnique.mockResolvedValue({
        ...mockQuotationProduct,
        addition: 0,
        linesTotal: 0,
        composition: null,
        snapshot: null,
        variationId: null,
        product: { ...mockProduct },
      });
      prisma.quotationProduct.update.mockResolvedValue(mockQuotationProduct);
      prisma.quotationProductItem.findMany.mockResolvedValue([]);
      lines.recalculate.mockResolvedValue(2);

      const result = await service.updateProductInQuotation(
        mockQuotationProductId,
        { quantity: 3 } as any,
      );

      expect(lines.recalculate).toHaveBeenCalledWith(mockQuotationProductId);
      expect(lines.refreshItem).toHaveBeenCalledWith(mockQuotationProductId);
      expect(result).toMatchObject({ linesRecalculated: 2 });
    });

    it('O.S. aprovada: recusa mudar quantidade, valor ou composição (GP-51)', async () => {
      const approved = {
        ...mockQuotationProduct,
        quotation: { ...mockQuotation, status: 'APPROVED' },
        addition: 0,
        linesTotal: 0,
        composition: { choices: [] },
        snapshot: { quotationProductId: mockQuotationProductId },
        variationId: null,
        product: { ...mockProduct },
      };
      prisma.quotationProduct.findUnique.mockResolvedValue(approved);

      for (const change of [
        { quantity: 3 },
        { finalValue: 1000 },
        { discount: 10 },
        { composition: { choices: [] } },
        { items: [{ width: 2 }] },
      ]) {
        await expect(
          service.updateProductInQuotation(
            mockQuotationProductId,
            change as any,
          ),
        ).rejects.toThrow('A O.S. aprovada não se altera');
      }
      expect(prisma.quotationProduct.update).not.toHaveBeenCalled();
      expect(productSale.itemComposition).not.toHaveBeenCalled();
      expect(lines.recalculate).not.toHaveBeenCalled();
    });

    it('O.S. aprovada: observação e imagem continuam livres', async () => {
      prisma.quotationProduct.findUnique.mockResolvedValue({
        ...mockQuotationProduct,
        quotation: { ...mockQuotation, status: 'APPROVED' },
        addition: 0,
        linesTotal: 0,
        composition: null,
        snapshot: null,
        variationId: null,
        product: { ...mockProduct },
      });
      prisma.quotationProduct.update.mockResolvedValue(mockQuotationProduct);
      prisma.quotationProductItem.findMany.mockResolvedValue([]);

      await service.updateProductInQuotation(mockQuotationProductId, {
        notes: 'Entregar pela manhã',
        imageUrl: 'https://exemplo/arte.png',
      } as any);

      expect(
        prisma.quotationProduct.update.mock.calls[0][0].data,
      ).toMatchObject({
        notes: 'Entregar pela manhã',
        imageUrl: 'https://exemplo/arte.png',
      });
    });
  });

  describe('produto que acompanha a composição (DC-14)', () => {
    const add = async (
      extra: Record<string, unknown> = {},
      unitCost = 0.0045,
    ) => {
      prisma.quotation.findUnique.mockResolvedValue(mockQuotation);
      prisma.product.findFirst.mockResolvedValue({
        ...mockProduct,
        items: [{ id: 'item-1', unitKind: 'AREA', unitCost: 0.0045 }],
      });
      prisma.quotationProduct.create.mockResolvedValue(mockQuotationProduct);
      prisma.quotationProduct.findMany.mockResolvedValue([]);
      prisma.quotationProductItem.createMany.mockResolvedValue({ count: 1 });
      productSale.itemComposition.mockResolvedValue({
        composition: { summary: [] },
        snapshot: { cost: 1500, stages: [] },
        price: { total: 12000, unitCost: 0.006 },
      });
      await service.addProductToQuotation(mockQuotationId, {
        productId: mockProductId,
        quantity: 1,
        composition: {},
        totalValue: 9000,
        items: [
          {
            id: 'item-1',
            quantity: 1,
            width: 2000,
            height: 1000,
            unitCost,
            salePrice: 9000,
          },
        ],
        ...extra,
      } as any);
      return {
        item: prisma.quotationProduct.create.mock.calls[0][0].data,
        line: prisma.quotationProductItem.createMany.mock.calls[0][0].data[0],
      };
    };

    it('o preço do cadastro dá lugar ao da composição', async () => {
      const { item, line } = await add();
      expect(item).toMatchObject({ totalValue: 12000, finalValue: 12000 });
      expect(line).toMatchObject({ unitCost: 0.006, salePrice: 12000 });
      // O vendido de cada cobrança chega à composição, em m²
      expect(productSale.itemComposition.mock.calls[0][5]).toEqual({
        'item-1': 2,
      });
    });

    it('o preço digitado, ou já conferido na tela, fica', async () => {
      const typed = await add({}, 0.005);
      expect(typed.item.totalValue).toBe(9000);
      prisma.quotationProduct.create.mockClear();
      const sent = await add({ compositionPriced: true });
      expect(sent.item.totalValue).toBe(9000);
    });
  });

  describe('quantidade mínima do produto (27/10/2026)', () => {
    // R$ 100,00 o m², mínimo de 0,5 m², uma peça de 0,2 × 0,3 m
    const perMm2 = 10_000 / 1_000_000;
    const add = async (
      salePrice: number,
      extra: Record<string, unknown> = {},
    ) => {
      prisma.quotation.findUnique.mockResolvedValue(mockQuotation);
      prisma.product.findFirst.mockResolvedValue({
        ...mockProduct,
        minQuantity: 0.5,
        items: [{ id: 'item-1', unitKind: 'AREA', unitCost: perMm2 }],
      });
      prisma.quotationProduct.create.mockResolvedValue(mockQuotationProduct);
      prisma.quotationProduct.findMany.mockResolvedValue([]);
      prisma.quotationProductItem.createMany.mockResolvedValue({ count: 1 });
      await service.addProductToQuotation(mockQuotationId, {
        productId: mockProductId,
        quantity: 1,
        items: [
          {
            id: 'item-1',
            quantity: 1,
            width: 200,
            height: 300,
            unitCost: perMm2,
            salePrice,
          },
        ],
        ...extra,
      } as any);
      return {
        item: prisma.quotationProduct.create.mock.calls[0][0].data,
        line: prisma.quotationProductItem.createMany.mock.calls[0][0].data[0],
      };
    };

    it('o item que chega valendo preço × medida entra pelo mínimo', async () => {
      const { item, line } = await add(600);
      expect(item).toMatchObject({ totalValue: 5000, finalValue: 5000 });
      expect(line).toMatchObject({ salePrice: 5000, totalValue: 5000 });
    });

    it('o total que veio junto, sem o mínimo, é corrigido com ele', async () => {
      const { item } = await add(600, { totalValue: 600, finalValue: 600 });
      expect(item).toMatchObject({ totalValue: 5000, finalValue: 5000 });
    });

    it('o valor que já veio com o mínimo, ou digitado, fica como veio', async () => {
      expect((await add(5000)).item.totalValue).toBe(5000);
      prisma.quotationProduct.create.mockClear();
      expect((await add(3000)).item.totalValue).toBe(3000);
    });

    it('na edição, a medida abaixo do mínimo também vale o mínimo', async () => {
      const stored = {
        id: 'qp-item-1',
        unitKind: 'AREA',
        unitCost: perMm2,
        width: 1000,
        height: 1000,
        quantity: 1,
        salePrice: 10000,
        totalValue: 10000,
      };
      prisma.quotationProduct.findUnique.mockResolvedValue({
        ...mockQuotationProduct,
        quotation: mockQuotation,
        product: { ...mockProduct, minQuantity: 0.5 },
        items: [stored],
      });
      prisma.quotationProductItem.findMany.mockResolvedValue([
        { ...stored, totalValue: 5000 },
      ]);
      prisma.quotationProduct.findMany.mockResolvedValue([]);
      prisma.quotation.update.mockResolvedValue(mockQuotation);

      await service.updateProductInQuotation(mockQuotationProductId, {
        items: [{ id: 'qp-item-1', width: 200, height: 300, salePrice: 600 }],
      } as any);

      expect(prisma.quotationProductItem.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'qp-item-1' },
          data: expect.objectContaining({ salePrice: 5000, totalValue: 5000 }),
        }),
      );
    });
  });

  describe('dinheiro gravado é centavo inteiro (01/01/2027)', () => {
    // O banner de 1,07 m² a R$ 85,37 o m²: a tela manda R$ 91,354437
    const perMm2 = 0.008537;
    const fraction = perMm2 * 1_070_100;
    const banner = {
      ...mockProduct,
      items: [{ id: 'item-1', unitKind: 'AREA', unitCost: perMm2 }],
    };
    const stored = {
      id: 'qp-item-1',
      unitKind: 'AREA',
      unitCost: perMm2,
      width: 1000,
      height: 1000,
      quantity: 1,
      originalQuantity: 1,
      salePrice: 8537,
      totalValue: 8537,
    };

    it('a linha e o item por m² entram arredondados, o preço por unidade não', async () => {
      prisma.quotation.findUnique.mockResolvedValue(mockQuotation);
      prisma.product.findFirst.mockResolvedValue(banner);
      prisma.quotationProduct.create.mockResolvedValue(mockQuotationProduct);
      prisma.quotationProduct.findMany.mockResolvedValue([]);
      prisma.quotationProductItem.createMany.mockResolvedValue({ count: 1 });

      await service.addProductToQuotation(mockQuotationId, {
        productId: mockProductId,
        quantity: 1,
        items: [
          {
            id: 'item-1',
            quantity: 1,
            width: 1070.1,
            height: 1000,
            unitCost: perMm2,
            salePrice: fraction,
          },
        ],
      } as any);

      const item = prisma.quotationProduct.create.mock.calls[0][0].data;
      const line =
        prisma.quotationProductItem.createMany.mock.calls[0][0].data[0];
      expect(item).toMatchObject({ totalValue: 9135, finalValue: 9135 });
      expect(line).toMatchObject({ salePrice: 9135, totalValue: 9135 });
      expect(line.unitCost).toBe(perMm2);
    });

    it('os totais que a tela manda junto também entram arredondados', async () => {
      prisma.quotation.findUnique.mockResolvedValue(mockQuotation);
      prisma.product.findFirst.mockResolvedValue(banner);
      prisma.quotationProduct.create.mockResolvedValue(mockQuotationProduct);
      prisma.quotationProduct.findMany.mockResolvedValue([]);
      prisma.quotationProductItem.createMany.mockResolvedValue({ count: 1 });

      await service.addProductToQuotation(mockQuotationId, {
        productId: mockProductId,
        quantity: 1,
        totalValue: fraction,
        // Com 7% de desconto: R$ 84,9596...
        finalValue: fraction * 0.93,
        discount: 7,
        discountType: 'PERCENT',
        items: [
          {
            id: 'item-1',
            quantity: 1,
            width: 1070.1,
            height: 1000,
            unitCost: perMm2,
            salePrice: fraction,
            totalValue: fraction,
          },
        ],
      } as any);

      const item = prisma.quotationProduct.create.mock.calls[0][0].data;
      expect(item).toMatchObject({ totalValue: 9135, finalValue: 8496 });
    });

    it('na edição, a medida nova grava a linha e o item arredondados', async () => {
      prisma.quotationProduct.findUnique.mockResolvedValue({
        ...mockQuotationProduct,
        quotation: mockQuotation,
        product: mockProduct,
        items: [stored],
      });
      prisma.quotationProductItem.findMany.mockResolvedValue([
        { ...stored, salePrice: 9135, totalValue: 9135 },
      ]);
      prisma.quotationProduct.findMany.mockResolvedValue([]);
      prisma.quotation.update.mockResolvedValue(mockQuotation);

      await service.updateProductInQuotation(mockQuotationProductId, {
        items: [
          { id: 'qp-item-1', width: 1070.1, height: 1000, salePrice: fraction },
        ],
      } as any);

      expect(prisma.quotationProductItem.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'qp-item-1' },
          data: expect.objectContaining({ salePrice: 9135, totalValue: 9135 }),
        }),
      );
      expect(prisma.quotationProduct.update).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: { totalValue: 9135, finalValue: 9135 },
        }),
      );
    });

    it('o desconto em % no item dá um valor final inteiro', async () => {
      prisma.quotationProduct.findUnique.mockResolvedValue({
        ...mockQuotationProduct,
        totalValue: 9135,
        discount: 7,
        discountType: 'PERCENT',
        quotation: mockQuotation,
        product: mockProduct,
        items: [stored],
      });
      prisma.quotationProduct.findMany.mockResolvedValue([]);
      prisma.quotation.update.mockResolvedValue(mockQuotation);

      await service.updateProductInQuotation(mockQuotationProductId, {
        discount: 7,
        discountType: 'PERCENT',
      } as any);

      // 7% de R$ 91,35 = R$ 84,9555
      expect(prisma.quotationProduct.update).toHaveBeenLastCalledWith({
        where: { id: mockQuotationProductId },
        data: { finalValue: 8496 },
      });
    });

    it('a cópia do item gravado com fração nasce arredondada', async () => {
      prisma.quotationProduct.findFirst.mockResolvedValue({
        ...mockQuotationProduct,
        totalValue: fraction,
        finalValue: fraction,
        items: [{ ...stored, salePrice: fraction, totalValue: fraction }],
      });
      prisma.quotationProduct.create.mockResolvedValue({ id: 'copy-1' });
      prisma.quotationProduct.findMany.mockResolvedValue([]);
      prisma.quotationProductItem.createMany.mockResolvedValue({ count: 1 });

      await service.duplicateProductInQuotation(mockQuotationProductId);

      expect(
        prisma.quotationProduct.create.mock.calls[0][0].data,
      ).toMatchObject({ totalValue: 9135, finalValue: 9135 });
      expect(
        prisma.quotationProductItem.createMany.mock.calls[0][0].data[0],
      ).toMatchObject({ salePrice: 9135, totalValue: 9135, unitCost: perMm2 });
    });

    it('o total do orçamento é inteiro mesmo com item antigo gravado com fração', async () => {
      prisma.quotationProduct.findMany.mockResolvedValue([
        { finalValue: fraction },
        { finalValue: fraction },
        { finalValue: 3000 },
      ]);

      await service.recalculateQuotationTotalValue(mockQuotationId);

      // 2 × 91,354437 + 30,00 = 212,708874
      expect(prisma.quotation.update).toHaveBeenCalledWith({
        where: { id: mockQuotationId },
        data: { totalValue: 21271 },
      });
      expect(prisma.quotationPayment.update).toHaveBeenCalledWith({
        where: { quotationId: mockQuotationId },
        data: { totalValue: 21271 },
      });
    });
  });

  describe('addProductToQuotation', () => {
    it('should add product to quotation', async () => {
      prisma.quotation.findUnique.mockResolvedValue(mockQuotation);
      prisma.product.findFirst.mockResolvedValue({
        ...mockProduct,
        items: mockProduct.productItem,
      });
      prisma.quotationProduct.create.mockResolvedValue(mockQuotationProduct);
      prisma.quotationProductItem.createMany.mockResolvedValue({ count: 2 });
      prisma.quotation.update.mockResolvedValue(mockQuotation);
      prisma.quotationProduct.findMany.mockResolvedValue([
        mockQuotationProduct,
      ]);
      prisma.quotationPayment.update.mockResolvedValue({});

      const result = await service.addProductToQuotation(mockQuotationId, {
        productId: mockProductId,
        quantity: 1,
        items: [
          {
            id: 'item-1',
            quantity: 1,
            originalQuantity: 1,
            salePrice: 5000,
            totalValue: 5000,
          },
        ] as any,
      });

      expect(result).toBeDefined();
      expect(prisma.quotationProduct.create).toHaveBeenCalled();
    });

    it('should throw NotFoundException if quotation not found', async () => {
      prisma.quotation.findUnique.mockResolvedValue(null);

      await expect(
        service.addProductToQuotation(mockQuotationId, {
          productId: mockProductId,
          quantity: 1,
          items: [],
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('produto de outra empresa: 404, sem entrar no orçamento', async () => {
      prisma.quotation.findUnique.mockResolvedValue(mockQuotation);
      prisma.product.findFirst.mockResolvedValue(null);

      await expect(
        service.addProductToQuotation(mockQuotationId, {
          productId: 'produto-de-outra-empresa',
          quantity: 1,
          items: [],
        }),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.product.findFirst).toHaveBeenCalledWith({
        where: {
          id: 'produto-de-outra-empresa',
          companyId: { in: ['company-uuid-1', 'company-uuid-1'] },
        },
        include: { items: true },
      });
      expect(prisma.quotationProduct.create).not.toHaveBeenCalled();
    });

    const outsourcedSetup = (allowed: number) => {
      prisma.quotation.findUnique.mockResolvedValue(mockQuotation);
      prisma.product.findFirst.mockResolvedValue({
        ...mockProduct,
        items: mockProduct.productItem,
      });
      (prisma.product as any).count = jest.fn().mockResolvedValue(allowed);
      prisma.quotationProduct.create.mockResolvedValue(mockQuotationProduct);
      prisma.quotationProductItem.createMany.mockResolvedValue({ count: 2 });
      prisma.quotation.update.mockResolvedValue(mockQuotation);
      prisma.quotationProduct.findMany.mockResolvedValue([
        mockQuotationProduct,
      ]);
      prisma.quotationPayment.update.mockResolvedValue({});
    };
    const withSupplier = (supplierId: string) => ({
      productId: mockProductId,
      quantity: 1,
      items: [
        {
          id: 'item-1',
          quantity: 1,
          originalQuantity: 1,
          salePrice: 5000,
          totalValue: 5000,
        },
      ] as any,
      supplierId,
    });

    it('o fornecedor do terceirizado escolhido no item (12/11/2026)', async () => {
      outsourcedSetup(1);
      await service.addProductToQuotation(
        mockQuotationId,
        withSupplier('sup-2'),
      );
      expect(
        prisma.quotationProduct.create.mock.calls[0][0].data.supplierId,
      ).toBe('sup-2');
      expect((prisma.product as any).count.mock.calls[0][0].where).toEqual({
        id: mockProductId,
        isOutsourced: true,
        suppliers: { some: { id: 'sup-2' } },
      });
    });

    it('fornecedor que não é do produto: recusa e diz o caminho', async () => {
      outsourcedSetup(0);
      await expect(
        service.addProductToQuotation(mockQuotationId, withSupplier('sup-x')),
      ).rejects.toThrow(SUPPLIER_NOT_OF_PRODUCT);
      expect(prisma.quotationProduct.create).not.toHaveBeenCalled();
    });

    it('should throw NotFoundException if product not found', async () => {
      prisma.quotation.findUnique.mockResolvedValue(mockQuotation);
      prisma.product.findFirst.mockResolvedValue(null);

      await expect(
        service.addProductToQuotation(mockQuotationId, {
          productId: 'invalid-product',
          quantity: 1,
          items: [],
        }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('updateProductInQuotation', () => {
    it('item de outro produto (de outro orçamento): 404, sem alterar nada', async () => {
      prisma.quotationProduct.findUnique.mockResolvedValue({
        ...mockQuotationProduct,
        quotation: mockQuotation,
        product: mockProduct,
        items: mockQuotationProduct.items,
      });

      await expect(
        service.updateProductInQuotation(mockQuotationProductId, {
          items: [{ id: 'item-de-outro-orcamento', quantity: 9 }],
        } as any),
        // O erro de validação chega à tela com a mensagem dele (antes, todo
        // erro virava "Falha ao atualizar produto no orçamento")
      ).rejects.toThrow(NotFoundException);
      expect(prisma.quotationProduct.update).not.toHaveBeenCalled();
      expect(prisma.quotationProductItem.update).not.toHaveBeenCalled();
    });

    it('should update product quantity', async () => {
      prisma.quotationProduct.findUnique.mockResolvedValue({
        ...mockQuotationProduct,
        quotation: mockQuotation,
        product: mockProduct,
        items: mockQuotationProduct.items,
      });
      prisma.quotationProduct.update.mockResolvedValue({
        ...mockQuotationProduct,
        quantity: 2,
      });
      prisma.quotationProductItem.findMany.mockResolvedValue(
        mockQuotationProduct.items,
      );
      prisma.quotationProductItem.updateMany.mockResolvedValue({ count: 2 });
      prisma.quotationProduct.findMany.mockResolvedValue([
        mockQuotationProduct,
      ]);
      prisma.quotation.update.mockResolvedValue(mockQuotation);

      const result = await service.updateProductInQuotation(
        mockQuotationProductId,
        { quantity: 2 },
      );

      expect(result).toBeDefined();
    });

    it('produto do orçamento inexistente: 404 com a mensagem', async () => {
      prisma.quotationProduct.findUnique.mockResolvedValue(null);

      await expect(
        service.updateProductInQuotation('invalid-id', { quantity: 2 }),
      ).rejects.toThrow(new NotFoundException('Produto não encontrado'));
    });
  });

  describe('removeProductFromQuotation', () => {
    it('should remove product and recalculate total', async () => {
      prisma.quotationProduct.findUnique.mockResolvedValue({
        ...mockQuotationProduct,
        items: mockQuotationProduct.items,
      });
      prisma.quotationProductItem.deleteMany.mockResolvedValue({ count: 2 });
      prisma.quotationProduct.delete.mockResolvedValue(mockQuotationProduct);
      prisma.quotation.update.mockResolvedValue(mockQuotation);
      prisma.quotationProduct.findMany.mockResolvedValue([]);
      prisma.quotationPayment.update.mockResolvedValue({});

      const result = await service.removeProductFromQuotation(
        mockQuotationProductId,
      );

      expect(result).toBeDefined();
      expect(prisma.quotationProduct.delete).toHaveBeenCalled();
    });

    it('should throw BadRequestException if product not found', async () => {
      prisma.quotationProduct.findUnique.mockResolvedValue(null);

      await expect(
        service.removeProductFromQuotation('invalid-id'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('duplicateProductInQuotation', () => {
    it('should duplicate product with items', async () => {
      prisma.quotationProduct.findFirst.mockResolvedValue({
        ...mockQuotationProduct,
        items: mockQuotationProduct.items,
      });
      prisma.quotationProduct.create.mockResolvedValue({
        ...mockQuotationProduct,
        id: 'new-quotation-product-id',
      });
      prisma.quotationProductItem.createMany.mockResolvedValue({ count: 2 });
      prisma.quotationProduct.findMany.mockResolvedValue([
        mockQuotationProduct,
      ]);
      prisma.quotation.update.mockResolvedValue(mockQuotation);
      prisma.quotationPayment.update.mockResolvedValue({});
      prisma.quotation.findUnique.mockResolvedValue({
        ...mockQuotation,
        quotationProduct: [mockQuotationProduct],
      });

      const result = await service.duplicateProductInQuotation(
        mockQuotationProductId,
      );

      expect(result).toBeDefined();
      expect(prisma.quotationProduct.create).toHaveBeenCalled();
    });

    it('should throw NotFoundException if product not found', async () => {
      prisma.quotationProduct.findFirst.mockResolvedValue(null);

      await expect(
        service.duplicateProductInQuotation('invalid-id'),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('recalculateQuotationTotalValue', () => {
    it('should recalculate total value correctly', async () => {
      prisma.quotationProduct.findMany.mockResolvedValue([
        { finalValue: 5000 },
        { finalValue: 3000 },
      ]);
      prisma.quotation.update.mockResolvedValue({
        ...mockQuotation,
        totalValue: 8000,
      });
      prisma.quotationPayment.update.mockResolvedValue({});

      await service.recalculateQuotationTotalValue(mockQuotationId);

      expect(prisma.quotation.update).toHaveBeenCalled();
    });
  });
});

describe('compositionMeasure (a medida da composição do item)', () => {
  it('no produto de um item, as peças da linha já são o total', () => {
    expect(
      compositionMeasure(1, [{ quantity: 4, width: 1000, height: 500 }]),
    ).toEqual({ quantity: 4, width: 1000, height: 500 });
  });

  it('no produto de vários itens, as peças da linha são por unidade do produto', () => {
    expect(
      compositionMeasure(2, [
        { quantity: 3, width: 1000, height: 500 },
        { quantity: 1 },
      ]),
    ).toEqual({ quantity: 6, width: 1000, height: 500 });
  });

  it('sem quantidade na linha, vale a do produto', () => {
    expect(compositionMeasure(2, [{ width: 900, height: 1200 }])).toEqual({
      quantity: 2,
      width: 900,
      height: 1200,
    });
  });
});
