import { Prisma, PrismaClient } from '@prisma/client';
import { BASE_RULES } from './sale-rules';

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * No PRO, todo complemento é um processo marcado como complemento (Maicol,
 * 23/12/2026): é o acabamento do legado, que era cadastrado na montagem de
 * serviços. Cada complemento da empresa que ainda não tem processo ganha o
 * dele, vazio, no setor da etapa de produção do complemento; o que não passa
 * pela produção (um pedágio) fica no setor do cadastro. O complemento segue
 * ligado aos produtos e vende pelo preço e pelas tabelas do cadastro, até a
 * empresa montar o processo e aprovar.
 *
 * Pode rodar mais de uma vez: só cria o que falta, e duas chamadas juntas
 * não criam dois processos do mesmo complemento (a ligação é única).
 */
export async function ensureComplementProcesses(
  db: Db,
  companyId: string,
): Promise<number> {
  const complements = await db.product.findMany({
    where: { companyId, isComplement: true, complementProcess: null },
    select: {
      id: true,
      name: true,
      isActive: true,
      complementFollowsItem: true,
      sector: { select: { id: true, name: true } },
      items: {
        orderBy: { position: 'asc' },
        take: 1,
        select: { sector: { select: { id: true, name: true } } },
      },
    },
  });
  if (!complements.length) return 0;

  const created = await db.process.createMany({
    data: complements.map((complement) => {
      const sector = complement.items[0]?.sector ?? complement.sector;
      return {
        companyId,
        name: complement.name,
        sectorId: sector.id,
        afterBase: complement.complementFollowsItem
          ? ('INHERIT' as const)
          : ('OWN' as const),
        taskType: sector.name,
        rules: { ...BASE_RULES },
        isActive: complement.isActive,
        complementProductId: complement.id,
      };
    }),
    skipDuplicates: true,
  });
  return created.count;
}
