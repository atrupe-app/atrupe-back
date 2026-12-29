import { MaterialFromProductService } from './from-product.service';

const product = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: 'Lona 440gr',
  code: id.toUpperCase(),
  isActive: true,
  isService: false,
  structure: 'STANDARD',
  sectorId: 's-1',
  categoryId: 'g-1',
  sector: { name: 'Almoxarifado', isActive: true },
  category: { name: 'Lonas' },
  items: [{ unitKind: 'AREA', unitCost: 2785 / 1_000_000 }],
  assemblies: [],
  partOfBlocks: [],
  variations: [],
  ...over,
});

const material = (over: Record<string, unknown> = {}) => ({
  id: 'm-1',
  code: 'MAT-03',
  searchName: 'lona 440gr',
  unit: 'M2',
  active: true,
  directSale: false,
  priceRule: 'FIXED',
  price: 3000,
  fiscal: { ncm: '1' },
  variations: [],
  ...over,
});

describe('MaterialFromProductService', () => {
  let prisma: any;
  let service: MaterialFromProductService;

  beforeEach(() => {
    prisma = {
      product: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      material: {
        findMany: jest.fn().mockResolvedValue([]),
        aggregate: jest.fn().mockResolvedValue({ _max: { number: 7 } }),
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      quotationProduct: { findMany: jest.fn().mockResolvedValue([]) },
      quotationItemLine: { findMany: jest.fn().mockResolvedValue([]) },
      assemblyLineOption: { findMany: jest.fn().mockResolvedValue([]) },
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    prisma.$transaction = jest.fn(async (arg: any) =>
      typeof arg === 'function' ? arg(prisma) : Promise.all(arg),
    );
    service = new MaterialFromProductService(prisma);
  });

  describe('lista', () => {
    it('traz os produtos ativos da empresa, 100 por página no máximo', async () => {
      prisma.product.count.mockResolvedValue(250);

      const result = await service.list(
        'c-1',
        { page: 2, limit: 5000 },
        { values: true },
      );

      expect(prisma.product.findMany.mock.calls[0][0]).toMatchObject({
        where: { companyId: 'c-1', isComplement: false, isActive: true },
        skip: 100,
        take: 100,
      });
      expect(result).toMatchObject({ page: 2, lastPage: 3, total: 250 });
    });

    it('diz o motivo, o material que já existe e os orçamentos em aberto', async () => {
      prisma.product.findMany.mockResolvedValue([
        product('p-1'),
        product('p-2', { name: 'Placa', assemblies: [{ id: 'a-1' }] }),
      ]);
      prisma.material.findMany.mockResolvedValue([material()]);
      prisma.quotationProduct.findMany.mockResolvedValue([
        { productId: 'p-1', quotationId: 'q-1' },
        // Duas vezes no mesmo orçamento: um orçamento só
        { productId: 'p-1', quotationId: 'q-1' },
      ]);
      prisma.quotationItemLine.findMany.mockResolvedValue([
        { productId: 'p-1', quotationProduct: { quotationId: 'q-2' } },
      ]);

      const { data } = await service.list('c-1', {}, { values: true });

      expect(data).toEqual([
        {
          id: 'p-1',
          name: 'Lona 440gr',
          code: 'P-1',
          sectorId: 's-1',
          sector: 'Almoxarifado',
          categoryId: 'g-1',
          category: 'Lonas',
          unit: 'M2',
          price: 2785,
          openQuotations: 2,
          material: { id: 'm-1', code: 'MAT-03' },
          block: null,
        },
        expect.objectContaining({
          id: 'p-2',
          openQuotations: 0,
          material: null,
          block: 'COMPOSITION',
        }),
      ]);
    });

    it('sem a permissão de valores, o preço não sai', async () => {
      prisma.product.findMany.mockResolvedValue([product('p-1')]);

      const { data } = await service.list('c-1', {}, { values: false });

      expect(data[0]).not.toHaveProperty('price');
    });

    it('os já separados: inativos com material ativo de mesmo nome e unidade', async () => {
      prisma.material.findMany.mockResolvedValue([
        material(),
        material({ id: 'm-2', searchName: 'chapa', active: false }),
      ]);
      prisma.product.findMany
        .mockResolvedValueOnce([
          product('p-1'),
          product('p-2', { name: 'Chapa' }),
          product('p-3', { items: [{ unitKind: 'UNITY' }] }),
        ])
        .mockResolvedValueOnce([product('p-1', { isActive: false })]);

      const { data } = await service.list(
        'c-1',
        { separated: true },
        { values: true },
      );

      expect(prisma.product.findMany.mock.calls[0][0].where).toMatchObject({
        companyId: 'c-1',
        isActive: false,
      });
      expect(prisma.product.findMany.mock.calls[1][0].where).toEqual({
        id: { in: ['p-1'] },
        companyId: 'c-1',
      });
      expect(data).toHaveLength(1);
      expect(prisma.quotationProduct.findMany).not.toHaveBeenCalled();
    });
  });

  describe('passar para Materiais', () => {
    it('cadastra o material com o número seguinte e inativa o produto', async () => {
      prisma.product.findMany.mockResolvedValue([
        product('p-1'),
        product('p-2', {
          name: 'Bastão 7/8',
          items: [{ unitKind: 'UNITY', unitCost: 304 }],
        }),
      ]);

      const result = await service.move('c-1', { productIds: ['p-1', 'p-2'] });

      expect(prisma.product.findMany.mock.calls[0][0].where).toEqual({
        id: { in: ['p-1', 'p-2'] },
        companyId: 'c-1',
        isComplement: false,
      });
      expect(prisma.material.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            companyId: 'c-1',
            number: 8,
            code: 'MAT-08',
            name: 'Lona 440gr',
            unit: 'M2',
            price: 2785,
            directSale: false,
            productionMaterial: true,
          }),
          expect.objectContaining({
            number: 9,
            code: 'MAT-09',
            name: 'Bastão 7/8',
            unit: 'UN',
            price: 304,
          }),
        ],
      });
      // Sem a marca de importado, a migração repetida não o reativa
      expect(prisma.product.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['p-1', 'p-2'] }, companyId: 'c-1' },
        data: { isActive: false, isImported: false },
      });
      expect(result).toEqual({ moved: 2, created: 2, skipped: [] });
    });

    it('entra no material que a conta já tem, sem duplicar', async () => {
      prisma.product.findMany.mockResolvedValue([product('p-1')]);
      prisma.material.findMany.mockResolvedValue([material({ price: null })]);

      const result = await service.move('c-1', { productIds: ['p-1'] });

      expect(prisma.material.createMany).not.toHaveBeenCalled();
      expect(prisma.material.update).toHaveBeenCalledWith({
        where: { id: 'm-1' },
        data: { price: 2785 },
      });
      expect(result).toEqual({ moved: 1, created: 0, skipped: [] });
    });

    it('o cadastro repetido vira um material só', async () => {
      prisma.product.findMany.mockResolvedValue([
        product('p-1', { items: [{ unitKind: 'AREA', unitCost: null }] }),
        product('p-2', { name: 'LONA 440GR' }),
      ]);

      const result = await service.move('c-1', { productIds: ['p-1', 'p-2'] });

      const [{ data }] = prisma.material.createMany.mock.calls[0];
      expect(data).toHaveLength(1);
      // O primeiro não tinha preço: vale o do segundo
      expect(data[0].price).toBe(2785);
      expect(result).toEqual({ moved: 2, created: 1, skipped: [] });
    });

    it('quem não pode passar fica, com o motivo', async () => {
      prisma.product.findMany.mockResolvedValue([
        product('p-1', { variations: [{ id: 'v-1' }] }),
        product('p-2', { isActive: false }),
      ]);

      const result = await service.move('c-1', { productIds: ['p-1', 'p-2'] });

      expect(prisma.material.createMany).not.toHaveBeenCalled();
      expect(prisma.product.updateMany).not.toHaveBeenCalled();
      expect(result).toEqual({
        moved: 0,
        created: 0,
        skipped: [
          { id: 'p-1', name: 'Lona 440gr', reason: 'VARIATIONS' },
          { id: 'p-2', name: 'Lona 440gr', reason: 'INACTIVE' },
        ],
      });
    });

    it('trava a numeração antes de ler os produtos', async () => {
      const order: string[] = [];
      prisma.$executeRaw.mockImplementation(async () => order.push('trava'));
      prisma.product.findMany.mockImplementation(async () => {
        order.push('produtos');
        return [];
      });

      await service.move('c-1', { productIds: ['p-1'] });

      expect(order).toEqual(['trava', 'produtos']);
    });
  });

  describe('voltar para Produtos', () => {
    beforeEach(() => {
      prisma.product.findMany.mockResolvedValue([
        product('p-1', { isActive: false }),
      ]);
      // A primeira leitura é o cadastro; a segunda, os que estão em uso
      prisma.material.findMany
        .mockResolvedValueOnce([material()])
        .mockResolvedValueOnce([]);
    });

    it('reativa o produto e inativa o material que nada usa', async () => {
      const result = await service.undo('c-1', ['p-1']);

      expect(prisma.product.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['p-1'] }, companyId: 'c-1' },
        data: { isActive: true },
      });
      expect(prisma.material.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['m-1'] }, companyId: 'c-1' },
        data: { active: false },
      });
      expect(result).toEqual({ restored: 1, kept: 0, skipped: [] });
    });

    it('o material que uma composição usa continua ativo', async () => {
      prisma.assemblyLineOption.findMany.mockResolvedValue([
        { resourceId: 'material:m-1' },
      ]);

      const result = await service.undo('c-1', ['p-1']);

      expect(prisma.product.updateMany).toHaveBeenCalled();
      expect(prisma.material.updateMany).not.toHaveBeenCalled();
      expect(result).toEqual({ restored: 1, kept: 1, skipped: [] });
    });

    it('sem material de mesmo nome, ou com o setor inativo, não volta', async () => {
      prisma.product.findMany.mockResolvedValue([
        product('p-1', {
          isActive: false,
          sector: { name: 'Almoxarifado', isActive: false },
        }),
        product('p-2', { isActive: false, name: 'Chapa' }),
      ]);

      const result = await service.undo('c-1', ['p-1', 'p-2']);

      expect(prisma.product.updateMany).not.toHaveBeenCalled();
      expect(prisma.material.updateMany).not.toHaveBeenCalled();
      expect(result.skipped).toEqual([
        { id: 'p-1', name: 'Lona 440gr', reason: 'SECTOR_INACTIVE' },
        { id: 'p-2', name: 'Chapa', reason: 'NOT_SEPARATED' },
      ]);
    });
  });
});
