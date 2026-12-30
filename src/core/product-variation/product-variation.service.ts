import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MaterialShape, Prisma } from '@prisma/client';
import { PrismaService } from 'nestjs-prisma';
import { normalizeText } from '../material/material-text';
import { PAPER_SELECT } from '../material/paper';
import {
  PAPER_OF_COMPANY,
  ProductVariationRowDto,
  UpdateProductVariationDto,
} from './dto/product-variation.dto';
import { PriceTierDto, SavePriceTiersDto } from './dto/price-tier.dto';
import { SavePriceTableDto } from './dto/price-table.dto';
import { COMMERCIAL_FACTOR } from '../assembly/assembly-graph';
import { UnitKind } from '../assembly/engine/types';

const PRODUCT_NOT_FOUND = 'Produto não encontrado';
export const PRICE_TABLE_ROW_OF_PRODUCT =
  'Com variações, a tabela é de cada variação';
export const PRICE_TABLE_ROW_REPEATED = 'A mesma variação veio duas vezes';

/** O produto de impressão em folha (gráfica rápida e offset). */
export const isPrintStructure = (structure: string | null | undefined) =>
  structure === 'SHEET' || structure === 'OFFSET';

/**
 * Na gráfica, a variação sem preço não fica à venda (Maicol, 15/12/2026):
 * sem preço próprio, sem preço no produto e sem faixa de quantidade. Com
 * preço no produto, a variação em branco continua valendo o do produto.
 */
export const VARIATION_WITHOUT_PRICE =
  'Esta variação está sem preço e não fica à venda';

export const variationForSale = (input: {
  print: boolean;
  productUnitPrice: number | null;
  unitPrice: number | null;
  tiers: number;
}) =>
  !input.print ||
  input.tiers > 0 ||
  (input.unitPrice ?? input.productUnitPrice ?? 0) > 0;
const VARIATION_NOT_FOUND = 'Variação não encontrada';

const VARIATION_SELECT = {
  id: true,
  name: true,
  unitPrice: true,
  rentalDays: true,
  colors: true,
  // O papel da variação (Papéis no LITE): sem custo nem preço
  paper: { select: PAPER_SELECT },
  _count: { select: { priceTiers: true, assemblies: true } },
} satisfies Prisma.ProductVariationSelect;

type VariationRow = Prisma.ProductVariationGetPayload<{
  select: typeof VARIATION_SELECT;
}>;

const toVariation = (variation: VariationRow) => ({
  id: variation.id,
  name: variation.name,
  unitPrice: variation.unitPrice,
  paper: variation.paper ?? null,
  colors: variation.colors,
  rentalDays: variation.rentalDays,
  hasOwnAssembly: variation._count.assemblies > 0,
  hasOwnTiers: variation._count.priceTiers > 0,
});

/** `undefined` não mexe no papel; nulo solta; o id liga. */
const paperData = (paperId: string | null | undefined) =>
  paperId === undefined ? {} : { paperId };

/** As cores de impressão: `undefined` não mexe; nulo tira. */
const colorsData = (colors: string | null | undefined) =>
  colors === undefined ? {} : { colors };

/** Os dias do período da locação: `undefined` não mexe. */
const rentalData = (rentalDays: number | null | undefined) =>
  rentalDays === undefined ? {} : { rentalDays };

const toTiers = (tiers: { from: number; unitPrice: number }[]) =>
  tiers.map(({ from, unitPrice }) => ({ from, unitPrice }));

/** Nomes sem caixa e sem acento: duas variações não podem coincidir. */
function assertNames(names: string[]) {
  if (names.some((name) => !name)) {
    throw new BadRequestException('Dê um nome para cada variação');
  }
  const keys = names.map(normalizeText);
  if (new Set(keys).size !== keys.length) {
    throw new BadRequestException('Duas variações com o mesmo nome');
  }
}

/**
 * Variações simples do produto (PV-6, já no START) e a tabela de preço por
 * faixa de quantidade (FQ-1 a FQ-4). A empresa é a da sessão: produto de
 * outra empresa responde 404.
 *
 * `values` diz se quem chama tem `values:values:view`. Sem ela, o preço que
 * vier no corpo não é gravado: a tela esconde o preço de quem não o vê, e o
 * que ela devolve não pode apagar o que estava lá.
 */
@Injectable()
export class ProductVariationService {
  constructor(private readonly prisma: PrismaService) {}

