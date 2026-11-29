import { ContractModelService, LAST_MODEL } from './contract-model.service';
import { DEFAULT_CONTRACT_MODELS } from './contract-models';

describe('Os modelos do contrato de locação (LC-15)', () => {
  const setup = (rows: any[] = []) => {
    const store = [...rows];
    const prisma = {
      rentalContractModel: {
        findMany: jest.fn(async () => [...store]),
        createMany: jest.fn(async ({ data }) => {
          data.forEach((row: any, index: number) =>
            store.push({ id: `m${index}`, ...row }),
          );
        }),
        findFirst: jest.fn(
          async ({ where }) => store.find((row) => row.id === where.id) ?? null,
        ),
        count: jest.fn(async () => store.length),
        delete: jest.fn(),
        update: jest.fn(),
      },
      $executeRaw: jest.fn(async () => 1),
      $transaction: jest.fn(
        async (fn: (tx: unknown) => unknown): Promise<unknown> => fn(prisma),
      ),
    } as any;
    return { prisma, service: new ContractModelService(prisma as any) };
  };

  it('na primeira vez, os dois modelos padrão nascem', async () => {
    const { service, prisma } = setup();
    const { data } = await service.list('c1');
    expect(prisma.rentalContractModel.createMany).toHaveBeenCalledTimes(1);
    expect(data.map((model) => model.name)).toEqual(
      DEFAULT_CONTRACT_MODELS.map((model) => model.name),
    );
    expect(data[0].clauses[0].title).toBe('Objeto');
  });

  it('com modelos gravados, não cria de novo', async () => {
    const { service, prisma } = setup([
      {
        id: 'a',
        name: 'Meu modelo',
        clauses: [{ title: ' Foro ', text: 'x' }],
      },
    ]);
    const { data } = await service.list('c1');
    expect(prisma.rentalContractModel.createMany).not.toHaveBeenCalled();
    expect(data[0].clauses).toEqual([{ title: 'Foro', text: 'x' }]);
  });

  it('o último modelo não é excluído', async () => {
    const { service } = setup([{ id: 'a', name: 'Único', clauses: [] }]);
    await expect(service.remove('c1', 'a')).rejects.toThrow(LAST_MODEL);
  });
});
