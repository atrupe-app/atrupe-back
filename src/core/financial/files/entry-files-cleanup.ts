import { Logger } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { storageKeyRegistered } from '../../production/storage/storage-key';

const logger = new Logger('EntryFilesCleanup');

type Kind = 'PAYABLE' | 'RECEIVABLE';

/**
 * Apagar o lançamento apaga os arquivos dele (ARQ-1; Maicol, 29/11/2026):
 * sem isso o boleto e o comprovante de uma conta que não existe mais
 * continuavam ocupando o espaço dos arquivos da empresa. Dentro da transação
 * que apaga o lançamento saem as linhas; devolve as chaves, para o arquivo
 * sair do armazenamento depois que a transação fechar.
 */
export async function deleteEntryFilesInTx(
  tx: Prisma.TransactionClient,
  kind: Kind,
  entryId: string,
): Promise<string[]> {
  const rows = await tx.financialFile.findMany({
    where: { kind, entryId },
    select: { storageKey: true },
  });
  if (!rows.length) return [];
  await tx.financialFile.deleteMany({ where: { kind, entryId } });
  return rows.map((row) => row.storageKey);
}

/**
 * Tira do armazenamento os arquivos das linhas apagadas. A falha não desfaz
 * a exclusão do lançamento: fica o aviso no registro do servidor.
 */
export async function discardEntryFiles(
  prisma: Pick<
    PrismaClient,
    'productionAttachmentVersion' | 'orderFile' | 'financialFile'
  >,
  storage: { remove(key: string): Promise<void> } | undefined | null,
  keys: string[],
) {
  if (!storage) return;
  for (const key of keys) {
    try {
      if (await storageKeyRegistered(prisma, key)) continue;
      await storage.remove(key);
    } catch (error) {
      logger.warn(`Arquivo não apagado (${key}): ${(error as Error).message}`);
    }
  }
}