  async list(companyId: string, productId: string) {
    await this.findProduct(companyId, productId);
    return { data: await this.variationsOf(this.prisma, productId) };
  }

  /**
   * Substitui a lista: as que vêm com id mantêm a composição e as faixas; as
   * que ficam de fora saem, com a tabela delas.
   */
  async replace(
    companyId: string,
    productId: string,
    rows: ProductVariationRowDto[],
    values: boolean,
  ) {
    const product = await this.findProduct(companyId, productId);
    const names = rows.map((row) => (row.name ?? '').trim());
    assertNames(names);
    if (rows.length && product._count.items > 1) {
      throw new BadRequestException(
        'Variações valem para produto de uma unidade de venda; kit não tem variação.',
      );
    }

    const current = await this.prisma.productVariation.findMany({
      where: { productId },
      select: { id: true, unitPrice: true },
    });
    const byId = new Map(current.map((item) => [item.id, item]));
    for (const row of rows) {
      if (row.id && !byId.has(row.id)) {
        throw new NotFoundException(VARIATION_NOT_FOUND);
      }
    }
    const kept = new Set(rows.map((row) => row.id).filter(Boolean));
    await this.assertPapers(
      companyId,
      rows.map((row) => row.paperId),
    );

    await this.prisma.$transaction(async (tx) => {
      const removed = current
        .map((item) => item.id)
        .filter((id) => !kept.has(id));
      if (removed.length) {
        await tx.productVariation.deleteMany({
          where: { id: { in: removed }, productId },
        });
      }
      for (const [position, row] of rows.entries()) {
        const existing = row.id ? byId.get(row.id) : undefined;
        // Sem a permissão de valores, o preço que estava fica
        const unitPrice = values
          ? (row.unitPrice ?? null)
          : (existing?.unitPrice ?? null);
        if (existing) {
          await tx.productVariation.update({
            where: { id: existing.id },
            data: {
              name: names[position],
              unitPrice,
              position,
              ...paperData(row.paperId),
              ...colorsData(row.colors),
              ...rentalData(row.rentalDays),
            },
          });
        } else {
          await tx.productVariation.create({
            data: {
              productId,
              name: names[position],
              unitPrice,
              position,
              ...paperData(row.paperId),
              ...colorsData(row.colors),
              ...rentalData(row.rentalDays),
            },
          });
        }
      }
    });

    return { data: await this.variationsOf(this.prisma, productId) };
  }

