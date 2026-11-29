import { Injectable } from '@nestjs/common';
import { PrismaService } from 'nestjs-prisma';
import { queryTokens } from '../../ai/ai-text-match';
import { HistoryRow, suggestCategory } from './category-suggestion';

const SELECT = {
  description: true,
  natureId: true,
  subCategoryId: true,
  nature: { select: { description: true } },
  subCategory: { select: { description: true, isActive: true } },
} as const;

/**
 * Lê os lançamentos já classificados da empresa (os 300 mais recentes que
 * parecem com a descrição ou são do mesmo fornecedor ou cliente) e devolve
 * a categoria sugerida. Só natureza ativa entra; a categoria inativada sai
 * da sugestão e fica a natureza.
 */
@Injectable()
export class CategorySuggestionService {
  constructor(private readonly prisma: PrismaService) {}

  async suggest(
    companyId: string,
    input: {
      type: 'payable' | 'receivable';
      description?: string;
      partyId?: string;
    },
  ) {
    const description = (input.description ?? '').trim().slice(0, 300);
    const tokens = description ? queryTokens(description) : [];
    if (!tokens.length && !input.partyId) {
      return suggestCategory([], {});
    }
    const text = tokens.map((token) => ({
      description: { contains: token, mode: 'insensitive' as const },
    }));
    const base = {
      companyId,
      natureId: { not: null },
      nature: { isActive: true },
    };
    const options = { orderBy: { createdAt: 'desc' as const }, take: 300 };
    const rows: HistoryRow[] =
      input.type === 'payable'
        ? (
            await this.prisma.payable.findMany({
              where: {
                ...base,
                OR: [
                  ...text,
                  ...(input.partyId ? [{ supplierId: input.partyId }] : []),
                ],
              },
              select: { ...SELECT, supplierId: true },
              ...options,
            })
          ).map((row) => this.toRow(row, row.supplierId))
        : (
            await this.prisma.receivable.findMany({
              where: {
                ...base,
                OR: [
                  ...text,
                  ...(input.partyId ? [{ clientId: input.partyId }] : []),
                ],
              },
              select: { ...SELECT, clientId: true },
              ...options,
            })
          ).map((row) => this.toRow(row, row.clientId));
    return suggestCategory(rows, { description, partyId: input.partyId });
  }

  /**
   * Os lançamentos sem natureza (AF-4), dos mais novos aos mais antigos, cada
   * um com a sugestão do histórico: a tela mostra a lista para aceitar de
   * uma vez. Cancelado fica de fora. Até 100 de cada lado.
   */
  async uncategorized(companyId: string) {
    const where = {
      companyId,
      natureId: null,
      status: { not: 'CANCELED' as const },
    };
    const options = { orderBy: { createdAt: 'desc' as const }, take: 100 };
    const [payables, receivables, payableTotal, receivableTotal] =
      await Promise.all([
        this.prisma.payable.findMany({
          where,
          select: {
            id: true,
            description: true,
            totalAmount: true,
            referenceDate: true,
            supplierId: true,
            supplier: { select: { name: true } },
          },
          ...options,
        }),
        this.prisma.receivable.findMany({
          where,
          select: {
            id: true,
            description: true,
            totalAmount: true,
            referenceDate: true,
            clientId: true,
            client: { select: { name: true } },
          },
          ...options,
        }),
        this.prisma.payable.count({ where }),
        this.prisma.receivable.count({ where }),
      ]);
    const rows = [
      ...payables.map((row) => ({
        type: 'payable' as const,
        id: row.id,
        description: row.description,
        amount: row.totalAmount,
        date: row.referenceDate,
        partyId: row.supplierId,
        party: row.supplier?.name ?? null,
      })),
      ...receivables.map((row) => ({
        type: 'receivable' as const,
        id: row.id,
        description: row.description,
        amount: row.totalAmount,
        date: row.referenceDate,
        partyId: row.clientId,
        party: row.client?.name ?? null,
      })),
    ];
    const data = [];
    for (const { partyId, ...row } of rows) {
      const result = await this.suggest(companyId, {
        type: row.type,
        description: row.description ?? undefined,
        partyId: partyId ?? undefined,
      });
      data.push({
        ...row,
        suggestion: result.suggestion,
        confidence: result.confidence,
        similar: result.similar,
      });
    }
    return { total: payableTotal + receivableTotal, data };
  }

  /**
   * Grava a natureza e a categoria de vários lançamentos de uma vez (AF-4).
   * Só o lançamento da empresa que ainda está sem natureza, e só natureza e
   * categoria ativas da empresa: o resto é pulado.
   */
  async applyMany(
    companyId: string,
    items: {
      type: 'payable' | 'receivable';
      id: string;
      natureId: string;
      subCategoryId?: string | null;
    }[],
  ) {
    const natures = await this.prisma.nature.findMany({
      where: {
        companyId,
        isActive: true,
        id: { in: [...new Set(items.map((item) => item.natureId))] },
      },
      select: {
        id: true,
        level1: true,
        subCategory: { where: { isActive: true }, select: { id: true } },
      },
    });
    const known = new Map(
      natures.map((nature) => [
        nature.id,
        {
          level1: nature.level1,
          subs: new Set(nature.subCategory.map((sub) => sub.id)),
        },
      ]),
    );
    let applied = 0;
    for (const item of items) {
      const nature = known.get(item.natureId);
      if (!nature) continue;
      // Receita (01) só na conta a receber, despesa só na conta a pagar
      const income = nature.level1 === '01';
      if (nature.level1 && income !== (item.type === 'receivable')) continue;
      const subs = nature.subs;
      const data = {
        natureId: item.natureId,
        subCategoryId:
          item.subCategoryId && subs.has(item.subCategoryId)
            ? item.subCategoryId
            : null,
      };
      const where = { id: item.id, companyId, natureId: null };
      const result =
        item.type === 'payable'
          ? await this.prisma.payable.updateMany({ where, data })
          : await this.prisma.receivable.updateMany({ where, data });
      applied += result.count;
    }
    return { applied, requested: items.length };
  }

  private toRow(
    row: {
      description: string | null;
      natureId: string | null;
      subCategoryId: string | null;
      nature: { description: string | null } | null;
      subCategory: { description: string | null; isActive: boolean } | null;
    },
    partyId: string | null,
  ): HistoryRow {
    const active = row.subCategory?.isActive !== false;
    return {
      description: row.description,
      partyId,
      natureId: row.natureId as string,
      natureName: row.nature?.description ?? null,
      subCategoryId: active ? row.subCategoryId : null,
      subCategoryName: active ? (row.subCategory?.description ?? null) : null,
    };
  }
}
