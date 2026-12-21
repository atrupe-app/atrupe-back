import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'nestjs-prisma';
import { COMMERCIAL_FACTOR } from '../assembly/assembly-graph';
import { UnitKind } from '../assembly/engine/types';

export const PRODUCT_NOT_FOUND = 'Produto não encontrado';
export const COMPLEMENT_OF_COMPLEMENT =
  'Um complemento não recebe outros complementos';
export const NOT_A_COMPLEMENT =
  'Um dos itens escolhidos não é um complemento desta empresa';

const COMPLEMENT_SELECT = {
  id: true,
  name: true,
  code: true,
  isActive: true,
  sectorId: true,
  complementFollowsItem: true,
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
  _count: { select: { priceTiers: true, complementOf: true } },
} satisfies Prisma.ProductSelect;

type ComplementRow = Prisma.ProductGetPayload<{
  select: typeof COMPLEMENT_SELECT;
}>;

/** O complemento como a tela lê: o preço em centavos por unidade comercial. */
const toComplement = (row: ComplementRow) => {
  const unitKind = (row.items[0]?.unitKind ?? 'UNITY') as UnitKind;
  const raw = row.items[0]?.unitCost ?? null;
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    isActive: row.isActive,
    sectorId: row.sectorId,
    sector: row.sector?.name ?? '',
    unitKind,
    unitPrice:
      raw === null ? null : Math.round(raw * COMMERCIAL_FACTOR[unitKind]),
    /** A etapa de produção do complemento; nula, não passa pela produção */
    stageSectorId: row.items[0]?.sectorId ?? null,
    stage: row.items[0]?.sector?.name ?? null,
    followsItem: row.complementFollowsItem,
    hasTiers: row._count.priceTiers > 0,
    /** Em quantos produtos este complemento é oferecido */
    usedIn: row._count.complementOf,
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
      where: { companyId, isComplement: true, isActive: true },
      select: COMPLEMENT_SELECT,
      orderBy: { name: 'asc' },
    });
    return { data: rows.map(toComplement) };
  }

  /** Os complementos que o produto oferece, na ordem do cadastro. */
  async list(companyId: string, productId: string) {
    await this.product(companyId, productId);
    const links = await this.prisma.productComplement.findMany({
      where: { productId, complement: { companyId } },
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
        where: { productId, complementId: { notIn: complementIds } },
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

  private async product(companyId: string, productId: string) {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, companyId },
      select: { id: true, isComplement: true },
    });
    if (!product) throw new NotFoundException(PRODUCT_NOT_FOUND);
    return product;
  }
}
