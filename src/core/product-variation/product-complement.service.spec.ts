import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  COMPLEMENT_NOT_FOUND,
  COMPLEMENT_OF_COMPLEMENT,
  FORMAT_REPEATED,
  NOT_A_COMPLEMENT,
  ProductComplementService,
} from './product-complement.service';

// O que é oferecido: cadastro de venda ativo e, quando há processo, ativo
const OFFERED = {
  isActive: true,
  OR: [{ complementProcess: null }, { complementProcess: { isActive: true } }],
};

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
    complementOf: [],
    _count: { priceTiers: 0, formatPrices: 0, complementOf: 2 },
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

  it('diz se algum produto de gráfica oferece o complemento (preço por tamanho, 29/12/2026)', async () => {
    prisma.product.findMany.mockResolvedValue([
      row('a'),
      row('b', { complementOf: [{ id: 'l-1' }] }),
    ]);
    const { data } = await service.all('c-1');
    expect(data.map((item) => item.inPrintProduct)).toEqual([false, true]);
    expect(
      prisma.product.findMany.mock.calls[0][0].select.complementOf.where,
    ).toEqual({ product: { structure: { in: ['SHEET', 'OFFSET'] } } });
  });

  it('grava a lista na ordem e tira o que não veio', async () => {
    await service.replace('c-1', 'p-1', ['b', 'a']);
    // Só sai o que a tela mostra: o vínculo do inativo fica guardado
    expect(prisma.productComplement.deleteMany).toHaveBeenCalledWith({
      where: {
        productId: 'p-1',
        complementId: { notIn: ['b', 'a'] },
        complement: OFFERED,
      },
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

  describe('processo inativo e preço pela composição (30/12/2026)', () => {
    it('o processo inativo sai da lista do produto e da escolha', async () => {
      await service.list('c-1', 'p-1');
      expect(prisma.productComplement.findMany.mock.calls[0][0].where).toEqual({
        productId: 'p-1',
        complement: { companyId: 'c-1', ...OFFERED },
      });
      await service.all('c-1');
      expect(prisma.product.findMany.mock.calls[0][0].where).toEqual({
        companyId: 'c-1',
        isComplement: true,
        ...OFFERED,
      });
    });

    it('lido por outro caminho, o cadastro de venda do processo inativo conta como inativo', async () => {
      prisma.product.findMany.mockResolvedValue([
        row('a', {
          complementProcess: {
            isActive: false,
            closedPrice: null,
            complementApprovedAt: new Date(),
          },
        }),
      ]);
      const { data } = await service.all('c-1');
      expect(data[0]).toMatchObject({ isActive: false, byComposition: false });
    });

    it('diz quando o preço sai da composição: processo ativo e marcado', async () => {
      const process = (complementApprovedAt: Date | null) => ({
        complementProcess: {
          isActive: true,
          closedPrice: null,
          complementApprovedAt,
        },
      });
      prisma.product.findMany.mockResolvedValue([
        row('a', process(new Date())),
        row('b', process(null)),
        // No LITE não há processo por trás: vale o tabelado
        row('c'),
      ]);
      const { data } = await service.all('c-1');
      expect(data.map((item) => item.byComposition)).toEqual([
        true,
        false,
        false,
      ]);
      expect(data.map((item) => item.isActive)).toEqual([true, true, true]);
    });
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

  // Preço do complemento por tamanho da folha (Maicol, 23/12/2026)
  describe('preço por tamanho da folha', () => {
    beforeEach(() => {
      prisma.product.findFirst.mockResolvedValue({
        id: 'a',
        name: 'Plastificação fina',
        _count: { priceTiers: 1 },
      });
      prisma.material = {
        findMany: jest.fn().mockResolvedValue([
          { sheetFormat: 'CUSTOM', sheetWidth: 480, sheetHeight: 330 },
          { sheetFormat: 'A3', sheetWidth: 297, sheetHeight: 420 },
          { sheetFormat: 'A4', sheetWidth: 210, sheetHeight: 297 },
          { sheetFormat: 'A4', sheetWidth: 210, sheetHeight: 297 },
          { sheetFormat: null, sheetWidth: null, sheetHeight: null },
        ]),
      };
      prisma.productFormatPrice = {
        findMany: jest
          .fn()
          .mockResolvedValue([{ format: 'A4', unitPrice: 1000 }]),
        deleteMany: jest.fn().mockResolvedValue({}),
        createMany: jest.fn().mockResolvedValue({}),
      };
      prisma.productPriceTier = { deleteMany: jest.fn().mockResolvedValue({}) };
    });

    it('lista os tamanhos dos papéis da empresa, um de cada, com o preço', async () => {
      const { data } = await service.formatPrices('c-1', 'a');
      expect(data.rows).toEqual([
        { format: 'A4', label: 'A4', unitPrice: 1000 },
        { format: 'A3', label: 'A3', unitPrice: null },
        { format: '330x480', label: '33 × 48 cm', unitPrice: null },
      ]);
      expect(data.hasTiers).toBe(true);
      expect(prisma.product.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'a', companyId: 'c-1', isComplement: true },
        }),
      );
    });

    it('o tamanho com preço continua na lista sem o papel no cadastro', async () => {
      prisma.material.findMany.mockResolvedValue([]);
      const { data } = await service.formatPrices('c-1', 'a');
      expect(data.rows.map((item) => item.format)).toEqual(['A4']);
    });

    it('grava só os tamanhos com preço e tira a faixa de quantidade', async () => {
      await service.saveFormatPrices('c-1', 'a', [
        { format: 'A4', unitPrice: 1000 },
        { format: 'A3', unitPrice: 1500 },
        { format: '330x480', unitPrice: null },
      ]);
      expect(prisma.productFormatPrice.deleteMany).toHaveBeenCalledWith({
        where: { productId: 'a' },
      });
      expect(prisma.productFormatPrice.createMany).toHaveBeenCalledWith({
        data: [
          { productId: 'a', format: 'A4', unitPrice: 1000 },
          { productId: 'a', format: 'A3', unitPrice: 1500 },
        ],
      });
      expect(prisma.productPriceTier.deleteMany).toHaveBeenCalledWith({
        where: { productId: 'a' },
      });
    });

    it('tabela vazia apaga os preços e deixa a faixa de quantidade', async () => {
      await service.saveFormatPrices('c-1', 'a', [
        { format: 'A4', unitPrice: null },
      ]);
      expect(prisma.productFormatPrice.deleteMany).toHaveBeenCalled();
      expect(prisma.productFormatPrice.createMany).not.toHaveBeenCalled();
      expect(prisma.productPriceTier.deleteMany).not.toHaveBeenCalled();
    });

    it('recusa o tamanho repetido e o que não é complemento', async () => {
      await expect(
        service.saveFormatPrices('c-1', 'a', [
          { format: 'A4', unitPrice: 1 },
          { format: 'A4', unitPrice: 2 },
        ]),
      ).rejects.toThrow(new BadRequestException(FORMAT_REPEATED));
      prisma.product.findFirst.mockResolvedValue(null);
      await expect(service.formatPrices('c-1', 'x')).rejects.toThrow(
        new NotFoundException(COMPLEMENT_NOT_FOUND),
      );
    });
  });
});
