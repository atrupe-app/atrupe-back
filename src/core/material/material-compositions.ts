import { Prisma } from '@prisma/client';

/**
 * O material dentro das composições (produtos e processos): o que o usa e
 * como ele sai quando é inativado. Fica fora do serviço para a inativação
 * do setor usar a mesma regra, na mesma transação (29/12/2026).
 */

/** As opções que usam o material, em qualquer variação. */
export const usesMaterial = (materialId: string) =>
  ({
    OR: [
      { resourceId: `material:${materialId}` },
      { resourceId: { startsWith: `material:${materialId}:` } },
    ],
  }) satisfies Prisma.AssemblyLineOptionWhereInput;

/** O material de um recurso `material:<id>` ou `material:<id>:<variação>`. */
const materialOf = (resourceId: string) =>
  resourceId.startsWith('material:') ? resourceId.split(':')[1] : null;

/**
 * Tira o material das opções das linhas de produtos e processos: a
 * escolhida passa para a próxima opção e a linha que fica sem opção sai.
 * Devolve quantas linhas mudaram.
 */
export async function removeMaterialFromCompositions(
  tx: Pick<Prisma.TransactionClient, 'assemblyLine' | 'assemblyLineOption'>,
  companyId: string,
  materialId: string,
) {
  const lines = await tx.assemblyLine.findMany({
    where: {
      options: { some: usesMaterial(materialId) },
      OR: [{ process: { companyId } }, { block: { assembly: { companyId } } }],
    },
    select: {
      id: true,
      selectedOptionId: true,
      options: {
        orderBy: [{ position: 'asc' }, { id: 'asc' }],
        select: { id: true, resourceId: true },
      },
    },
  });
  for (const line of lines) {
    const rest = line.options.filter(
      (option) => materialOf(option.resourceId) !== materialId,
    );
    if (!rest.length) {
      await tx.assemblyLine.delete({ where: { id: line.id } });
      continue;
    }
    await tx.assemblyLineOption.deleteMany({
      where: { lineId: line.id, ...usesMaterial(materialId) },
    });
    if (
      line.selectedOptionId &&
      !rest.some((option) => option.id === line.selectedOptionId)
    ) {
      await tx.assemblyLine.update({
        where: { id: line.id },
        data: { selectedOptionId: rest[0].id },
      });
    }
  }
  return lines.length;
}

const USAGE_CHUNK = 100;

/**
 * Em quantos produtos e processos cada material é usado, de uma vez: a
 * mesma conta da tela de Materiais ("Onde é usado"), com o produto cuja
 * etapa acompanha um processo que usa o material (CP-21).
 */
export async function materialUsageCounts(
  db: Pick<Prisma.TransactionClient, 'assemblyLine' | 'assemblyBlock'>,
  companyId: string,
  materialIds: string[],
) {
  const usage = new Map(
    materialIds.map((id) => [
      id,
      { products: new Set<string>(), processes: new Set<string>() },
    ]),
  );
  for (let start = 0; start < materialIds.length; start += USAGE_CHUNK) {
    const ids = materialIds.slice(start, start + USAGE_CHUNK);
    const lines = await db.assemblyLine.findMany({
      where: {
        options: { some: { OR: ids.flatMap((id) => usesMaterial(id).OR) } },
        OR: [
          { process: { companyId } },
          { block: { assembly: { companyId, productId: { not: null } } } },
        ],
      },
      select: {
        processId: true,
        block: { select: { assembly: { select: { productId: true } } } },
        options: { select: { resourceId: true } },
      },
    });
    for (const line of lines) {
      const used = new Set(
        line.options.map((option) => materialOf(option.resourceId)),
      );
      for (const id of used) {
        const entry = id ? usage.get(id) : undefined;
        if (!entry) continue;
        if (line.processId) entry.processes.add(line.processId);
        const productId = line.block?.assembly.productId;
        if (productId) entry.products.add(productId);
      }
    }
  }

  const processIds = [
    ...new Set([...usage.values()].flatMap((entry) => [...entry.processes])),
  ];
  const linked = processIds.length
    ? await db.assemblyBlock.findMany({
        where: {
          processId: { in: processIds },
          assembly: { companyId, productId: { not: null } },
        },
        select: {
          processId: true,
          assembly: { select: { productId: true } },
        },
      })
    : [];
  for (const block of linked) {
    const productId = block.assembly.productId;
    if (!block.processId || !productId) continue;
    for (const entry of usage.values()) {
      if (entry.processes.has(block.processId)) entry.products.add(productId);
    }
  }

  return new Map(
    [...usage].map(([id, entry]) => [
      id,
      { products: entry.products.size, processes: entry.processes.size },
    ]),
  );
}
