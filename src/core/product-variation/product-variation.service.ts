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

const PRODUCT_NOT_FOUND = 'Produto não encontrado';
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

  private async variationsOf(db: Prisma.TransactionClient, productId: string) {
    const rows = await db.productVariation.findMany({
      where: { productId },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      select: VARIATION_SELECT,
    });
    return rows.map(toVariation);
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