  async update(
    companyId: string,
    productId: string,
    variationId: string,
    dto: UpdateProductVariationDto,
    values: boolean,
  ) {
    await this.findProduct(companyId, productId);
    const variation = await this.findVariation(productId, variationId);
    await this.assertPapers(companyId, [dto.paperId]);

    const data: Prisma.ProductVariationUncheckedUpdateInput = {
      ...paperData(dto.paperId),
      ...colorsData(dto.colors),
      ...rentalData(dto.rentalDays),
    };
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) throw new BadRequestException('Dê um nome à variação');
      const others = await this.prisma.productVariation.findMany({
        where: { productId, id: { not: variation.id } },
        select: { name: true },
      });
      if (
        others.some(
          (other) => normalizeText(other.name) === normalizeText(name),
        )
      ) {
        throw new BadRequestException('Já existe uma variação com esse nome');
      }
      data.name = name;
    }
    if (dto.unitPrice !== undefined && values) data.unitPrice = dto.unitPrice;

    const updated = await this.prisma.productVariation.update({
      where: { id: variation.id },
      data,
      select: VARIATION_SELECT,
    });
    return toVariation(updated);
  }

  /** Remove a variação e a tabela dela (a composição própria vem na 3.4). */
  async remove(companyId: string, productId: string, variationId: string) {
    await this.findProduct(companyId, productId);
    const variation = await this.findVariation(productId, variationId);
    await this.prisma.productVariation.delete({ where: { id: variation.id } });
  }

  /**
   * A tabela do produto, ou a da variação. A variação sem tabela própria usa
   * a do produto (`inherited`).
   */
  async tiers(companyId: string, productId: string, variationId?: string) {
    await this.findProduct(companyId, productId);
    if (variationId) {
      await this.findVariation(productId, variationId);
      const own = await this.tierRows(productId, variationId);
      if (own.length) return { inherited: false, tiers: toTiers(own) };
      return {
        inherited: true,
        tiers: toTiers(await this.tierRows(productId, null)),
      };
    }
    return {
      inherited: false,
      tiers: toTiers(await this.tierRows(productId, null)),
    };
  }

  async saveTiers(
    companyId: string,
    productId: string,
    dto: SavePriceTiersDto,
  ) {
    await this.findProduct(companyId, productId);
    const variationId = dto.variationId ?? null;
    if (variationId) await this.findVariation(productId, variationId);
    if (dto.inherit && !variationId) {
      throw new BadRequestException('Só a variação herda a tabela do produto.');
    }

    const tiers = dto.inherit ? [] : this.sortedTiers(dto.tiers);
    await this.prisma.$transaction(async (tx) => {
      await tx.productPriceTier.deleteMany({
        where: { productId, variationId },
      });
      if (tiers.length) {
        await tx.productPriceTier.createMany({
          data: tiers.map((tier) => ({ ...tier, productId, variationId })),
        });
      }
    });

    return this.tiers(companyId, productId, variationId ?? undefined);
  }

  /**
   * A tabela de preço por quantidade inteira (Maicol, 15/12/2026): uma linha
   * por variação, com o preço dela e as faixas; sem variações, a linha é a
   * do produto. O produto ainda sem tabela recebe, como sugestão, as
   * quantidades do último produto tabelado da empresa.
   */
  async priceTable(companyId: string, productId: string) {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, companyId },
      select: {
        id: true,
        name: true,
        minQuantity: true,
        structure: true,
        items: {
          select: { unitKind: true, unitCost: true },
          orderBy: { position: 'asc' },
        },
        variations: {
          orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
          select: {
            id: true,
            name: true,
            unitPrice: true,
            priceTiers: {
              orderBy: { from: 'asc' },
              select: { from: true, unitPrice: true },
            },
          },
        },
        priceTiers: {
          where: { variationId: null },
          orderBy: { from: 'asc' },
          select: { from: true, unitPrice: true },
        },
      },
    });
    if (!product) throw new NotFoundException(PRODUCT_NOT_FOUND);

    const unitKind = (product.items[0]?.unitKind ?? 'UNITY') as UnitKind;
    const raw = product.items[0]?.unitCost ?? null;
    const rows = product.variations.length
      ? product.variations.map((variation) => ({
          variationId: variation.id as string | null,
          name: variation.name,
          unitPrice: variation.unitPrice,
          tiers: toTiers(variation.priceTiers),
        }))
      : [
          {
            variationId: null as string | null,
            name: product.name,
            unitPrice: null as number | null,
            tiers: toTiers(product.priceTiers),
          },
        ];
    const tabled = rows.some((row) => row.tiers.length > 0);

    return {
      unitKind,
      single: product.items.length <= 1,
      print: isPrintStructure(product.structure),
      minQuantity: product.minQuantity,
      // O preço de venda do produto, em centavos por unidade comercial
      unitPrice:
        raw === null ? null : Math.round(raw * COMMERCIAL_FACTOR[unitKind]),
      rows,
      suggestedQuantities: tabled
        ? []
        : await this.lastTabledQuantities(companyId, productId),
    };
  }

  /** As quantidades do último produto tabelado da empresa, fora este. */
  private async lastTabledQuantities(companyId: string, productId: string) {
    const last = await this.prisma.productPriceTier.findFirst({
      where: { product: { companyId }, productId: { not: productId } },
      orderBy: { createdAt: 'desc' },
      select: { productId: true },
    });
    if (!last) return [];
    const tiers = await this.prisma.productPriceTier.findMany({
      where: { productId: last.productId },
      distinct: ['from'],
      orderBy: { from: 'asc' },
      select: { from: true },
    });
    return tiers.map((tier) => tier.from);
  }

  /**
   * Grava a tabela inteira numa transação: o preço de cada variação que
   * veio, as faixas de cada linha (a linha que veio sem faixas fica sem) e
   * a quantidade mínima. A linha que não veio fica como está.
   */
  async savePriceTable(
    companyId: string,
    productId: string,
    dto: SavePriceTableDto,
  ) {
    await this.findProduct(companyId, productId);
    const variations = await this.prisma.productVariation.findMany({
      where: { productId },
      select: { id: true },
    });
    const known = new Set(variations.map((item) => item.id));
    const keys = dto.rows.map((row) => row.variationId ?? '');
    if (new Set(keys).size !== keys.length) {
      throw new BadRequestException(PRICE_TABLE_ROW_REPEATED);
    }
    const rows = dto.rows.map((row) => {
      const variationId = row.variationId ?? null;
      if (variationId && !known.has(variationId)) {
        throw new NotFoundException(VARIATION_NOT_FOUND);
      }
      if (!variationId && known.size) {
        throw new BadRequestException(PRICE_TABLE_ROW_OF_PRODUCT);
      }
      return {
        variationId,
        unitPrice: row.unitPrice,
        tiers: this.sortedTiers(row.tiers),
      };
    });

    await this.prisma.$transaction(async (tx) => {
      for (const row of rows) {
        if (row.variationId && row.unitPrice !== undefined) {
          await tx.productVariation.update({
            where: { id: row.variationId },
            data: { unitPrice: row.unitPrice },
          });
        }
        await tx.productPriceTier.deleteMany({
          where: { productId, variationId: row.variationId },
        });
        if (row.tiers.length) {
          await tx.productPriceTier.createMany({
            data: row.tiers.map((tier) => ({
              ...tier,
              productId,
              variationId: row.variationId,
            })),
          });
        }
      }
      // É uma tabela ou a outra (Maicol, 23/12/2026): com faixa de
      // quantidade, o preço por tamanho da folha do complemento sai
      if (rows.some((row) => row.tiers.length)) {
        await tx.productFormatPrice.deleteMany({ where: { productId } });
      }
      if (dto.minQuantity !== undefined) {
        await tx.product.update({
          where: { id: productId },
          data: {
            minQuantity:
              dto.minQuantity && dto.minQuantity > 0 ? dto.minQuantity : null,
          },
        });
      }
    });

    return this.priceTable(companyId, productId);
  }

  private sortedTiers(tiers: PriceTierDto[]) {
    const sorted = [...tiers].sort((a, b) => a.from - b.from);
    if (new Set(sorted.map((tier) => tier.from)).size !== sorted.length) {
      throw new BadRequestException('Duas faixas começam na mesma quantidade');
    }
    return sorted.map(({ from, unitPrice }) => ({ from, unitPrice }));
  }

  private tierRows(productId: string, variationId: string | null) {
    return this.prisma.productPriceTier.findMany({
      where: { productId, variationId },
      orderBy: { from: 'asc' },
      select: { from: true, unitPrice: true },
    });
  }

  /**
   * As variações com `forSale`: na gráfica, a que está sem preço não fica à
   * venda, e o orçamento não a oferece. O servidor diz, para a tela não
   * depender de ver o preço.
   */
  private async variationsOf(db: Prisma.TransactionClient, productId: string) {
    const [rows, product] = await Promise.all([
      db.productVariation.findMany({
        where: { productId },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
        select: VARIATION_SELECT,
      }),
      db.product.findUnique({
        where: { id: productId },
        select: {
          structure: true,
          items: {
            select: { unitCost: true },
            orderBy: { position: 'asc' },
            take: 1,
          },
        },
      }),
    ]);
    const print = isPrintStructure(product?.structure);
    const productUnitPrice = product?.items?.[0]?.unitCost ?? null;
    return rows.map((row) => ({
      ...toVariation(row),
      forSale: variationForSale({
        print,
        productUnitPrice,
        unitPrice: row.unitPrice,
        tiers: row._count.priceTiers,
      }),
    }));
  }

  /**
   * O papel da variação (Papéis no LITE, 13/10/2026): um material da
   * empresa com a forma folha. Nulo e ausente não pedem nada.
   */
  private async assertPapers(
    companyId: string,
    paperIds: (string | null | undefined)[],
  ) {
    const ids = [...new Set(paperIds.filter((id): id is string => !!id))];
    if (!ids.length) return;
    const found = await this.prisma.material.count({
      where: { id: { in: ids }, companyId, shape: MaterialShape.SHEET },
    });
    if (found !== ids.length) {
      throw new BadRequestException(PAPER_OF_COMPANY);
    }
  }

  private async findProduct(companyId: string, productId: string) {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, companyId },
      select: { id: true, _count: { select: { items: true } } },
    });
    if (!product) throw new NotFoundException(PRODUCT_NOT_FOUND);
    return product;
  }

  private async findVariation(productId: string, variationId: string) {
    const variation = await this.prisma.productVariation.findFirst({
      where: { id: variationId, productId },
      select: { id: true },
    });
    if (!variation) throw new NotFoundException(VARIATION_NOT_FOUND);
    return variation;
  }
}
