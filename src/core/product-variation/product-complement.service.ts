import { closedPriceOf } from '../assembly/closed-price';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'nestjs-prisma';
import { COMMERCIAL_FACTOR } from '../assembly/assembly-graph';
import { UnitKind } from '../assembly/engine/types';
import { sheetFormatKey, sheetFormatKeyLabel } from '../material/paper';
import { FormatPriceDto } from './dto/product-complement.dto';

export const PRODUCT_NOT_FOUND = 'Produto não encontrado';
export const COMPLEMENT_OF_COMPLEMENT =
  'Um complemento não recebe outros complementos';
export const NOT_A_COMPLEMENT =
  'Um dos itens escolhidos não é um complemento desta empresa';
export const COMPLEMENT_NOT_FOUND = 'Complemento não encontrado';
export const FORMAT_REPEATED = 'O mesmo tamanho de folha veio duas vezes';

// A ordem da tabela: os padrões, do menor para o maior, e depois as medidas
const FORMAT_ORDER = ['A4', 'A3', 'SRA3', 'A3_PLUS'];
const formatRank = (format: string) => {
  const index = FORMAT_ORDER.indexOf(format);
  return index >= 0 ? index : FORMAT_ORDER.length;
};

const COMPLEMENT_SELECT = {
  id: true,
  name: true,
  code: true,
  isActive: true,
  sectorId: true,
  complementFollowsItem: true,
  complementLengthBy: true,
  sector: { select: { name: true } },
  items: {
    orderBy: { position: 'asc' },
    take: 1,
    select: {
      unitKind: true,
      unitCost: true,
      sectorId: true,
      sector: { select: { name: true } },
    },
  },
  complementProcess: {
    select: { isActive: true, closedPrice: true, complementApprovedAt: true },
  },
  // Um produto de gráfica (impresso em folha) que oferece este complemento:
  // só nele o preço por tamanho da folha tem uso (Maicol, 29/12/2026)
  complementOf: {
    where: { product: { structure: { in: ['SHEET', 'OFFSET'] } } },
    take: 1,
    select: { id: true },
  },
  _count: {
    select: { priceTiers: true, formatPrices: true, complementOf: true },
  },
} satisfies Prisma.ProductSelect;

type ComplementRow = Prisma.ProductGetPayload<{
  select: typeof COMPLEMENT_SELECT;
}>;

/**
 * O que é oferecido: o cadastro de venda ativo cujo processo, quando existe
 * (PRO), também está ativo. O processo inativo sai da lista do produto e do
 * pedido (PAD-7; Maicol, 30/12/2026). O vínculo fica guardado: reativado, o
 * processo volta aos produtos que o ofereciam.
 */
const OFFERED: Prisma.ProductWhereInput = {
  isActive: true,
  OR: [{ complementProcess: null }, { complementProcess: { isActive: true } }],
};

const closedFieldOf = (
  process: { isActive: boolean; closedPrice: unknown } | null,
) => {
  const config = process?.isActive ? closedPriceOf(process.closedPrice) : null;
  return config
    ? {
        name: config.fieldName,
        limit: config.limit,
        from: config.tiers[0].from,
      }
    : null;
};

/** O complemento como a tela lê: o preço em centavos por unidade comercial. */
const toComplement = (row: ComplementRow) => {
  const unitKind = (row.items[0]?.unitKind ?? 'UNITY') as UnitKind;
  const raw = row.items[0]?.unitCost ?? null;
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    isActive: row.isActive && (row.complementProcess?.isActive ?? true),
    sectorId: row.sectorId,
    sector: row.sector?.name ?? '',
    unitKind,
    unitPrice:
      raw === null ? null : Math.round(raw * COMMERCIAL_FACTOR[unitKind]),
    /** A etapa de produção do complemento; nula, não passa pela produção */
    stageSectorId: row.items[0]?.sectorId ?? null,
    stage: row.items[0]?.sector?.name ?? null,
    followsItem: row.complementFollowsItem,
    /** O que o metro linear conta na medida do item: largura ou perímetro */
    lengthBy: row.complementLengthBy,
    hasTiers: row._count.priceTiers > 0,
    /** Tem preço por tamanho da folha (23/12/2026) */
    hasFormatPrices: row._count.formatPrices > 0,
    /**
     * Valor fechado por faixa (PRO, 23/12/2026): o campo que a venda
     * preenche e o limite dele; nulo, o complemento não tem a tabela
     */
    closedField: closedFieldOf(row.complementProcess),
    /**
     * O preço sai da composição do processo (PRO): o tabelado não é o que
     * será cobrado, e as telas não o mostram (30/12/2026). A mesma condição
     * da venda (quotation-lines): processo ativo e marcado para cobrar por ela
     */
    byComposition: !!(
      row.complementProcess?.isActive &&
      row.complementProcess.complementApprovedAt
    ),
    /** Em quantos produtos este complemento é oferecido */
    usedIn: row._count.complementOf,
    /** É oferecido por algum produto de gráfica: o tamanho vem do papel */
    inPrintProduct: row.complementOf.length > 0,
  };
};

/**
 * Complementos do produto (Maicol, 20/12/2026): o que se acrescenta a um
 * item depois de lançado, como o acabamento do legado, mas ligado ao produto
 * e não ao setor. O complemento é criado dentro de um produto, fica salvo e
 * serve a outros; é um registro só, com um preço só. Por baixo usa o cadastro
 * de produto (marcado como complemento), para ter a mesma tabela de preço e,
 * no PRO, a composição com o custo.
 */
