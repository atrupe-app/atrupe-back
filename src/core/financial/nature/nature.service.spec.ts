import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { PrismaService } from 'nestjs-prisma';
import { NatureService } from './nature.service';

describe('NatureService: isolamento por empresa', () => {
  let service: NatureService;
  let prisma: any;

  const nature = {
    id: 'n-1',
    companyId: 'c-1',
    level1: '02',
    level2: '01',
    code: '001',
  };

  beforeEach(async () => {
    prisma = {
      nature: {
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      subCategory: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      $transaction: jest.fn((fn) => fn(prisma)),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [NatureService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    service = module.get(NatureService);
  });

  it('findOne procura pelo id e pela empresa da sessão', async () => {
    prisma.nature.findFirst.mockResolvedValue(nature);
    await expect(service.findOne('n-1', 'c-1')).resolves.toBe(nature);
    expect(prisma.nature.findFirst).toHaveBeenCalledWith({
      where: { id: 'n-1', companyId: 'c-1' },
    });
  });

  it('findOne responde 404 à natureza de outra empresa', async () => {
    prisma.nature.findFirst.mockResolvedValue(null);
    await expect(service.findOne('n-9', 'c-1')).rejects.toThrow(
      new NotFoundException('Natureza não encontrada!'),
    );
  });

  it('update não altera a natureza de outra empresa', async () => {
    prisma.nature.findFirst.mockResolvedValue(null);
    await expect(
      service.update('n-9', 'c-1', { description: 'x' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.nature.update).not.toHaveBeenCalled();
  });

  it('update altera a natureza da empresa', async () => {
    prisma.nature.findFirst.mockResolvedValue(nature);
    await service.update('n-1', 'c-1', { description: 'Aluguel' });
    expect(prisma.nature.update).toHaveBeenCalledWith({
      where: { id: 'n-1' },
      data: { description: 'Aluguel' },
    });
  });

  it('remove responde 404, e não 400, à natureza de outra empresa', async () => {
    prisma.nature.findFirst.mockResolvedValue(null);
    await expect(service.remove('n-9', 'c-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.subCategory.updateMany).not.toHaveBeenCalled();
    expect(prisma.nature.update).not.toHaveBeenCalled();
  });

  it('remove desativa a natureza da empresa e as subcategorias dela', async () => {
    prisma.nature.findFirst.mockResolvedValue(nature);
    await service.remove('n-1', 'c-1');
    expect(prisma.subCategory.updateMany).toHaveBeenCalledWith({
      where: { natureId: 'n-1' },
      data: { isActive: false },
    });
    expect(prisma.nature.update).toHaveBeenCalledWith({
      where: { id: 'n-1' },
      data: { isActive: false },
    });
  });

  it('createSubCategory recusa natureza de outra empresa', async () => {
    prisma.nature.findFirst.mockResolvedValue(null);
    await expect(
      service.createSubCategory({
        natureId: 'n-9',
        companyId: 'c-1',
        code: '01',
        description: 'x',
      } as any),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.nature.findFirst).toHaveBeenCalledWith({
      where: { id: 'n-9', companyId: 'c-1' },
    });
    expect(prisma.subCategory.create).not.toHaveBeenCalled();
  });

  it('createSubCategory cria dentro da natureza da empresa', async () => {
    prisma.nature.findFirst.mockResolvedValue(nature);
    prisma.subCategory.findFirst.mockResolvedValue(null);
    const dto = {
      natureId: 'n-1',
      companyId: 'c-1',
      code: '01',
      description: 'Luz',
    } as any;
    await service.createSubCategory(dto);
    expect(prisma.subCategory.create).toHaveBeenCalledWith({ data: dto });
  });

  it('a lista de subcategorias só traz as de natureza da empresa', async () => {
    prisma.subCategory.findMany.mockResolvedValue([]);
    await service.findAllSubCategoryByNature('n-9', 'c-1');
    expect(prisma.subCategory.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          isActive: true,
          natureId: 'n-9',
          nature: { companyId: 'c-1' },
        },
      }),
    );
  });

  it('updateSubCategory não altera subcategoria de outra empresa', async () => {
    prisma.nature.findFirst.mockResolvedValue(nature);
    prisma.subCategory.findFirst.mockResolvedValue(null);
    await expect(
      service.updateSubCategory('s-9', { description: 'x' }, 'c-1'),
    ).rejects.toThrow(new NotFoundException('Subcategoria nao encontrada'));
    expect(prisma.subCategory.findFirst).toHaveBeenCalledWith({
      where: { id: 's-9', nature: { companyId: 'c-1' } },
    });
    expect(prisma.subCategory.update).not.toHaveBeenCalled();
  });

  it('removeSubCategory não desativa subcategoria de outra empresa', async () => {
    prisma.subCategory.findFirst.mockResolvedValue(null);
    await expect(service.removeSubCategory('s-9', 'c-1')).rejects.toThrow(
      new NotFoundException('Subcategoria nao encontrada'),
    );
    expect(prisma.subCategory.findFirst).toHaveBeenCalledWith({
      where: { id: 's-9', nature: { companyId: 'c-1' } },
      select: { id: true },
    });
    expect(prisma.subCategory.update).not.toHaveBeenCalled();
  });

  it('removeSubCategory desativa a subcategoria da empresa', async () => {
    prisma.subCategory.findFirst.mockResolvedValue({ id: 's-1' });
    await service.removeSubCategory('s-1', 'c-1');
    expect(prisma.subCategory.update).toHaveBeenCalledWith({
      where: { id: 's-1' },
      data: { isActive: false },
    });
  });
});

/**
 * A listagem do Plano de contas monta uma árvore (nível 1 → nível 2 →
 * natureza → subcategoria) e ordena cada ramo pelo código. Código é opcional
 * no banco, e a importação do financeiro criou vários registros sem ele: o
 * `localeCompare` estourava, o catch do service virava 500 e a tela abria
 * vazia — com as abas contando certo, porque vêm de outra consulta. Seis
 * contas ficaram nesse estado (Clapp, Samys, Fenix, Sparta, INOVAMAIS,
 * Quality).
 */
describe('NatureService', () => {
  let service: NatureService;
  let prisma: any;

  const COMPANY = 'company-1';

  const natureza = (over: Record<string, unknown> = {}) => ({
    id: 1,
    companyId: COMPANY,
    code: '01',
    description: 'Vendas',
    level1: '01',
    level2: '02',
    isActive: true,
    ...over,
  });

  beforeEach(async () => {
    prisma = {
      nature: { findMany: jest.fn().mockResolvedValue([]) },
      subCategory: { findMany: jest.fn().mockResolvedValue([]) },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [NatureService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    service = module.get<NatureService>(NatureService);
  });

  describe('findAll', () => {
    it('lista as naturezas agrupadas por nível', async () => {
      prisma.nature.findMany.mockResolvedValue([natureza()]);

      const resultado = await service.findAll({
        companyId: COMPANY,
        page: '1',
        limit: '10',
      } as any);

      const receitas = resultado.data.find((g: any) => g.code === '01');
      const operacional = receitas.level2.find((g: any) => g.code === '02');
      expect(operacional.natures).toHaveLength(1);
      expect(operacional.natures[0].description).toBe('Vendas');
    });

    /** O defeito que deixou seis contas sem a tela. */
    it('não quebra com natureza sem código', async () => {
      prisma.nature.findMany.mockResolvedValue([
        natureza({ id: 2, code: null, description: 'DESPESAS BANCARIAS' }),
        natureza(),
      ]);

      const resultado = await service.findAll({
        companyId: COMPANY,
        page: '1',
        limit: '10',
      } as any);

      const receitas = resultado.data.find((g: any) => g.code === '01');
      const operacional = receitas.level2.find((g: any) => g.code === '02');
      expect(operacional.natures).toHaveLength(2);
      // Sem código vem primeiro, e nada é descartado.
      expect(operacional.natures.map((n: any) => n.code)).toEqual([null, '01']);
    });

    it('não quebra com subcategoria sem código', async () => {
      prisma.nature.findMany.mockResolvedValue([natureza()]);
      prisma.subCategory.findMany.mockResolvedValue([
        {
          id: 'sub-1',
          description: 'Tarifa',
          code: null,
          isActive: true,
          nature: natureza(),
        },
        {
          id: 'sub-2',
          description: 'Juros',
          code: '02',
          isActive: true,
          nature: natureza(),
        },
      ]);

      const resultado = await service.findAll({
        companyId: COMPANY,
        page: '1',
        limit: '10',
      } as any);

      const receitas = resultado.data.find((g: any) => g.code === '01');
      const operacional = receitas.level2.find((g: any) => g.code === '02');
      expect(operacional.natures[0].subCategories).toHaveLength(2);
    });
  });
});
