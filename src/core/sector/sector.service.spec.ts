import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  Prisma,
  SectorAllocationCriterion,
  SectorNature,
  SectorSaleUnit,
} from '@prisma/client';
import {
  DELIVERY_SECTOR_NAME,
  SECTOR_CONTENTS_UNDECIDED,
  SECTOR_DESTINATION_NOT_FOUND,
  SECTOR_PRODUCT_WITHOUT_GROUP,
  SectorService,
  sectorNameTaken,
} from './sector.service';
import { CreateSectorDto } from './dto/create-sector.dto';
import { UpdateSectorDto } from './dto/update-sector.dto';

/**
 * O setor ganhou de uma vez os campos que três módulos pedem: como vende
 * (composição), a cor (agenda e produção) e a natureza com o rateio (base de
 * custos).
 */
describe('Setor: unidade de venda, cor, natureza e rateio', () => {
  describe('corpo', () => {
    // O mesmo rigor do ValidationPipe global
    const rejected = async (dto: any, body: Record<string, unknown>) =>
      (
        await validate(plainToInstance(dto, body) as object, {
          whitelist: true,
          forbidNonWhitelisted: true,
        })
      ).map((error) => error.property);

    it('a cor é gravada em maiúsculas', () => {
      expect(plainToInstance(UpdateSectorDto, { color: '#1d4ed8' }).color).toBe(
        '#1D4ED8',
      );
    });

    it.each(['azul', '#12345', '1D4ED8', '#1D4ED8FF', '#GGGGGG'])(
      'a cor %p é recusada',
      async (color) => {
        expect(await rejected(UpdateSectorDto, { color })).toEqual(['color']);
      },
    );

    it('nulo e vazio voltam ao padrão do ícone', async () => {
      expect(await rejected(UpdateSectorDto, { color: null })).toEqual([]);
      expect(await rejected(UpdateSectorDto, { color: '' })).toEqual([]);
      expect(plainToInstance(UpdateSectorDto, { color: '' }).color).toBeNull();
    });

    it('unidade de venda e natureza só aceitam os valores do contrato', async () => {
      expect(
        await rejected(UpdateSectorDto, {
          saleUnit: 'KG',
          nature: 'OPERATIONAL',
        }),
      ).toEqual(['saleUnit', 'nature']);
      expect(
        await rejected(UpdateSectorDto, {
          saleUnit: 'M2',
          nature: 'PRODUCTIVE',
        }),
      ).toEqual([]);
    });

    it('o critério do rateio não é editável pelo setor', async () => {
      expect(
        await rejected(UpdateSectorDto, { allocationCriterion: 'MANUAL' }),
      ).toEqual(['allocationCriterion']);
    });

    it('criar aceita os mesmos campos, todos opcionais', async () => {
      expect(
        await rejected(CreateSectorDto, { name: 'Impressão', icon: 'printer' }),
      ).toEqual([]);
      expect(
        await rejected(CreateSectorDto, {
          name: 'Impressão',
          icon: 'printer',
          saleUnit: 'M2',
          color: '#2563eb',
          nature: 'PRODUCTIVE',
        }),
      ).toEqual([]);
    });
  });

  describe('service', () => {
    let prisma: any;
    let service: SectorService;

    beforeEach(() => {
      prisma = {
        company: { findUnique: jest.fn().mockResolvedValue({ id: 'c-1' }) },
        companySector: {
          create: jest.fn(async ({ data }) => data),
          update: jest.fn(async ({ data }) => data),
          findMany: jest.fn().mockResolvedValue([]),
          aggregate: jest.fn().mockResolvedValue({ _max: { position: 0 } }),
        },
        $transaction: jest.fn(async (ops) => Promise.all(ops)),
        category: { updateMany: jest.fn() },
        product: { updateMany: jest.fn() },
      };
      service = new SectorService(prisma);
    });

    it('a ordem dos setores: grava a posição de cada um, só os da empresa', async () => {
      prisma.companySector.findMany.mockResolvedValue([
        { id: 's-1' },
        { id: 'entrega' },
        { id: 's-2' },
      ]);
      expect(await service.saveOrder('c-1', ['s-2', 'outra', 's-1'])).toEqual({
        ordered: 2,
      });
      // O que a tela não mandou (Entrega) vem depois, sem ir para o topo
      expect(
        prisma.companySector.update.mock.calls.map(([arg]) => arg),
      ).toEqual([
        { where: { id: 's-2' }, data: { position: 1 } },
        { where: { id: 's-1' }, data: { position: 2 } },
        { where: { id: 'entrega' }, data: { position: 3 } },
      ]);
    });

    it('o setor novo entra no fim da ordem que a empresa arrumou', async () => {
      prisma.companySector.aggregate.mockResolvedValue({
        _max: { position: 7 },
      });
      await service.create({ name: 'Flexografia', companyId: 'c-1' } as any);
      expect(prisma.companySector.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ position: 8 }),
      });
    });

    it('criar grava a unidade, a cor e a natureza do corpo', async () => {
      await service.create({
        name: 'Impressão',
        icon: 'printer',
        companyId: 'c-1',
        saleUnit: SectorSaleUnit.M2,
        color: '#2563EB',
        nature: SectorNature.PRODUCTIVE,
      });

      expect(prisma.companySector.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          saleUnit: 'M2',
          color: '#2563EB',
          nature: 'PRODUCTIVE',
          companyId: 'c-1',
        }),
      });
    });

    it('passar para administrativo devolve o rateio ao padrão', async () => {
      await service.update('setor-1', { nature: SectorNature.ADMINISTRATIVE });

      expect(prisma.companySector.update).toHaveBeenCalledWith({
        where: { id: 'setor-1' },
        data: {
          nature: 'ADMINISTRATIVE',
          allocationCriterion: SectorAllocationCriterion.ACQUISITION_VALUE,
          allocationPercentages: Prisma.DbNull,
          allocationPreviousCriterion: null,
          allocationOutdated: false,
          distributionPercentage: 0,
        },
      });
    });

    it('trocar a cor ou a unidade não mexe no rateio', async () => {
      await service.update('setor-1', {
        color: null,
        saleUnit: SectorSaleUnit.HOUR,
      });

      expect(prisma.companySector.update).toHaveBeenCalledWith({
        where: { id: 'setor-1' },
        data: { color: null, saleUnit: 'HOUR' },
      });
    });

    it('os setores com produto vêm com a cor', async () => {
      await service.findAllWithProducts('c-1');

      expect(prisma.companySector.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          select: { id: true, name: true, icon: true, color: true },
        }),
      );
    });
  });
});

