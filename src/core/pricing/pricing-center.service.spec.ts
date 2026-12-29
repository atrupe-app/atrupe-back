import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PricingCenterService } from './pricing-center.service';
import {
  SUGGESTED_IS_COST,
  marginAfterChargesOf,
  markupOf,
  profitFits,
} from './pricing-math';

// Os parâmetros do contrato: 6 % + 3 % + 1,5 % de encargos e 30 % de lucro
const PARAMS = {
  taxation: 60,
  commission: 30,
  financialCost: 15,
  desiredMargin: 300,
};

describe('precificação: as contas', () => {
  it('markup pelo método divisor (contrato: 1,68)', () => {
    expect(markupOf(PARAMS)).toBe(1.68);
    expect(markupOf({ ...PARAMS, desiredMargin: 895 })).toBeNull();
  });

  it('a margem desconta os encargos (PR-2)', () => {
    // Mão de obra do contrato: hora a 60,00 com custo de 16,49
    expect(marginAfterChargesOf(6000, 1649, PARAMS)).toBe(62);
    expect(marginAfterChargesOf(null, 1649, PARAMS)).toBeNull();
  });

  it('o lucro cabe no preço só abaixo de 100 % com os encargos', () => {
    expect(profitFits(PARAMS, 894)).toBe(true);
    expect(profitFits(PARAMS, 895)).toBe(false);
  });
});

