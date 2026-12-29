import { BadRequestException } from '@nestjs/common';
import {
  PRINT_ALREADY,
  PRINTER_REQUIRED,
  PrintStartService,
  printerName,
} from './print-start.service';
import { PRINT_ONLY_SHEET } from './composition-lines';

const COLOR = 'machine:cor';
const BLACK = 'machine:preto';

describe('PrintStartService (tipo Gráfica nasce como impresso)', () => {
  let prisma: any;
  let resources: any;
  let assemblies: any;
  let service: PrintStartService;
  const ctx = { companyId: 'c-1', productId: 'p-1' };

  beforeEach(() => {
    prisma = {
      asset: {
        findMany: jest.fn().mockResolvedValue([
          {
            sectorId: 's-1',
          },
        ]),
      },
      productVariation: { findMany: jest.fn().mockResolvedValue([]) },
    };
    resources = {
      list: jest.fn().mockResolvedValue({
        data: [
          { resourceId: COLOR, name: 'Laser · Print colorido' },
          { resourceId: BLACK, name: 'Laser · Print preto' },
          { resourceId: 'machine:pb', name: 'Mono · Print preto' },
          { resourceId: 'machine:corte', name: 'Guilhotina · Corte' },
        ],
      }),
      printPair: jest.fn(async (_company: string, id: string) => {
        if (id === COLOR) {
          return {
            formula: 'PRINT_COLOR',
            sibling: { formula: 'PRINT_BLACK', resourceId: BLACK },
          };
        }
        if (id === BLACK) {
          return {
            formula: 'PRINT_BLACK',
            sibling: { formula: 'PRINT_COLOR', resourceId: COLOR },
          };
        }
        if (id === 'machine:pb')
          return { formula: 'PRINT_BLACK', sibling: null };
        return null;
      }),
      resolve: jest.fn(
        async (_company: string, ids: string[]) =>
          new Map(ids.map((id) => [id, {}])),
      ),
    };
    assemblies = {
      product: jest.fn().mockResolvedValue({ id: 'p-1', structure: 'SHEET' }),
      assemblyRow: jest.fn().mockResolvedValue(null),
      addBlock: jest.fn().mockResolvedValue({ id: 'b-1' }),
      addLine: jest.fn().mockResolvedValue({ id: 'l-1' }),
      updateBlock: jest.fn().mockResolvedValue({}),
    };
    service = new PrintStartService(prisma, resources, assemblies);
  });

  it('tira o nome da configuração do nome da impressora', () => {
    expect(printerName('Laser · Print colorido')).toBe('Laser');
    expect(printerName('Laser')).toBe('Laser');
  });

  it('lista cada impressora uma vez; a só preta aparece pelo preto', async () => {
    const { data } = await service.printers('c-1');
    expect(data).toEqual([
      { resourceId: COLOR, name: 'Laser' },
      { resourceId: 'machine:pb', name: 'Mono' },
    ]);
  });

  it('cria a etapa só com a impressão: o papel entra como material', async () => {
    await expect(service.start(ctx, COLOR)).resolves.toEqual({
      blockId: 'b-1',
    });
    expect(assemblies.addBlock).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ type: 'OWN', sectorId: 's-1' }),
    );
    expect(assemblies.updateBlock).toHaveBeenCalledWith(ctx, 'b-1', {
      rules: { dimension: 'FREE_SIZE' },
    });
    expect(assemblies.addLine).toHaveBeenCalledTimes(1);
    expect(assemblies.addLine).toHaveBeenCalledWith(
      ctx,
      'b-1',
      expect.objectContaining({ kind: 'MACHINE', resourceIds: [COLOR] }),
    );
  });

  it('o produto que veio do LITE: os papéis da tabela entram na linha de papel', async () => {
    prisma.productVariation.findMany.mockResolvedValue([
      { paperId: 'a' },
      { paperId: 'a' },
      { paperId: 'b' },
    ]);
    await service.start(ctx, COLOR);
    expect(assemblies.addLine).toHaveBeenNthCalledWith(
      1,
      ctx,
      'b-1',
      expect.objectContaining({
        kind: 'MATERIAL',
        mode: 'CHOOSE',
        formula: 'SHEET_YIELD',
        resourceIds: ['material:a', 'material:b'],
      }),
    );
    expect(assemblies.addLine).toHaveBeenNthCalledWith(
      2,
      ctx,
      'b-1',
      expect.objectContaining({ kind: 'MACHINE', resourceIds: [COLOR] }),
    );
  });

  it('a linha de papel acompanha a tabela: entra o que falta e sai o que saiu', async () => {
    assemblies.addOption = jest.fn().mockResolvedValue({ id: 'o-9' });
    assemblies.removeOption = jest.fn().mockResolvedValue(undefined);
    assemblies.assemblyRow.mockResolvedValue({
      blocks: [
        {
          id: 'b-1',
          lines: [
            {
              id: 'l-print',
              kind: 'MACHINE',
              formula: 'PRINT_COLOR',
              options: [],
            },
            {
              id: 'l-paper',
              kind: 'MATERIAL',
              formula: 'SHEET_YIELD',
              mode: 'CHOOSE',
              options: [
                { id: 'o-a', resourceId: 'material:a' },
                { id: 'o-x', resourceId: 'material:x' },
              ],
            },
          ],
        },
      ],
    });
    prisma.productVariation.findMany.mockResolvedValue([
      { paperId: 'a' },
      { paperId: 'b' },
    ]);
    await service.syncLine(ctx);
    expect(assemblies.addOption).toHaveBeenCalledTimes(1);
    expect(assemblies.addOption).toHaveBeenCalledWith(
      ctx,
      'b-1',
      'l-paper',
      expect.objectContaining({ resourceId: 'material:b' }),
    );
    expect(assemblies.removeOption).toHaveBeenCalledTimes(1);
    expect(assemblies.removeOption).toHaveBeenCalledWith(
      ctx,
      'b-1',
      'l-paper',
      'o-x',
    );
  });

  it('sem a impressão na composição, a tabela não mexe em nada', async () => {
    assemblies.addOption = jest.fn();
    prisma.productVariation.findMany.mockResolvedValue([{ paperId: 'a' }]);
    await service.syncLine(ctx);
    expect(assemblies.addOption).not.toHaveBeenCalled();
    expect(assemblies.addLine).not.toHaveBeenCalled();
  });

  it('usa a etapa do setor da impressora quando o produto já tem', async () => {
    assemblies.assemblyRow.mockResolvedValue({
      blocks: [{ id: 'b-9', type: 'OWN', sectorId: 's-1', lines: [] }],
    });
    await expect(service.start(ctx, COLOR)).resolves.toEqual({
      blockId: 'b-9',
    });
    expect(assemblies.addBlock).not.toHaveBeenCalled();
  });

  const refused = async (message: string) => {
    await expect(service.start(ctx, COLOR)).rejects.toThrow(
      new BadRequestException(message),
    );
    expect(assemblies.addBlock).not.toHaveBeenCalled();
    expect(assemblies.addLine).not.toHaveBeenCalled();
  };

  it('recusa o produto que não é do tipo Gráfica', async () => {
    assemblies.product.mockResolvedValue({ id: 'p-1', structure: 'STANDARD' });
    await refused(PRINT_ONLY_SHEET);
  });

  it('recusa o recurso que não é impressora configurada', async () => {
    resources.printPair.mockResolvedValue(null);
    await refused(PRINTER_REQUIRED);
  });

  it('recusa quando a composição já tem a impressão', async () => {
    assemblies.assemblyRow.mockResolvedValue({
      blocks: [
        {
          id: 'b-9',
          type: 'PROCESS',
          lines: [],
          process: { lines: [{ formula: 'PRINT_BLACK' }] },
        },
      ],
    });
    await refused(PRINT_ALREADY);
  });
});
