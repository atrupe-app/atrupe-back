import { Logger, BadRequestException, NotFoundException } from '@nestjs/common';
import {
  APPROVED_WITH_STOCK,
  QuotationLinesService,
} from './quotation-lines.service';

/**
 * As linhas dentro do item (ORC-5): preço de cada tipo, a medida que a linha
 * usa, o dinheiro só para quem vê valores (ORC-7) e o valor do item com as
 * linhas por fora do desconto.
 */
describe('QuotationLinesService', () => {
  const quotationId = 'q-1';
  const itemId = 'i-1';

  const itemRow = (status = 'OPEN') => ({
    id: itemId,
    quantity: 2,
    items: [{ width: 900, height: 1200 }],
    quotation: { status, companyId: 'c-1', subCompanyId: null },
  });

  let prisma: any;
  let processes: { lineQuote: jest.Mock };
  let productSale: { itemComposition: jest.Mock; saleForm: jest.Mock };
  let settings: { outsourcedMarkupOf: jest.Mock };
  let plan: { hasFeature: jest.Mock };
  let service: QuotationLinesService;

  beforeEach(() => {
    prisma = {
      quotationProduct: {
        findFirst: jest.fn().mockResolvedValue(itemRow()),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: itemId,
          quotationId,
          totalValue: 10000,
          discount: 1000,
          discountType: 'VALUE',
          addition: 500,
        }),
        findMany: jest.fn().mockResolvedValue([{ finalValue: 14500 }]),
        update: jest.fn(),
      },
      quotationItemLine: {
        create: jest.fn(({ data }) => ({ id: 'l-1', ...data })),
        aggregate: jest.fn().mockResolvedValue({ _sum: { price: 5000 } }),
        findFirst: jest.fn(),
        delete: jest.fn(),
      },
      quotation: { update: jest.fn() },
      quotationPayment: { update: jest.fn() },
      process: {
        findFirst: jest.fn().mockResolvedValue({ afterBase: 'INHERIT' }),
      },
      product: { findFirst: jest.fn() },
      supplier: { findFirst: jest.fn() },
      // O setor da venda do terceirizado avulso (01/01/2027)
      companySector: { findFirst: jest.fn() },
    };
    processes = {
      lineQuote: jest.fn().mockResolvedValue({
        name: 'Laminação',
        sector: 'Acabamento',
        followsBaseDefault: true,
        instructions: [],
        price: 2160,
        cost: 1080,
        resolved: [{ resource: 'Filme', cost: 1080 }],
      }),
    };
    productSale = {
      itemComposition: jest.fn(),
      saleForm: jest.fn().mockResolvedValue(null),
    };
    settings = { outsourcedMarkupOf: jest.fn().mockResolvedValue(45) };
    plan = { hasFeature: jest.fn().mockResolvedValue(false) };
    service = new QuotationLinesService(
      prisma,
      processes as any,
      productSale as any,
      settings as any,
      plan as any,
      { syncItem: jest.fn().mockResolvedValue(undefined) } as any,
    );
  });

  it('o processo que acompanha a base usa a medida do item', async () => {
    const preview = await service.preview(
      quotationId,
      itemId,
      { kind: 'PROCESS', processId: 'p-1' } as any,
      true,
    );
    expect(processes.lineQuote).toHaveBeenCalledWith(
      'c-1',
      'p-1',
      { quantity: 2, width: 900, height: 1200 },
      [],
      true,
      // A escolha do vendedor nas linhas "Escolha de um"; aqui, nenhuma
      { choices: undefined },
    );
    expect(preview).toMatchObject({
      price: 2160,
      tags: ['2 un', '0,9 × 1,2 m'],
      followsBaseDefault: true,
    });
  });

  it('sem a permissão de valores, a prévia sai sem dinheiro (ORC-7)', async () => {
    const preview = await service.preview(
      quotationId,
      itemId,
      { kind: 'LOOSE', description: 'Letra caixa', cost: 20000 } as any,
      false,
    );
    expect(preview).toEqual({
      tags: ['terceirizado'],
      followsBaseDefault: null,
      instructions: [],
      // As listas de escolha do processo não são dinheiro: ficam
      choices: [],
    });
  });

  it('medida própria sem largura e altura é recusada', async () => {
    await expect(
      service.preview(
        quotationId,
        itemId,
        { kind: 'PROCESS', processId: 'p-1', followsBase: false } as any,
        true,
      ),
    ).rejects.toThrow(new BadRequestException('Informe a medida da linha'));
  });

  it('a parte por área cobra o preço do m² na medida', async () => {
    prisma.product.findFirst.mockResolvedValue({
      id: 'pr-1',
      name: 'Placa PS',
      companyId: 'c-1',
      isActive: true,
      sector: { name: 'Corte' },
      minQuantity: null,
      items: [{ unitKind: 'AREA', unitCost: 0.0045 }],
      variations: [],
      priceTiers: [],
      assemblies: [],
    });
    const preview = await service.preview(
      quotationId,
      itemId,
      {
        kind: 'PART',
        productId: 'pr-1',
        followsBase: false,
        measure: { quantity: 1, width: 2000, height: 1000 },
      } as any,
      true,
    );
    expect(preview.price).toBe(9000);
  });

  // O acabamento do LITE: um produto dentro do item (Maicol, 15/12/2026)
  const finishing = (over: Record<string, unknown> = {}) => ({
    id: 'pr-2',
    name: 'Laminação',
    companyId: 'c-1',
    isActive: true,
    sector: { name: 'Acabamento' },
    minQuantity: null,
    items: [{ unitKind: 'UNITY', unitCost: 50 }],
    variations: [],
    priceTiers: [],
    assemblies: [],
    ...over,
  });

  it('a quantidade que a linha acompanha é a vendida: a da linha do item', async () => {
    // 500 cartões: a quantidade fica na linha do item, e o item vale 1
    prisma.quotationProduct.findFirst.mockResolvedValue({
      ...itemRow(),
      quantity: 1,
      items: [{ width: 90, height: 50, quantity: 500 }],
    });
    prisma.product.findFirst.mockResolvedValue(
      finishing({ priceTiers: [{ from: 500, unitPrice: 30 }] }),
    );
    const preview = await service.preview(
      quotationId,
      itemId,
      { kind: 'PART', productId: 'pr-2', followsBase: true } as any,
      true,
    );
    expect(preview).toMatchObject({
      price: 15000,
      tags: ['500 un'],
      detail: { tierFrom: 500 },
    });
    // No produto de várias linhas, a da primeira × a do item
    prisma.quotationProduct.findFirst.mockResolvedValue({
      ...itemRow(),
      quantity: 3,
      items: [
        { width: 90, height: 50, quantity: 2 },
        { width: null, height: null, quantity: 1 },
      ],
    });
    const multi = await service.preview(
      quotationId,
      itemId,
      { kind: 'PART', productId: 'pr-2', followsBase: true } as any,
      true,
    );
    expect(multi.tags).toEqual(['6 un']);
  });

  it('o acabamento por unidade acompanha a quantidade do item', async () => {
    prisma.product.findFirst.mockResolvedValue(finishing());
    await service.add(
      quotationId,
      itemId,
      { kind: 'PART', productId: 'pr-2', followsBase: true } as any,
      true,
    );
    expect(prisma.quotationItemLine.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: 'Laminação',
          sector: 'Acabamento',
          followsBase: true,
          measure: { quantity: 2, width: 0, height: 0 },
          tags: ['2 un'],
          price: 100,
          variationId: null,
        }),
      }),
    );
  });

  // O processo por metro linear que conta o contorno do item (30/12/2026).
  // O item do teste tem 0,90 × 1,20 m e 2 peças: 0,90 m de largura e 4,20 m
  // de perímetro por peça
  describe('o metro linear pelo perímetro do item', () => {
    const hem = (lengthBy: 'WIDTH' | 'PERIMETER') =>
      finishing({
        id: 'pr-3',
        name: 'Bainha',
        // R$ 5,00 por metro: centavos por mm
        items: [{ unitKind: 'LENGTH', unitCost: 0.5 }],
        complementLengthBy: lengthBy,
      });

    it('pela largura, cobra a largura do item', async () => {
      prisma.product.findFirst.mockResolvedValue(hem('WIDTH'));
      const preview = await service.preview(
        quotationId,
        itemId,
        { kind: 'PART', productId: 'pr-3', followsBase: true } as any,
        true,
      );
      // 0,90 m × 2 peças × R$ 5,00
      expect(preview).toMatchObject({ price: 900, tags: ['2 un', '0,9 m'] });
    });

    it('pelo perímetro, cobra o contorno e a linha diz que é perímetro', async () => {
      prisma.product.findFirst.mockResolvedValue(hem('PERIMETER'));
      const preview = await service.preview(
        quotationId,
        itemId,
        { kind: 'PART', productId: 'pr-3', followsBase: true } as any,
        true,
      );
      // 4,20 m × 2 peças × R$ 5,00
      expect(preview).toMatchObject({
        price: 4200,
        tags: ['2 un', '4,2 m de perímetro'],
      });
      // A linha guarda o contorno como o comprimento dela
      await service.add(
        quotationId,
        itemId,
        { kind: 'PART', productId: 'pr-3', followsBase: true } as any,
        true,
      );
      expect(prisma.quotationItemLine.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            followsBase: true,
            measure: { quantity: 2, width: 4200, height: 0 },
            tags: ['2 un', '4,2 m de perímetro'],
            price: 4200,
          }),
        }),
      );
    });

    it('com a medida informada na venda, vale o comprimento digitado', async () => {
      prisma.product.findFirst.mockResolvedValue(hem('PERIMETER'));
      const preview = await service.preview(
        quotationId,
        itemId,
        {
          kind: 'PART',
          productId: 'pr-3',
          followsBase: false,
          measure: { quantity: 1, width: 2000, height: 0 },
        } as any,
        true,
      );
      expect(preview).toMatchObject({ price: 1000, tags: ['1 un', '2 m'] });
    });
  });

  // Custo e preço são coisas separadas (Maicol, 30/12/2026): a composição do
  // processo dá o custo sempre; o preço vem dela só quando ele cobra por ela
  describe('o processo do complemento no PRO', () => {
    const withProcess = (approved: boolean) =>
      finishing({
        complementProcess: {
          id: 'p-9',
          isActive: true,
          complementApprovedAt: approved ? new Date() : null,
          closedPrice: null,
        },
      });
    const dto = { kind: 'PART', productId: 'pr-2', followsBase: true } as any;

    it('pelo preço tabelado: o preço é o do cadastro e o custo vem da composição', async () => {
      prisma.product.findFirst.mockResolvedValue(withProcess(false));
      await service.add(quotationId, itemId, dto, true);

      expect(processes.lineQuote).toHaveBeenCalledWith(
        'c-1',
        'p-9',
        { quantity: 2, width: 900, height: 1200 },
        [],
        true,
        { tolerant: true },
      );
      expect(prisma.quotationItemLine.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            price: 100,
            cost: 1080,
            resolved: [{ resource: 'Filme', cost: 1080 }],
          }),
        }),
      );
    });

    it('pela composição: o preço e o custo vêm dela, e linha sem recurso continua erro', async () => {
      prisma.product.findFirst.mockResolvedValue(withProcess(true));
      await service.add(quotationId, itemId, dto, true);

      expect(processes.lineQuote).toHaveBeenCalledWith(
        'c-1',
        'p-9',
        { quantity: 2, width: 900, height: 1200 },
        [],
        true,
        { tolerant: false },
      );
      expect(prisma.quotationItemLine.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ price: 2160, cost: 1080 }),
        }),
      );
    });

    it('a escolha do vendedor vai para a conta do processo e aparece na linha (30/12/2026)', async () => {
      prisma.product.findFirst.mockResolvedValue(withProcess(true));
      processes.lineQuote.mockResolvedValueOnce({
        price: 3434,
        cost: 1700,
        resolved: [{ lineId: 'l-1', resourceId: 'material:ps2' }],
        instructions: [],
        choices: [
          {
            lineId: 'l-1',
            name: 'Chapa',
            selectedId: 'o-2',
            options: [
              { id: 'o-1', name: 'PS 1 mm' },
              { id: 'o-2', name: 'PS 2 mm' },
            ],
          },
        ],
      });
      const choices = [{ lineId: 'l-1', optionId: 'o-2' }];

      await service.add(quotationId, itemId, { ...dto, choices }, true);

      expect(processes.lineQuote).toHaveBeenCalledWith(
        'c-1',
        'p-9',
        { quantity: 2, width: 900, height: 1200 },
        [],
        true,
        { tolerant: false, choices },
      );
      expect(prisma.quotationItemLine.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            price: 3434,
            tags: expect.arrayContaining(['PS 2 mm']),
          }),
        }),
      );
    });

    it('a linha que substitui outra (edição da quantidade) mantém a escolha da antiga', async () => {
      prisma.product.findFirst.mockResolvedValue(withProcess(true));
      prisma.quotationItemLine.findFirst = jest.fn().mockResolvedValue({
        resolved: [
          { lineId: 'l-1', resourceId: 'material:ps2' },
          // Linha sem recurso gravado não vira escolha
          { lineId: 'l-2', resourceId: null },
        ],
      });

      await service.add(
        quotationId,
        itemId,
        { ...dto, replaces: 'linha-antiga' },
        true,
      );

      expect(prisma.quotationItemLine.findFirst).toHaveBeenCalledWith({
        where: { id: 'linha-antiga', quotationProductId: itemId },
        select: { resolved: true, productId: true, variationId: true },
      });
      expect(processes.lineQuote).toHaveBeenCalledWith(
        'c-1',
        'p-9',
        { quantity: 2, width: 900, height: 1200 },
        [],
        true,
        {
          tolerant: false,
          choices: [{ lineId: 'l-1', resourceId: 'material:ps2' }],
        },
      );
    });

    it('a linha lançada é refeita no lugar dela, com o material novo (02/01/2027)', async () => {
      prisma.product.findFirst.mockResolvedValue(withProcess(true));
      prisma.quotationItemLine.findFirst = jest.fn().mockResolvedValue({
        id: 'l-9',
        kind: 'PART',
        processId: null,
        productId: 'pr-2',
        variationId: null,
        resolved: [{ lineId: 'l-1', resourceId: 'material:ps1' }],
      });
      prisma.quotationItemLine.update = jest.fn(({ data }) => data);
      const choices = [{ lineId: 'l-1', optionId: 'o-2' }];

      await service.update(
        quotationId,
        itemId,
        'l-9',
        // O produto é o da linha, qualquer que seja o enviado
        { ...dto, productId: 'outro', choices },
        true,
      );

      expect(prisma.product.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 'pr-2' }),
        }),
      );
      expect(processes.lineQuote).toHaveBeenCalledWith(
        'c-1',
        'p-9',
        { quantity: 2, width: 900, height: 1200 },
        [],
        true,
        { tolerant: false, choices },
      );
      expect(prisma.quotationItemLine.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'l-9' },
          data: expect.objectContaining({ price: 2160, cost: 1080 }),
        }),
      );
      expect(prisma.quotationItemLine.create).not.toHaveBeenCalled();
    });

    it('o terceirizado não se altera por esta rota', async () => {
      prisma.quotationItemLine.findFirst = jest.fn().mockResolvedValue({
        id: 'l-3',
        kind: 'LOOSE',
        processId: null,
        productId: null,
      });
      await expect(
        service.update(
          quotationId,
          itemId,
          'l-3',
          { kind: 'LOOSE', description: 'Letra caixa', cost: 1000 } as any,
          true,
        ),
      ).rejects.toThrow('O terceirizado não se altera por aqui');
    });

    it('a linha de outro item não é alterada', async () => {
      prisma.quotationItemLine.findFirst = jest.fn().mockResolvedValue(null);
      await expect(
        service.update(quotationId, itemId, 'l-x', dto, true),
      ).rejects.toThrow('Linha não encontrada');
    });

    it('a prévia devolve as listas de escolha do processo', async () => {
      prisma.product.findFirst.mockResolvedValue(withProcess(true));
      const lista = [
        {
          lineId: 'l-1',
          name: 'Chapa',
          selectedId: 'o-1',
          options: [
            { id: 'o-1', name: 'PS 1 mm' },
            { id: 'o-2', name: 'PS 2 mm' },
          ],
        },
      ];
      processes.lineQuote.mockResolvedValueOnce({
        price: 1977,
        cost: 900,
        resolved: [],
        instructions: [],
        choices: lista,
      });

      const preview = await service.preview(quotationId, itemId, dto, true);

      expect(preview).toMatchObject({ price: 1977, choices: lista });
    });

    it('o processo inativo não entra em linha nova (PAD-7, 30/12/2026)', async () => {
      prisma.product.findFirst.mockResolvedValue(
        finishing({
          complementProcess: {
            id: 'p-9',
            isActive: false,
            complementApprovedAt: null,
            closedPrice: null,
          },
        }),
      );

      await expect(service.add(quotationId, itemId, dto, true)).rejects.toThrow(
        'Este processo está inativo e não entra no orçamento',
      );
      expect(prisma.quotationItemLine.create).not.toHaveBeenCalled();
    });

    it('a composição que não fecha a conta não derruba a venda pelo preço tabelado', async () => {
      prisma.product.findFirst.mockResolvedValue(withProcess(false));
      processes.lineQuote.mockRejectedValueOnce(new Error('inativo'));
      jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      await service.add(quotationId, itemId, dto, true);

      expect(prisma.quotationItemLine.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ price: 100, cost: 0 }),
        }),
      );
    });
  });

  it('o acabamento com variação grava a variação e explica o preço', async () => {
    prisma.product.findFirst.mockResolvedValue(
      finishing({
        minQuantity: 10,
        variations: [
          { id: 'v-1', name: 'Fosca', unitPrice: 80, priceTiers: [] },
        ],
      }),
    );
    const dto = {
      kind: 'PART',
      productId: 'pr-2',
      variationId: 'v-1',
      followsBase: true,
    } as any;
    const preview = await service.preview(quotationId, itemId, dto, true);
    expect(preview).toMatchObject({
      price: 800,
      detail: { unitKind: 'UNITY', unitPrice: 80, tierFrom: null, minimum: 10 },
    });
    // Sem a permissão de valores, o preço por unidade também não sai
    const hidden = await service.preview(quotationId, itemId, dto, false);
    expect(hidden).not.toHaveProperty('price');
    expect(hidden.detail).toEqual({
      unitKind: 'UNITY',
      tierFrom: null,
      minimum: 10,
    });
    await expect(
      service.preview(
        quotationId,
        itemId,
        { kind: 'PART', productId: 'pr-2' } as any,
        true,
      ),
    ).rejects.toThrow(
      new BadRequestException('Escolha a variação de Laminação'),
    );
  });

  it('o acabamento de preço zero entra no item', async () => {
    prisma.product.findFirst.mockResolvedValue(
      finishing({ items: [{ unitKind: 'UNITY', unitCost: 0 }] }),
    );
    const preview = await service.preview(
      quotationId,
      itemId,
      { kind: 'PART', productId: 'pr-2', followsBase: true } as any,
      true,
    );
    expect(preview.price).toBe(0);
  });

  it('a variação de gráfica sem preço não entra dentro do item', async () => {
    prisma.product.findFirst.mockResolvedValue(
      finishing({
        structure: 'SHEET',
        items: [{ unitKind: 'UNITY', unitCost: 0 }],
        variations: [
          { id: 'v-1', name: 'Couché 115 g', unitPrice: null, priceTiers: [] },
          { id: 'v-2', name: 'Couché 150 g', unitPrice: 120, priceTiers: [] },
        ],
      }),
    );
    const line = (variationId: string) =>
      ({
        kind: 'PART',
        productId: 'pr-2',
        variationId,
        followsBase: true,
      }) as any;
    await expect(
      service.preview(quotationId, itemId, line('v-1'), true),
    ).rejects.toThrow(
      new BadRequestException(
        'Esta variação está sem preço e não fica à venda',
      ),
    );
    const priced = await service.preview(
      quotationId,
      itemId,
      line('v-2'),
      true,
    );
    expect(priced.detail).toMatchObject({ unitPrice: 120 });
  });

  it('a quantidade nova do item refaz o acabamento pela faixa', async () => {
    prisma.quotationProduct.findUnique = jest.fn().mockResolvedValue({
      quantity: 500,
      items: [{ width: 90, height: 50 }],
      quotation: { companyId: 'c-1', subCompanyId: null },
      lines: [
        {
          id: 'l-9',
          kind: 'PART',
          processId: null,
          productId: 'pr-2',
          variationId: null,
          measure: { quantity: 100, width: 0, height: 0 },
          fields: null,
          price: 5000,
          cost: 1000,
        },
      ],
    });
    prisma.quotationItemLine.update = jest.fn();
    prisma.product.findFirst.mockResolvedValue(
      finishing({ priceTiers: [{ from: 500, unitPrice: 30 }] }),
    );
    expect(await service.recalculate(itemId)).toBe(1);
    expect(prisma.quotationItemLine.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'l-9' },
        data: expect.objectContaining({
          measure: { quantity: 500, width: 0, height: 0 },
          tags: ['500 un'],
          price: 15000, // 500 × R$ 0,30 da faixa, e não a proporção (25000)
          cost: 5000,
        }),
      }),
    );
  });

  it('a medida nova do item refaz o processo pelo perímetro novo', async () => {
    prisma.quotationProduct.findUnique = jest.fn().mockResolvedValue({
      quantity: 1,
      items: [{ width: 1000, height: 2000 }],
      quotation: { companyId: 'c-1', subCompanyId: null },
      lines: [
        {
          id: 'l-10',
          kind: 'PART',
          processId: null,
          productId: 'pr-3',
          variationId: null,
          measure: { quantity: 1, width: 3000, height: 0 },
          fields: null,
          price: 1500,
          cost: 0,
        },
      ],
    });
    prisma.quotationItemLine.update = jest.fn();
    prisma.product.findFirst.mockResolvedValue(
      finishing({
        id: 'pr-3',
        items: [{ unitKind: 'LENGTH', unitCost: 0.5 }],
        complementLengthBy: 'PERIMETER',
      }),
    );
    expect(await service.recalculate(itemId)).toBe(1);
    expect(prisma.quotationItemLine.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          measure: { quantity: 1, width: 6000, height: 0 },
          tags: ['1 un', '6 m de perímetro'],
          price: 3000, // 6 m × R$ 5,00
        }),
      }),
    );
  });

  it('o terceirizado de quem não vê valores grava o preço sugerido', async () => {
    const res = await service.add(
      quotationId,
      itemId,
      {
        kind: 'LOOSE',
        description: 'Letra caixa',
        supplier: 'Letras & Cia',
        cost: 20000,
        price: 99999,
      } as any,
      false,
    );
    expect(prisma.quotationItemLine.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          price: 29000, // R$ 200 + 45 % sobre o custo (T-5)
          cost: 20000,
          sector: 'Terceirizado · Letras & Cia',
        }),
      }),
    );
    expect(res.line).not.toHaveProperty('price');
    expect(res.item).toEqual({ id: itemId });
  });

  it('o valor do item soma as linhas por fora do desconto', async () => {
    const res = await service.add(
      quotationId,
      itemId,
      { kind: 'PROCESS', processId: 'p-1' } as any,
      true,
    );
    // 100,00 − 10,00 de desconto + 5,00 de acréscimo + 50,00 das linhas
    expect(prisma.quotationProduct.update).toHaveBeenCalledWith({
      where: { id: itemId },
      data: { linesTotal: 5000, finalValue: 14500 },
    });
    expect(res.item).toEqual({ id: itemId, linesTotal: 5000, total: 14500 });
    expect(prisma.quotation.update).toHaveBeenCalledWith({
      where: { id: quotationId },
      data: { totalValue: 14500 },
    });
  });

  it('só com o orçamento em digitação, e só linha do próprio item', async () => {
    prisma.quotationProduct.findFirst.mockResolvedValueOnce(itemRow('CLOSED'));
    await expect(
      service.add(
        quotationId,
        itemId,
        { kind: 'LOOSE', description: 'X', cost: 100 } as any,
        true,
      ),
    ).rejects.toThrow('Só dá para mexer no item com o orçamento em digitação');

    // A O.S. aprovada não se altera, com ou sem estoque (GP-51, 23/11/2026)
    prisma.quotationProduct.findFirst.mockResolvedValueOnce(
      itemRow('APPROVED'),
    );
    await expect(
      service.add(
        quotationId,
        itemId,
        { kind: 'LOOSE', description: 'X', cost: 100 } as any,
        true,
      ),
    ).rejects.toThrow(APPROVED_WITH_STOCK);

    prisma.quotationItemLine.findFirst.mockResolvedValue(null);
    await expect(
      service.remove(quotationId, itemId, 'l-de-outro-item', true),
    ).rejects.toThrow(new NotFoundException('Linha não encontrada'));
    expect(prisma.quotationItemLine.delete).not.toHaveBeenCalled();
  });

  describe('terceirizado avulso (T-6)', () => {
    const outsourced = (status = 'OPEN') => ({
      id: itemId,
      description: 'Instalação',
      quantity: 2,
      quotation: { status, companyId: 'c-1' },
      lines: [
        {
          id: 'l-1',
          supplierId: 's-1',
          supplierName: 'Instala Já',
          price: 58000,
          cost: 40000,
        },
      ],
    });
    const dto = {
      name: ' Instalação da fachada ',
      supplierId: 's-2',
      quantity: 3,
      cost: 10000,
      price: 15000,
    };

    beforeEach(() => {
      prisma.quotation.findUnique = jest
        .fn()
        .mockResolvedValue({ companyId: 'c-1' });
      prisma.quotationProduct.create = jest
        .fn()
        .mockResolvedValue({ id: itemId });
      prisma.quotationItemLine.update = jest.fn();
      prisma.$transaction = jest.fn((ops) => Promise.all(ops));
      prisma.supplier.findFirst.mockResolvedValue({
        id: 's-2',
        name: 'Letras & Cia',
      });
    });

    it('lança com fornecedor, custo e preço na linha avulsa', async () => {
      await service.addOutsourced(quotationId, dto as any, true);
      expect(prisma.quotationProduct.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            origin: 'OUTSOURCED',
            description: 'Instalação da fachada',
            quantity: 3,
            lines: {
              create: expect.objectContaining({
                kind: 'LOOSE',
                tags: ['terceirizado'],
                sector: 'Terceirizado · Letras & Cia',
                price: 45000,
                cost: 30000,
              }),
            },
          }),
        }),
      );
    });

    it('grava o setor da venda escolhido, como no legado (01/01/2027)', async () => {
      prisma.companySector.findFirst.mockResolvedValue({ id: 'setor-1' });

      await service.addOutsourced(
        quotationId,
        { ...dto, sectorId: 'setor-1' } as any,
        true,
      );

      // Só vale um setor da empresa do orçamento
      expect(prisma.companySector.findFirst).toHaveBeenCalledWith({
        where: { id: 'setor-1', companyId: 'c-1' },
        select: { id: true },
      });
      expect(prisma.quotationProduct.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            lines: { create: expect.objectContaining({ sectorId: 'setor-1' }) },
          }),
        }),
      );
    });

    it('recusa o setor que não é da empresa', async () => {
      prisma.companySector.findFirst.mockResolvedValue(null);

      await expect(
        service.addOutsourced(
          quotationId,
          { ...dto, sectorId: 'de-outra-empresa' } as any,
          true,
        ),
      ).rejects.toThrow(new NotFoundException('Setor não encontrado'));
      expect(prisma.quotationProduct.create).not.toHaveBeenCalled();
    });

    it('a janela de editar recebe o setor gravado', async () => {
      const item = outsourced();
      prisma.quotationProduct.findFirst.mockResolvedValue({
        ...item,
        lines: [{ ...item.lines[0], sectorId: 'setor-1' }],
      });

      expect(
        await service.outsourcedOf(quotationId, itemId, true),
      ).toMatchObject({ sectorId: 'setor-1' });
    });

    it('abre para editar com o valor por unidade; o custo só com valores', async () => {
      prisma.quotationProduct.findFirst.mockResolvedValue(outsourced());
      expect(await service.outsourcedOf(quotationId, itemId, true)).toEqual({
        name: 'Instalação',
        supplierId: 's-1',
        supplierName: 'Instala Já',
        quantity: 2,
        cost: 20000,
        price: 29000,
      });
      const seller = await service.outsourcedOf(quotationId, itemId, false);
      expect(seller).not.toHaveProperty('cost');
      expect(seller).not.toHaveProperty('price');
    });

    it('edita o item e a linha juntos', async () => {
      prisma.quotationProduct.findFirst.mockResolvedValue(outsourced());
      await service.updateOutsourced(quotationId, itemId, dto as any, true);
      expect(prisma.quotationProduct.update).toHaveBeenCalledWith({
        where: { id: itemId },
        data: { description: 'Instalação da fachada', quantity: 3 },
      });
      expect(prisma.quotationItemLine.update).toHaveBeenCalledWith({
        where: { id: 'l-1' },
        data: {
          name: 'Instalação da fachada',
          sector: 'Terceirizado · Letras & Cia',
          // Sem setor no pedido, a linha fica sem setor
          sectorId: null,
          supplierId: 's-2',
          supplierName: 'Letras & Cia',
          price: 45000,
          cost: 30000,
        },
      });
    });

    it('quem não vê valores grava o preço sugerido', async () => {
      prisma.quotationProduct.findFirst.mockResolvedValue(outsourced());
      await service.updateOutsourced(quotationId, itemId, dto as any, false);
      expect(prisma.quotationItemLine.update).toHaveBeenCalledWith(
        expect.objectContaining({
          // R$ 100 + 45 % sobre o custo, vezes 3
          data: expect.objectContaining({ price: 43500, cost: 30000 }),
        }),
      );
    });

    it('só edita com o orçamento em digitação, e só o terceirizado', async () => {
      prisma.quotationProduct.findFirst.mockResolvedValueOnce(
        outsourced('APPROVED'),
      );
      await expect(
        service.updateOutsourced(quotationId, itemId, dto as any, true),
      ).rejects.toThrow(
        'Só dá para mexer no item com o orçamento em digitação',
      );

      prisma.quotationProduct.findFirst.mockResolvedValueOnce(null);
      await expect(
        service.updateOutsourced(
          quotationId,
          'item-de-produto',
          dto as any,
          true,
        ),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.quotationItemLine.update).not.toHaveBeenCalled();
    });
  });
});
