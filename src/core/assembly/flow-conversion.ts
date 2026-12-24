import { randomUUID } from 'crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import {
  fixedSectors,
  parseStages,
  withFixedStages,
} from '../product/production-flow';
import { ensureComplementProcesses } from './complement-process';
import { BASE_RULES, FINISHING_RULES } from './sale-rules';

type Db = PrismaClient | Prisma.TransactionClient;
type Sector = { id: string; name: string };
type Unit = { id: string; name: string | null; sectorId: string | null };

export type FlowStep = {
  name: string;
  sector: Sector;
  chargeItemId: string | null;
};

/**
 * As etapas da composição que nascem do fluxo do LITE (Maicol, 27/11/2026):
 * cada etapa do LITE vira uma etapa, uma a uma. O fluxo inteiro entra: os
 * ícones livres e os setores das etapas de cobrança, que ficam no fluxo
 * mesmo fora da lista de ícones. O setor com duas cobranças (Impressão e
 * Laminação, as duas na Impressão) vira duas etapas, cada uma com o nome e a
 * cobrança dela; com uma cobrança só, ou sem cobrança, a etapa leva o nome
 * do setor. `sectors` traz só os setores de produção ativos.
 */
export function flowSteps(
  productionStages: unknown,
  units: Unit[],
  sectors: Sector[],
): FlowStep[] {
  const stages = withFixedStages(
    parseStages(productionStages),
    fixedSectors(units),
  )
    .filter((stage) => stage.isActive)
    .map((stage) => stage.id);
  const ordered = [...new Set(stages)]
    .map((id) => sectors.find((sector) => sector.id === id))
    .filter((sector): sector is Sector => !!sector);
  return ordered.flatMap((sector) => {
    const charged = units.filter((unit) => unit.sectorId === sector.id);
    if (charged.length <= 1) {
      return [
        { name: sector.name, sector, chargeItemId: charged[0]?.id ?? null },
      ];
    }
    return charged.map((unit) => ({
      name: unit.name?.trim() || sector.name,
      sector,
      chargeItemId: unit.id,
    }));
  });
}

/**
 * Grava as etapas, cada uma dependendo da anterior, na ordem dos ícones: é o
 * mesmo que acrescentar cada etapa depois da outra, com as regras de
 * acabamento (FL-2, MS-5). A empresa marca depois o que anda em paralelo.
 */
export async function createFlowBlocks(
  tx: Db,
  assemblyId: string,
  steps: FlowStep[],
) {
  let previous: string | null = null;
  const data = steps.map((step, position) => {
    const id = randomUUID();
    const row = {
      id,
      assemblyId,
      type: 'OWN' as const,
      name: step.name,
      sectorId: step.sector.id,
      taskType: step.sector.name,
      chargeItemId: step.chargeItemId,
      dependsOn: previous ? [previous] : [],
      baseBlockId: previous,
      position,
      rules: { ...(previous ? FINISHING_RULES : BASE_RULES) },
    };
    previous = id;
    return row;
  });
  await tx.assemblyBlock.createMany({ data });
}

/**
 * A troca do LITE para o PRO (Maicol, 28/11/2026): todos os produtos trocam
 * de plano juntos. Cada produto que tem fluxo e ainda não tem composição
 * ganha a composição em montagem, com as etapas do fluxo, vazias. O preço e
 * a produção não mudam: em montagem, o produto vende pelo cadastro e produz
 * pelas etapas do LITE, até a pessoa aprovar a composição.
 *
 * Roda uma vez por empresa: `flowsConvertedAt` é a marca, gravada só no
 * fim. Se a API cair no meio, a próxima chamada continua de onde parou: o
 * produto que já tem etapas na composição é pulado. Duas chamadas juntas na
 * mesma API não rodam juntas, e cada produto é convertido com trava, então
 * duas APIs (ou o "Criar pelo fluxo" ao mesmo tempo) não gravam as etapas
 * duas vezes. Depois de uma falha, espera uma hora antes de tentar de novo,
 * para não refazer a busca a cada requisição.
 */
export async function convertCompanyFlows(
  prisma: PrismaClient,
  companyId: string,
  now = Date.now(),
): Promise<{ converted: number } | null> {
  if (running.has(companyId)) return null;
  const failed = failedAt.get(companyId);
  if (failed !== undefined && now - failed < RETRY_AFTER_MS) return null;
  running.add(companyId);

  try {
    const [sectors, products] = await Promise.all([
      prisma.companySector.findMany({
        where: { companyId, isActive: true, isProductionStage: true },
        select: { id: true, name: true },
      }),
      prisma.product.findMany({
        where: {
          companyId,
          // O complemento não ganha composição: no PRO ele é um processo
          // marcado (23/12/2026)
          isComplement: false,
          NOT: {
            assemblies: { some: { variationKey: '', blocks: { some: {} } } },
          },
        },
        select: {
          id: true,
          productionStages: true,
          items: {
            select: { id: true, name: true, sectorId: true },
            orderBy: { position: 'asc' },
          },
        },
      }),
    ]);

    let converted = 0;
    for (const product of products) {
      const steps = flowSteps(product.productionStages, product.items, sectors);
      if (!steps.length) continue;
      await prisma.$transaction(async (tx) => {
        await lockProductAssembly(tx, product.id);
        const assembly = await tx.productAssembly.upsert({
          where: {
            productId_variationKey: { productId: product.id, variationKey: '' },
          },
          create: { companyId, productId: product.id, variationKey: '' },
          update: {},
          select: { id: true, _count: { select: { blocks: true } } },
        });
        if (assembly._count.blocks) return;
        await createFlowBlocks(tx, assembly.id, steps);
        converted += 1;
      });
    }
    await ensureComplementProcesses(prisma, companyId);
    await prisma.company.updateMany({
      where: { id: companyId, flowsConvertedAt: null },
      data: { flowsConvertedAt: new Date() },
    });
    failedAt.delete(companyId);
    return { converted };
  } catch (error) {
    // Sem a marca: a próxima tentativa, depois da espera, continua de onde
    // parou
    failedAt.set(companyId, now);
    throw error;
  } finally {
    running.delete(companyId);
  }
}

// As conversões em andamento nesta API e a hora da última falha de cada
// empresa
const running = new Set<string>();
const failedAt = new Map<string, number>();
const RETRY_AFTER_MS = 60 * 60 * 1000;

/**
 * A trava da composição do produto, até o fim da transação: a conversão e o
 * "Criar pelo fluxo" não gravam as etapas do mesmo produto duas vezes.
 */
export async function lockProductAssembly(
  tx: Prisma.TransactionClient,
  productId: string,
) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`assembly:${productId}`}))`;
}
