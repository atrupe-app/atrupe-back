import { deleteEntryFilesInTx, discardEntryFiles } from './entry-files-cleanup';

describe('arquivos do lançamento apagado (ARQ-1)', () => {
  it('apaga as linhas do lançamento e devolve as chaves', async () => {
    const tx = {
      financialFile: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ storageKey: 'a' }, { storageKey: 'b' }]),
        deleteMany: jest.fn(),
      },
    };
    const keys = await deleteEntryFilesInTx(tx as never, 'PAYABLE', 'p1');
    expect(keys).toEqual(['a', 'b']);
    expect(tx.financialFile.deleteMany).toHaveBeenCalledWith({
      where: { kind: 'PAYABLE', entryId: 'p1' },
    });
  });

  it('sem arquivo, não apaga nada', async () => {
    const tx = {
      financialFile: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn(),
      },
    };
    expect(await deleteEntryFilesInTx(tx as never, 'RECEIVABLE', 'r1')).toEqual(
      [],
    );
    expect(tx.financialFile.deleteMany).not.toHaveBeenCalled();
  });

  it('tira do armazenamento só a chave que ninguém mais usa, e a falha não estoura', async () => {
    const none = { findFirst: jest.fn().mockResolvedValue(null) };
    const prisma = {
      productionAttachmentVersion: none,
      orderFile: {
        findFirst: jest.fn(({ where }) =>
          Promise.resolve(where.storageKey === 'em-uso' ? { id: 'x' } : null),
        ),
      },
      financialFile: none,
    };
    const storage = {
      remove: jest.fn((key: string) =>
        key === 'falha' ? Promise.reject(new Error('fora')) : Promise.resolve(),
      ),
    };
    await discardEntryFiles(prisma as never, storage, [
      'em-uso',
      'falha',
      'livre',
    ]);
    expect(storage.remove.mock.calls.map(([key]) => key)).toEqual([
      'falha',
      'livre',
    ]);
  });
});