describe('SectorService: "Seus setores de produção" (área 9 §4.16)', () => {
  const tx = {
    companySector: {
      updateMany: jest.fn(),
      create: jest.fn(),
      // Os que estavam ativos e saem da lista
      findMany: jest.fn().mockResolvedValue([{ id: 'serig' }]),
    },
    company: { update: jest.fn() },
    category: { updateMany: jest.fn() },
    product: {
      updateMany: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
    },
    productItem: { updateMany: jest.fn() },
  };
  const prisma: any = {
    company: {
      findUnique: jest.fn().mockResolvedValue({ productionSectorsSetAt: null }),
    },
    companySector: { findMany: jest.fn() },
    $transaction: jest.fn((fn) => fn(tx)),
  };
  const production = { kind: 'PRODUCTION', isProductionStage: true };
  // Todos os setores da empresa: os de produção, um inativo, um de outro
  // tipo e a Entrega do sistema
  const sectors = [
    { id: 'imp', name: 'Impressão', ...production, isSystem: false },
    { id: 'cnc', name: 'CNC', ...production, isSystem: false },
    { id: 'serig', name: 'Serigrafia', ...production, isSystem: false },
    {
      id: 'fin',
      name: 'Financeiro',
      kind: 'FINANCIAL',
      isProductionStage: false,
      isSystem: false,
    },
    { id: 'ent', name: 'Entrega', ...production, isSystem: true },
  ];
  const service = new SectorService(prisma);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.companySector.findMany.mockResolvedValue(sectors);
  });

  it('ativa os marcados, inativa os outros e cria os novos sem repetir nome', async () => {
    await service.saveProductionSetup('c-1', {
      activeIds: ['imp'],
      newSectors: [
        { name: 'Serralheria', icon: 'tool' },
        { name: ' cnc ' },
        { name: 'serralheria' },
      ],
    });
    // O nome é comparado com todos os setores da empresa
    expect(prisma.companySector.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { companyId: 'c-1' } }),
    );
    // " cnc " é o CNC que já existe: fica ativo, sem nascer de novo
    expect(tx.companySector.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { in: ['imp', 'cnc'] } }),
        data: { isActive: true },
      }),
    );
    expect(tx.companySector.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { notIn: ['imp', 'cnc'] } }),
        data: { isActive: false },
      }),
    );
    expect(tx.companySector.create).toHaveBeenCalledTimes(1);
    expect(tx.companySector.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        companyId: 'c-1',
        name: 'Serralheria',
        isProductionStage: true,
      }),
    });
    expect(tx.company.update).toHaveBeenCalled();
    // O setor que sai leva os grupos e os produtos dele (27/11/2026)
    expect(tx.category.updateMany).toHaveBeenCalledWith({
      where: { sectorId: 'serig', isActive: true },
      data: { isActive: false },
    });
    expect(tx.product.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { isActive: false } }),
    );
  });

  it('sem nenhum setor, recusa', async () => {
    await expect(
      service.saveProductionSetup('c-1', { activeIds: [], newSectors: [] }),
    ).rejects.toThrow('Marque ou crie pelo menos um setor de produção');
    expect(tx.company.update).not.toHaveBeenCalled();
  });

  it('o setor de outra empresa responde 404', async () => {
    await expect(
      service.saveProductionSetup('c-1', { activeIds: ['outro'] }),
    ).rejects.toThrow('Setor não encontrado.');
  });

  it('o setor fora da produção não é marcado pela etapa', async () => {
    await expect(
      service.saveProductionSetup('c-1', { activeIds: ['fin'] }),
    ).rejects.toThrow('Setor não encontrado.');
  });

  it('o nome de um setor inativo o reativa, sem acento nem maiúsculas', async () => {
    await service.saveProductionSetup('c-1', {
      activeIds: [],
      newSectors: [{ name: 'SERIGRAFÍA' }, { name: 'impressao' }],
    });
    expect(tx.companySector.create).not.toHaveBeenCalled();
    expect(tx.companySector.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { in: ['serig', 'imp'] } }),
        data: { isActive: true },
      }),
    );
    expect(tx.company.update).toHaveBeenCalled();
  });

  it.each(['Entrega', 'ENTREGA', ' cliente  retira '])(
    'o nome de entrega (%s) é recusado',
    async (name) => {
      await expect(
        service.saveProductionSetup('c-1', {
          activeIds: ['imp'],
          newSectors: [{ name }],
        }),
      ).rejects.toThrow(DELIVERY_SECTOR_NAME);
      expect(tx.companySector.create).not.toHaveBeenCalled();
      expect(tx.company.update).not.toHaveBeenCalled();
    },
  );

  it('o nome de um setor fora da produção é recusado com o nome dele', async () => {
    await expect(
      service.saveProductionSetup('c-1', {
        activeIds: ['imp'],
        newSectors: [{ name: 'financeiro' }],
      }),
    ).rejects.toThrow(sectorNameTaken('Financeiro'));
    expect(tx.companySector.create).not.toHaveBeenCalled();
    expect(tx.company.update).not.toHaveBeenCalled();
  });
});

