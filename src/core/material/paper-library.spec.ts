import { PAPER_LIBRARY } from 'src/seeds/paper-library-base';
import { MaterialService } from './material.service';

describe('Biblioteca de papéis', () => {
  let prisma: any;
  let service: MaterialService;

  beforeEach(() => {
    prisma = {
      material: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(async ({ data }) => ({
          ...data,
          id: `m-${data.name}`,
          sector: { name: 'Gráfica Rápida' },
          variations: [],
        })),
        aggregate: jest.fn().mockResolvedValue({ _max: { number: 7 } }),
      },
      companySector: {
        findMany: jest.fn().mockResolvedValue([
          { id: 's-gr', name: 'Impressão digital', baseName: 'Gráfica Rápida' },
          { id: 's-cv', name: 'Impressão', baseName: 'Impressão' },
        ]),
        findFirst: jest.fn(async ({ where }) => ({ id: where.id })),
      },
    };
    prisma.$executeRaw = jest.fn().mockResolvedValue(1);
    prisma.$transaction = jest.fn(async (arg: any) => arg(prisma));
    service = new MaterialService(prisma, { chargesOf: jest.fn() } as any);
  });

  it('a base tem códigos únicos e a medida da folha no personalizado', () => {
    const codes = PAPER_LIBRARY.map((paper) => paper.code);
    expect(new Set(codes).size).toBe(codes.length);
    PAPER_LIBRARY.filter((paper) => paper.sheetFormat === 'CUSTOM').forEach(
      (paper) => {
        expect(paper.sheetWidth).toBeGreaterThan(0);
        expect(paper.sheetHeight).toBeGreaterThan(0);
      },
    );
  });

  it('marca o que a empresa já tem pelo nome, sem acento, maiúscula nem pontuação', async () => {
    prisma.material.findMany.mockResolvedValue([{ name: 'COUCHE 115 G · A4' }]);

    const list = await service.paperLibrary('c-1');

    expect(list.find((paper) => paper.code === 'BP-003')?.taken).toBe(true);
    expect(list.find((paper) => paper.code === 'BP-001')?.taken).toBe(false);
    // A folha padrão vem com a medida do formato
    expect(list.find((paper) => paper.code === 'BP-001')).toMatchObject({
      sheetWidth: 210,
      sheetHeight: 297,
    });
  });

  it('importa só os escolhidos que a empresa não tem, no setor de fábrica', async () => {
    prisma.material.findMany.mockResolvedValue([{ name: 'Sulfite 75 g A4' }]);

    const res = await service.importPaperLibrary('c-1', [
      'BP-001',
      'BP-005',
      'NAO-EXISTE',
    ]);

    expect(res).toEqual({ created: 1 });
    expect(prisma.material.create).toHaveBeenCalledTimes(1);
    expect(prisma.material.create.mock.calls[0][0].data).toMatchObject({
      companyId: 'c-1',
      name: 'Couché 115 g 33x48',
      sectorId: 's-gr',
      grammage: 115,
      sheetFormat: 'CUSTOM',
      sheetWidth: 330,
      sheetHeight: 480,
      shape: 'SHEET',
    });
  });
});