describe('PricingCenterService: gravar o preço', () => {
  let prisma: any;
  let audit: any;
  let service: PricingCenterService;

  // Um setor produtivo com custo-hora e outro sem horas
  const snapshot = {
    referenceMonth: '2026-09',
    today: new Date('2026-10-13T12:00:00Z'),
    sectorById: new Map([
      [
        'impressao',
        { hourSale: null, hourSaleRule: 'FIXED', hourSaleProfit: null },
      ],
      [
        'producao',
        { hourSale: 6000, hourSaleRule: 'FIXED', hourSaleProfit: null },
      ],
    ]),
    labor: [
      { id: 'impressao', name: 'Impressão', costPerHour: 1250 },
      { id: 'producao', name: 'Produção', costPerHour: null },
    ],
    allocations: [],
    assets: [],
  };

  beforeEach(() => {
    prisma = {
      companySector: { update: jest.fn() },
      assetSetup: { update: jest.fn() },
      assetGroup: {
        update: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    audit = { record: jest.fn() };
    service = new PricingCenterService(
      prisma,
      { parametersOf: jest.fn().mockResolvedValue(PARAMS) } as any,
      { load: jest.fn().mockResolvedValue(snapshot) } as any,
      {} as any,
      audit,
    );
  });

  const refuses = (promise: Promise<unknown>, message: string) =>
    expect(promise).rejects.toThrow(new BadRequestException(message));

  it('material e produto têm o preço no cadastro deles', async () => {
    await refuses(
      service.updateItem('c', null, 'mat:x', {
        group: 'materials',
        rule: 'FIXED',
        price: 1,
      }),
      'O preço do material é gravado no cadastro do material',
    );
    await refuses(
      service.updateItem('c', null, 'p', {
        group: 'products',
        rule: 'FIXED',
        price: 1,
      }),
      'O preço do produto é definido no cadastro do produto',
    );
  });

  it('item de fora responde 404; sem custo, recusa', async () => {
    await expect(
      service.updateItem('c', null, 'outro', {
        group: 'labor',
        rule: 'FIXED',
        price: 1,
      }),
    ).rejects.toThrow(new NotFoundException('Item não encontrado'));
    await refuses(
      service.updateItem('c', null, 'producao', {
        group: 'labor',
        rule: 'FIXED',
        price: 7000,
      }),
      'Este item ainda não tem custo calculado.',
    );
  });

  it('fixo exige preço; variável calcula pelo lucro e confere o enviado', async () => {
    await refuses(
      service.updateItem('c', null, 'impressao', {
        group: 'labor',
        rule: 'FIXED',
      }),
      'Informe o preço',
    );
    await refuses(
      service.updateItem('c', null, 'impressao', {
        group: 'labor',
        rule: 'VARIABLE',
        profit: 900,
      }),
      'O lucro e os encargos passam de 100% do preço',
    );
    // 12,50 ÷ (1 − 0,105 − 0,30) = 21,01
    await refuses(
      service.updateItem('c', null, 'impressao', {
        group: 'labor',
        rule: 'VARIABLE',
        profit: 300,
        price: 2000,
      }),
      'O preço mudou; abra o item de novo',
    );
    await service.updateItem('c', 'u', 'impressao', {
      group: 'labor',
      rule: 'VARIABLE',
      profit: 300,
      price: 2101,
    });
    expect(prisma.companySector.update).toHaveBeenCalledWith({
      where: { id: 'impressao' },
      data: { hourSale: 2101, hourSaleRule: 'VARIABLE', hourSaleProfit: 300 },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        entity: 'PRICING_ITEM',
        entityId: 'impressao',
      }),
    );
  });

  it('a soma dos parâmetros fica abaixo de 100 %', async () => {
    await refuses(
      service.updateParameters('c', null, { ...PARAMS, desiredMargin: 895 }),
      'A soma dos parâmetros precisa ficar abaixo de 100%',
    );
  });

  // Sem configuração produtiva ela sumia da lista sem aviso (29/12/2026)
  it('a máquina sem configuração aparece como "falta configurar"', async () => {
    const row = (over: Record<string, unknown>) => ({
      row: {
        id: 'x',
        name: 'Roland',
        kind: 'MACHINES',
        detailed: true,
        unit: 'M2',
        groupId: null,
        setups: [],
        sector: { name: 'Impressão' },
        ...over,
      },
    });
    (service as any).snapshots = {
      machineLines: jest.fn().mockResolvedValue([]),
      load: jest.fn().mockResolvedValue({
        ...snapshot,
        assets: [
          row({ id: 'sem' }),
          row({ id: 'com', setups: [{ id: 's' }] }),
          row({ id: 'movel', kind: 'FURNITURE', detailed: false }),
          row({ id: 'carro', kind: 'VEHICLES' }),
          // Grupo sem nenhuma configuração: a linha do grupo já aparece
          row({ id: 'g1', groupId: 'vazio' }),
          row({ id: 'g2', groupId: 'misto' }),
          row({ id: 'g3', groupId: 'misto', setups: [{ id: 't' }] }),
        ],
      }),
    };
    const { data } = await service.items('c', { group: 'machines' });

    expect(data.map((item) => item.id)).toEqual(['asset:sem', 'asset:g2']);
    expect(data[0]).toMatchObject({
      name: 'Roland',
      sector: 'Impressão',
      unit: 'm²',
      cost: null,
      status: 'NO_COST',
      needsSetup: true,
    });
    await refuses(
      service.updateItem('c', null, 'asset:sem', {
        group: 'machines',
        rule: 'FIXED',
        price: 100,
      }),
      'Este item ainda não tem custo calculado.',
    );
  });

  describe('aplicar o preço sugerido (CP-7)', () => {
    it('sem impostos nem margem, o sugerido é o custo e fica de fora', async () => {
      (service as any).parameters.parametersOf.mockResolvedValue({
        taxation: 0,
        commission: 0,
        financialCost: 0,
        desiredMargin: 0,
      });
      const result = await service.applySuggested('c', 'u', {
        group: 'labor',
        ids: ['impressao'],
        confirmed: true,
      });
      expect(result.applied).toBe(0);
      expect(result.items[0].skipped).toBe(SUGGESTED_IS_COST);
      expect(prisma.companySector.update).not.toHaveBeenCalled();
    });

    it('a prévia não grava; item sem custo fica de fora com o motivo', async () => {
      const result = await service.applySuggested('c', 'u', {
        group: 'labor',
        ids: ['impressao', 'producao', 'outro'],
      });
      expect(result.applied).toBe(0);
      expect(
        result.items.map((item) => [
          item.id,
          item.suggestedPrice,
          item.skipped,
        ]),
      ).toEqual([
        // 12,50 × 1,68
        ['impressao', 2100, undefined],
        ['producao', null, 'Este item ainda não tem custo calculado.'],
        ['outro', null, 'Item não encontrado'],
      ]);
      expect(prisma.companySector.update).not.toHaveBeenCalled();
    });

    it('confirmado, grava como preço variável pelo lucro da empresa', async () => {
      const result = await service.applySuggested('c', 'u', {
        group: 'labor',
        ids: ['impressao'],
        confirmed: true,
      });
      expect(result.applied).toBe(1);
      expect(prisma.companySector.update).toHaveBeenCalledWith({
        where: { id: 'impressao' },
        data: { hourSale: 2100, hourSaleRule: 'VARIABLE', hourSaleProfit: 300 },
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          entity: 'PRICING_ITEM',
          action: 'APPLY_SUGGESTED',
        }),
      );
    });

    it('material: preço variável gravado como no cadastro dele', async () => {
      prisma.$transaction = jest.fn();
      prisma.material = {
        update: jest.fn(),
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'lona',
            code: null,
            name: 'Lona',
            unit: 'SQUARE_METER',
            priceRule: 'FIXED',
            cost: 1000,
            price: null,
            desiredMargin: null,
            costUpdatedAt: null,
            sector: null,
            variations: [],
          },
          {
            id: 'vinil',
            code: null,
            name: 'Vinil',
            unit: 'SQUARE_METER',
            priceRule: 'FIXED',
            cost: null,
            price: null,
            desiredMargin: null,
            costUpdatedAt: null,
            sector: null,
            variations: [
              {
                id: 'branco',
                brand: '3M',
                color: 'Branco',
                cost: 2000,
                price: 2500,
                desiredMargin: null,
                costUpdatedAt: null,
              },
            ],
          },
        ]),
      };
      prisma.materialVariation = { update: jest.fn() };
      (service as any).parameters.chargesOf = jest
        .fn()
        .mockResolvedValue({ taxation: 60, commission: 30, financialCost: 15 });

      const result = await service.applySuggested('c', 'u', {
        group: 'materials',
        ids: ['mat:lona', 'mat:vinil:branco'],
        confirmed: true,
      });
      // 10,00 ÷ (1 − 0,105 − 0,30) = 16,81
      expect(result.items.map((item) => item.suggestedPrice)).toEqual([
        1681, 3361,
      ]);
      expect(result.applied).toBe(2);
      expect(prisma.material.update).toHaveBeenCalledWith({
        where: { id: 'lona' },
        data: { priceRule: 'VARIABLE', price: 1681, desiredMargin: 300 },
      });
      expect(prisma.materialVariation.update).toHaveBeenCalledWith({
        where: { id: 'branco' },
        data: { price: 3361, desiredMargin: 300 },
      });
      expect(prisma.material.update).toHaveBeenCalledWith({
        where: { id: 'vinil' },
        data: { priceRule: 'VARIABLE' },
      });
    });
  });
});