@Injectable()
export class ProductComplementService {
  constructor(private readonly prisma: PrismaService) {}

  /** Todos os complementos da empresa, para acrescentar a um produto. */
  async all(companyId: string) {
    const rows = await this.prisma.product.findMany({
      where: { companyId, isComplement: true, ...OFFERED },
      select: COMPLEMENT_SELECT,
      orderBy: { name: 'asc' },
    });
    return { data: rows.map(toComplement) };
  }

  /** Os complementos que o produto oferece, na ordem do cadastro. */
  async list(companyId: string, productId: string) {
    await this.product(companyId, productId);
    const links = await this.prisma.productComplement.findMany({
      where: { productId, complement: { companyId, ...OFFERED } },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      select: { complement: { select: COMPLEMENT_SELECT } },
    });
    return { data: links.map((link) => toComplement(link.complement)) };
  }

  /** Grava a lista inteira: o que não veio deixa de ser oferecido. */
  async replace(companyId: string, productId: string, complementIds: string[]) {
    const product = await this.product(companyId, productId);
    if (product.isComplement) {
      throw new BadRequestException(COMPLEMENT_OF_COMPLEMENT);
    }
    if (complementIds.length) {
      const found = await this.prisma.product.count({
        where: { companyId, isComplement: true, id: { in: complementIds } },
      });
      if (found !== complementIds.length) {
        throw new BadRequestException(NOT_A_COMPLEMENT);
      }
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.productComplement.deleteMany({
        where: {
          productId,
          complementId: { notIn: complementIds },
          // O inativo não aparece na lista que a tela grava: o vínculo dele
          // fica, para voltar quando for reativado
          complement: OFFERED,
        },
      });
      for (const [position, complementId] of complementIds.entries()) {
        await tx.productComplement.upsert({
          where: { productId_complementId: { productId, complementId } },
          create: { productId, complementId, position },
          update: { position },
        });
      }
    });
    return this.list(companyId, productId);
  }

  /**
   * A tabela por tamanho da folha (Maicol, 23/12/2026): os tamanhos dos
   * papéis da empresa, cada um com o preço do complemento, ou nulo. O tamanho
   * com preço cujo papel saiu do cadastro continua na lista.
   */
  async formatPrices(companyId: string, complementId: string) {
    const complement = await this.complement(companyId, complementId);
    const [papers, prices] = await Promise.all([
      this.prisma.material.findMany({
        where: { companyId, active: true, shape: 'SHEET' },
        select: { sheetFormat: true, sheetWidth: true, sheetHeight: true },
      }),
      this.prisma.productFormatPrice.findMany({
        where: { productId: complementId },
        select: { format: true, unitPrice: true },
      }),
    ]);
    const priceOf = new Map(prices.map((row) => [row.format, row.unitPrice]));
    const formats = new Set<string>(priceOf.keys());
    for (const paper of papers) {
      const key = sheetFormatKey(paper);
      if (key) formats.add(key);
    }
    const rows = [...formats]
      .sort(
        (a, b) =>
          formatRank(a) - formatRank(b) ||
          a.localeCompare(b, 'pt-BR', { numeric: true }),
      )
      .map((format) => ({
        format,
        label: sheetFormatKeyLabel(format),
        unitPrice: priceOf.get(format) ?? null,
      }));
    return {
      data: {
        id: complement.id,
        name: complement.name,
        hasTiers: complement._count.priceTiers > 0,
        rows,
      },
    };
  }

  /**
   * Grava a tabela inteira: o tamanho sem preço sai. É uma tabela ou a
   * outra: com preço por tamanho, a faixa de quantidade do complemento sai.
   */
  async saveFormatPrices(
    companyId: string,
    complementId: string,
    rows: FormatPriceDto[],
  ) {
    await this.complement(companyId, complementId);
    const formats = rows.map((row) => row.format);
    if (new Set(formats).size !== formats.length) {
      throw new BadRequestException(FORMAT_REPEATED);
    }
    const priced = rows.filter(
      (row): row is FormatPriceDto & { unitPrice: number } =>
        typeof row.unitPrice === 'number',
    );
    await this.prisma.$transaction(async (tx) => {
      await tx.productFormatPrice.deleteMany({
        where: { productId: complementId },
      });
      if (!priced.length) return;
      await tx.productFormatPrice.createMany({
        data: priced.map((row) => ({
          productId: complementId,
          format: row.format,
          unitPrice: row.unitPrice,
        })),
      });
      await tx.productPriceTier.deleteMany({
        where: { productId: complementId },
      });
    });
    return this.formatPrices(companyId, complementId);
  }

  private async complement(companyId: string, complementId: string) {
    const complement = await this.prisma.product.findFirst({
      where: { id: complementId, companyId, isComplement: true },
      select: {
        id: true,
        name: true,
        _count: { select: { priceTiers: true } },
      },
    });
    if (!complement) throw new NotFoundException(COMPLEMENT_NOT_FOUND);
    return complement;
  }

  private async product(companyId: string, productId: string) {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, companyId },
      select: { id: true, isComplement: true },
    });
    if (!product) throw new NotFoundException(PRODUCT_NOT_FOUND);
    return product;
  }
}
