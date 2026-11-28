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