describe('SectorService: ativar e inativar o setor (27/11/2026)', () => {
  const tx: any = {
    companySector: {
      findMany: jest.fn(),
      update: jest.fn(async ({ data }) => ({ id: 'imp', ...data })),
    },
    category: { findMany: jest.fn(), createMany: jest.fn() },
    product: { findMany: jest.fn(), createMany: jest.fn() },
    productItem: { createMany: jest.fn() },
  };
  const prisma: any = {
    companySector: { findUnique: jest.fn(), update: jest.fn() },
    category: { updateMany: jest.fn() },
    product: {
      updateMany: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
    productItem: { updateMany: jest.fn() },
    $transaction: jest.fn((fn) => fn(tx)),
  };
  const service = new SectorService(prisma);
  const pending = {
    id: 'imp',
    name: 'Impressão',
    companyId: 'c-1',
    baseName: 'Impressão',
    baseProductsOfferedAt: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    tx.companySector.findMany.mockResolvedValue([
      { id: 'imp', name: 'Impressão', baseName: 'Impressão' },
      { id: 'prod', name: 'Acabamento', baseName: 'Produção' },
    ]);
    tx.category.findMany.mockResolvedValue([]);
    tx.product.findMany.mockResolvedValue([]);
    prisma.product.findMany.mockResolvedValue([]);
  });

  const baseOf = async (row: typeof pending | Record<string, unknown>) => {
    prisma.companySector.findUnique.mockResolvedValue(row);
    return service.baseProducts('imp');
  };

  it('a lista de fábrica aparece só no setor que ainda não a recebeu', async () => {
    prisma.companySector.findUnique.mockResolvedValue(pending);
    const first = await service.baseProducts('imp');
    expect(first.pending).toBe(true);
    expect(first.products).toHaveLength(56);
    expect(first.products[0]).toEqual({
      code: 'LOIMP',
      name: 'Lona impressa',
      group: 'Solvente',
      unit: 'm²',
    });
    // Conta antiga (lista marcada na migração) e setor criado pela empresa
    for (const row of [
      { ...pending, baseProductsOfferedAt: new Date() },
      { ...pending, baseName: null },
    ]) {
      prisma.companySector.findUnique.mockResolvedValue(row);
      expect(await service.baseProducts('imp')).toEqual({
        pending: false,
        products: [],
        papers: false,
      });
    }
  });

  it('avisa que há papéis na biblioteca só na primeira ativação da Gráfica Rápida', async () => {
    expect((await baseOf(pending)).papers).toBe(false);
    const grafica = { ...pending, name: 'Digital', baseName: 'Gráfica Rápida' };
    expect((await baseOf(grafica)).papers).toBe(true);
    expect(
      (await baseOf({ ...grafica, baseProductsOfferedAt: new Date() })).papers,
    ).toBe(false);
  });

  it('a primeira ativação cria só os escolhidos, os grupos deles e o Produto base', async () => {
    prisma.companySector.findUnique.mockResolvedValue(pending);
    const result = await service.activate('imp', ['LOIMP', 'BANER']);
    const products = tx.product.createMany.mock.calls[0][0].data;
    const base = products.find((row: any) =>
      row.name.startsWith('Produto base'),
    );
    expect(base).toMatchObject({ allowEditValues: true, sectorId: 'imp' });
    expect(products.map((row: any) => row.code).sort()).toEqual(
      ['BANER', 'LOIMP', base.code].sort(),
    );
    expect(result.createdProducts).toBe(3);
    // Só o grupo dos escolhidos: nenhum grupo vazio
    expect(
      tx.category.createMany.mock.calls[0][0].data.map((row: any) => [
        row.name,
        row.sectorId,
      ]),
    ).toEqual([['Solvente', 'imp']]);
    // A etapa acha o setor pelo nome de fábrica, mesmo renomeado
    const banner = products.find((row: any) => row.code === 'BANER');
    expect(banner.productionStages).toEqual([
      { id: 'imp', isActive: true },
      { id: 'prod', isActive: true },
    ]);
    expect(tx.companySector.update).toHaveBeenCalledWith({
      where: { id: 'imp' },
      data: { isActive: true, baseProductsOfferedAt: expect.any(Date) },
    });
  });

  it('o código que a empresa já tem não é criado de novo', async () => {
    prisma.companySector.findUnique.mockResolvedValue(pending);
    tx.product.findMany.mockResolvedValue([{ code: 'LOIMP' }]);
    await service.activate('imp', ['LOIMP', 'BANER']);
    const codes = tx.product.createMany.mock.calls[0][0].data.map(
      (row: any) => row.code,
    );
    expect(codes).not.toContain('LOIMP');
    expect(codes).toContain('BANER');
  });

  it('produto de outro setor na lista é recusado', async () => {
    prisma.companySector.findUnique.mockResolvedValue(pending);
    await expect(service.activate('imp', ['CAVIL'])).rejects.toThrow(
      'não é da lista deste setor',
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('da segunda vez em diante só ativa, sem criar produto', async () => {
    prisma.companySector.findUnique.mockResolvedValue({
      ...pending,
      baseProductsOfferedAt: new Date(),
    });
    const result = await service.activate('imp', ['LOIMP']);
    expect(result.createdProducts).toBe(0);
    expect(tx.product.createMany).not.toHaveBeenCalled();
    expect(tx.companySector.update).toHaveBeenCalledWith({
      where: { id: 'imp' },
      data: { isActive: true },
    });
  });

  it('inativar tira a etapa dos produtos de outros setores e solta a cobrança', async () => {
    prisma.product.findMany.mockResolvedValue([
      {
        id: 'p-1',
        productionStages: [
          { id: 'imp', isActive: true },
          { id: 'inst', isActive: true },
        ],
      },
      { id: 'p-2', productionStages: [{ id: 'inst', isActive: true }] },
    ]);
    await service.update('inst', { isActive: false } as any);
    expect(prisma.product.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { isActive: false } }),
    );
    expect(prisma.product.update).toHaveBeenCalledWith({
      where: { id: 'p-1' },
      data: { productionStages: [{ id: 'imp', isActive: true }] },
    });
    expect(prisma.product.update).toHaveBeenCalledWith({
      where: { id: 'p-2' },
      data: { productionStages: Prisma.DbNull },
    });
    // A cobrança continua no setor: o resultado por setor do passado não muda
    expect(prisma.productItem.updateMany).not.toHaveBeenCalled();
  });

  describe('a janela de inativar (29/12/2026)', () => {
    const db: any = {
      companySector: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(async ({ data }) => ({ id: 'inst', ...data })),
      },
      material: { findMany: jest.fn(), update: jest.fn() },
      product: {
        findMany: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      category: {
        findMany: jest.fn(),
        updateMany: jest.fn(),
        create: jest.fn(async ({ data }) => ({ id: `novo-${data.name}` })),
      },
      assemblyLine: {
        findMany: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      assemblyLineOption: { deleteMany: jest.fn() },
      assemblyBlock: { findMany: jest.fn() },
    };
    db.$transaction = jest.fn((fn) => fn(db));
    const windowService = new SectorService(db);
    const destinations = [
      {
        id: 'imp',
        name: 'Impressão',
        Category: [{ id: 'g-lona', name: 'Lonas' }],
      },
    ];

    beforeEach(() => {
      db.companySector.findUnique.mockResolvedValue({
        companyId: 'c-1',
        isActive: true,
      });
      db.companySector.findMany.mockResolvedValue(destinations);
      db.material.findMany.mockResolvedValue([
        { id: 'm-1', code: 'MAT-1', name: 'Lona 440 g' },
        { id: 'm-2', code: 'MAT-2', name: 'Ilhós' },
      ]);
      db.category.findMany.mockResolvedValue([{ id: 'g-inst', name: 'Obras' }]);
      db.assemblyLine.findMany.mockResolvedValue([]);
      db.assemblyBlock.findMany.mockResolvedValue([]);
      // Os produtos do setor, depois os que passam por ele
      db.product.findMany.mockImplementation(async ({ where }) =>
        where.NOT
          ? [
              {
                id: 'p-9',
                name: 'Fachada',
                sector: { name: 'Serralheria' },
                productionStages: [{ id: 'inst', isActive: true }],
              },
            ]
          : [
              {
                id: 'p-1',
                code: 'INSTL',
                name: 'Instalação',
                category: { name: 'Obras' },
              },
              {
                id: 'p-2',
                code: 'INS02',
                name: 'Visita técnica',
                category: { name: 'Obras' },
              },
            ],
      );
    });

    it('lista pelo nome os materiais, os produtos, quem perde a etapa e os destinos', async () => {
      db.assemblyLine.findMany.mockResolvedValue([
        {
          processId: null,
          block: { assembly: { productId: 'p-50' } },
          options: [{ resourceId: 'material:m-1:var-1' }],
        },
        {
          processId: 'proc-1',
          block: null,
          options: [
            { resourceId: 'material:m-1' },
            { resourceId: 'material:outro' },
          ],
        },
      ]);
      db.assemblyBlock.findMany.mockResolvedValue([
        { processId: 'proc-1', assembly: { productId: 'p-51' } },
      ]);
      expect(await windowService.inactivationImpact('inst')).toEqual({
        ownProducts: 2,
        passingProducts: 1,
        materials: [
          {
            id: 'm-1',
            code: 'MAT-1',
            name: 'Lona 440 g',
            usedInProducts: 2,
            usedInProcesses: 1,
          },
          {
            id: 'm-2',
            code: 'MAT-2',
            name: 'Ilhós',
            usedInProducts: 0,
            usedInProcesses: 0,
          },
        ],
        products: [
          { id: 'p-1', code: 'INSTL', name: 'Instalação', group: 'Obras' },
          { id: 'p-2', code: 'INS02', name: 'Visita técnica', group: 'Obras' },
        ],
        passing: [{ id: 'p-9', name: 'Fachada', sector: 'Serralheria' }],
        groups: [{ id: 'g-inst', name: 'Obras' }],
        destinations: [
          {
            id: 'imp',
            name: 'Impressão',
            groups: [{ id: 'g-lona', name: 'Lonas' }],
          },
        ],
      });
    });

    it('material ou produto sem destino recusa tudo, sem gravar', async () => {
      await expect(
        windowService.inactivate('inst', {
          materials: [{ id: 'm-1' }],
          products: [{ id: 'p-1' }, { id: 'p-2' }],
        }),
      ).rejects.toThrow(SECTOR_CONTENTS_UNDECIDED);
      expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('o destino precisa ser um setor ativo da empresa e o produto movido, ter grupo', async () => {
      await expect(
        windowService.inactivate('inst', {
          materials: [
            { id: 'm-1', sectorId: 'de-outra-empresa' },
            { id: 'm-2' },
          ],
          products: [{ id: 'p-1' }, { id: 'p-2' }],
        }),
      ).rejects.toThrow(SECTOR_DESTINATION_NOT_FOUND);
      await expect(
        windowService.inactivate('inst', {
          materials: [{ id: 'm-1' }, { id: 'm-2' }],
          // O grupo é de outro setor: não vale como grupo do destino
          products: [
            { id: 'p-1', sectorId: 'imp', categoryId: 'g-inst' },
            { id: 'p-2' },
          ],
        }),
      ).rejects.toThrow(SECTOR_PRODUCT_WITHOUT_GROUP);
      expect(db.$transaction).not.toHaveBeenCalled();
    });

    it('move o que tem destino, inativa o resto e só então o setor', async () => {
      const result = await windowService.inactivate('inst', {
        materials: [{ id: 'm-1', sectorId: 'imp' }, { id: 'm-2' }],
        products: [
          { id: 'p-1', sectorId: 'imp', categoryId: 'g-lona' },
          { id: 'p-2', sectorId: 'imp', newGroup: ' Serviços ' },
          // Já não é do setor: ignorado
          { id: 'p-antigo', sectorId: 'imp', newGroup: 'Serviços' },
        ],
      });
      expect(db.material.update).toHaveBeenCalledWith({
        where: { id: 'm-1' },
        data: { sectorId: 'imp' },
      });
      // O inativado sai das composições antes, como em Materiais
      expect(db.assemblyLine.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            options: {
              some: {
                OR: [
                  { resourceId: 'material:m-2' },
                  { resourceId: { startsWith: 'material:m-2:' } },
                ],
              },
            },
          }),
        }),
      );
      expect(db.material.update).toHaveBeenCalledWith({
        where: { id: 'm-2' },
        data: { active: false },
      });
      expect(db.category.create).toHaveBeenCalledTimes(1);
      expect(db.category.create).toHaveBeenCalledWith({
        data: {
          name: 'Serviços',
          kind: 'PRODUCT',
          companyId: 'c-1',
          sectorId: 'imp',
        },
        select: { id: true },
      });
      expect(db.product.update).toHaveBeenCalledWith({
        where: { id: 'p-1' },
        data: { sectorId: 'imp', categoryId: 'g-lona' },
      });
      expect(db.product.update).toHaveBeenCalledWith({
        where: { id: 'p-2' },
        data: { sectorId: 'imp', categoryId: 'novo-Serviços' },
      });
      // Os grupos do setor ficam inativos e quem passava por ele perde a etapa
      expect(db.category.updateMany).toHaveBeenCalledWith({
        where: { sectorId: 'inst', isActive: true },
        data: { isActive: false },
      });
      expect(db.product.update).toHaveBeenCalledWith({
        where: { id: 'p-9' },
        data: { productionStages: Prisma.DbNull },
      });
      expect(db.companySector.update).toHaveBeenCalledWith({
        where: { id: 'inst' },
        data: { isActive: false },
      });
      expect(result).toMatchObject({
        movedMaterials: 1,
        inactivatedMaterials: 1,
        movedProducts: 2,
        inactivatedProducts: 0,
      });
    });

    it('o nome de um grupo que o destino já tem usa esse grupo, sem criar outro', async () => {
      await windowService.inactivate('inst', {
        materials: [{ id: 'm-1' }, { id: 'm-2' }],
        products: [
          { id: 'p-1', sectorId: 'imp', newGroup: 'lonas' },
          { id: 'p-2' },
        ],
      });
      expect(db.category.create).not.toHaveBeenCalled();
      expect(db.product.update).toHaveBeenCalledWith({
        where: { id: 'p-1' },
        data: { sectorId: 'imp', categoryId: 'g-lona' },
      });
    });
  });
});
