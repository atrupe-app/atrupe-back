import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'nestjs-prisma';
import { buildProductListWhere } from '../product/product-list-where.util';
import {
  FromProductFilterDto,
  MoveToMaterialsDto,
} from './dto/from-product.dto';
import { MATERIAL_PAGE_LIMIT } from './dto/material-filter.dto';
import {
  FROM_PRODUCT_SELECT,
  FromProductBlock,
  KNOWN_MATERIAL_SELECT,
  KnownMaterial,
  adoptionChanges,
  blockOf,
  materialFromProduct,
  materialKey,
  materialKeyOf,
  materialPriceOf,
  materialUnitOf,
} from './from-product';
import { materialNumbers } from './material-number';
import { materialCode } from './material-text';

/** O orçamento em aberto: os mesmos status do "onde é usado" do produto. */
const OPEN_QUOTATION = ['OPEN', 'DONE', 'OVERDUE'] as const;

/** Até 500 produtos numa transação só; o prazo padrão é curto. */
const MOVE_TIMEOUT_MS = 30_000;

/** Nome igual desempata pelo id: a página seguinte não repete nem pula. */
const LIST_ORDER = [
  { name: 'asc' },
  { id: 'asc' },
] satisfies Prisma.ProductOrderByWithRelationInput[];

type Skipped = {
  id: string;
  name: string;
  reason:
    | FromProductBlock
    /** Já tinha saído de Produtos quando o pedido chegou. */
    | 'INACTIVE'
    /** Não há material ativo com o nome e a unidade do produto. */
    | 'NOT_SEPARATED'
    /** O produto não volta ativo num setor inativo. */
    | 'SECTOR_INACTIVE';
};

/**
 * Passa produtos para Materiais e desfaz (tela Separar materiais). A empresa
 * é a da sessão: o id de outra é ignorado, como o que não existe.
 *
 * O produto não é apagado, só inativado: os orçamentos e as O.S. antigas e o
 * código do sistema antigo continuam apontando para ele.
 */
@Injectable()
export class MaterialFromProductService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Os produtos ativos, com o motivo de quem não pode passar; ou, com
   * `separated`, os que já passaram.
   */
  async list(
    companyId: string,
    filter: FromProductFilterDto,
    view: { values: boolean },
  ) {
    const page = filter.page ?? 1;
    const limit = Math.min(
      filter.limit ?? MATERIAL_PAGE_LIMIT,
      MATERIAL_PAGE_LIMIT,
    );
    const known = await this.materialsByKey(this.prisma, companyId);
    const where = filter.separated
      ? { id: { in: await this.separatedIds(companyId, known) }, companyId }
      : buildProductListWhere({ companyId });

    const [products, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where,
        select: FROM_PRODUCT_SELECT,
        orderBy: LIST_ORDER,
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.product.count({ where }),
    ]);
    const open = filter.separated
      ? new Map<string, number>()
      : await this.openQuotationsOf(
          companyId,
          products.map((product) => product.id),
        );

    return {
      data: products.map((product) => {
        const [item] = product.items;
        const material = known.get(materialKeyOf(product));
        return {
          id: product.id,
          name: product.name,
          code: product.code,
          sectorId: product.sectorId,
          sector: product.sector.name,
          categoryId: product.categoryId,
          category: product.category.name,
          unit: materialUnitOf(item),
          ...(view.values ? { price: materialPriceOf(item) } : {}),
          openQuotations: open.get(product.id) ?? 0,
          // O material que a conta já tem: o produto entra nele, sem duplicar
          material: material?.active
            ? { id: material.id, code: material.code }
            : null,
          block: filter.separated ? null : blockOf(product),
        };
      }),
      page,
      lastPage: Math.max(1, Math.ceil(total / limit)),
      total,
    };
  }

  /** Passa os produtos marcados. Quem não pode passar volta com o motivo. */
  async move(companyId: string, dto: MoveToMaterialsDto) {
    const directSale = dto.directSale ?? false;

    return this.prisma.$transaction(
      async (tx) => {
        // A numeração trava a empresa: o segundo clique espera o primeiro e
        // já encontra os produtos inativos
        const nextNumber = await materialNumbers(tx, companyId);
        const products = await tx.product.findMany({
          where: { id: { in: dto.productIds }, companyId, isComplement: false },
          select: { ...FROM_PRODUCT_SELECT, fiscalData: true },
          orderBy: LIST_ORDER,
        });
        const known = await this.materialsByKey(tx, companyId);

        const moved: string[] = [];
        const skipped: Skipped[] = [];
        const created = new Map<string, Prisma.MaterialCreateManyInput>();
        for (const product of products) {
          const reason = product.isActive ? blockOf(product) : 'INACTIVE';
          if (reason) {
            skipped.push({ id: product.id, name: product.name, reason });
            continue;
          }
          moved.push(product.id);

          const key = materialKeyOf(product);
          const data = materialFromProduct(product);
          const existing = known.get(key);
          // O cadastro repetido (duas cargas da migração) vira um material só
          const twin = created.get(key);
          if (existing) {
            const changes = adoptionChanges(existing, data, directSale);
            if (Object.keys(changes).length) {
              await tx.material.update({
                where: { id: existing.id },
                data: changes,
              });
              known.set(key, { ...existing, ...changes });
            }
          } else if (twin) {
            twin.price ??= data.price;
          } else {
            const number = nextNumber();
            created.set(key, {
              ...data,
              companyId,
              number,
              code: materialCode(number),
              directSale,
            });
          }
        }

        if (created.size) {
          await tx.material.createMany({ data: [...created.values()] });
        }
        if (moved.length) {
          await tx.product.updateMany({
            where: { id: { in: moved }, companyId },
            // Deixa de ser da migração: a carga repetida acha o produto pelo
            // código do sistema antigo e, com a marca, o reativaria
            data: { isActive: false, isImported: false },
          });
        }
        return { moved: moved.length, created: created.size, skipped };
      },
      { timeout: MOVE_TIMEOUT_MS },
    );
  }

  /**
   * Volta para Produtos. O material sai de linha só quando nada o usa: o que
   * já está numa composição, num orçamento ou no estoque continua ativo.
   */
  async undo(companyId: string, productIds: string[]) {
    return this.prisma.$transaction(
      async (tx) => {
        const products = await tx.product.findMany({
          where: { id: { in: productIds }, companyId, isActive: false },
          select: FROM_PRODUCT_SELECT,
          orderBy: LIST_ORDER,
        });
        const known = await this.materialsByKey(tx, companyId);

        const restored: string[] = [];
        const materials = new Set<string>();
        const skipped: Skipped[] = [];
        for (const product of products) {
          const material = known.get(materialKeyOf(product));
          const reason = !material?.active
            ? 'NOT_SEPARATED'
            : product.sector.isActive
              ? null
              : 'SECTOR_INACTIVE';
          if (reason) {
            skipped.push({ id: product.id, name: product.name, reason });
            continue;
          }
          restored.push(product.id);
          materials.add(material.id);
        }

        const kept = await this.materialsInUse(tx, companyId, [...materials]);
        const free = [...materials].filter((id) => !kept.has(id));
        if (restored.length) {
          await tx.product.updateMany({
            where: { id: { in: restored }, companyId },
            data: { isActive: true },
          });
        }
        if (free.length) {
          await tx.material.updateMany({
            where: { id: { in: free }, companyId },
            data: { active: false },
          });
        }
        return { restored: restored.length, kept: kept.size, skipped };
      },
      { timeout: MOVE_TIMEOUT_MS },
    );
  }

  /** Os materiais da empresa pelo nome e pela unidade. */
  private async materialsByKey(
    db: Prisma.TransactionClient,
    companyId: string,
  ): Promise<Map<string, KnownMaterial>> {
    const materials = await db.material.findMany({
      where: { companyId },
      select: KNOWN_MATERIAL_SELECT,
      // Com o nome repetido, vale o ativo; entre iguais, o mais antigo
      orderBy: [{ active: 'desc' }, { number: 'asc' }],
    });
    const byKey = new Map<string, KnownMaterial>();
    for (const material of materials) {
      const key = materialKey(material.searchName, material.unit);
      if (!byKey.has(key)) byKey.set(key, material);
    }
    return byKey;
  }

  /** O produto inativo que tem um material ativo de mesmo nome e unidade. */
  private async separatedIds(
    companyId: string,
    known: Map<string, KnownMaterial>,
  ): Promise<string[]> {
    const products = await this.prisma.product.findMany({
      where: buildProductListWhere({ companyId, status: 'INACTIVE' }),
      select: {
        id: true,
        name: true,
        items: FROM_PRODUCT_SELECT.items,
      },
    });
    return products
      .filter((product) => known.get(materialKeyOf(product))?.active)
      .map((product) => product.id);
  }

  /**
   * Em quantos orçamentos em aberto cada produto está, como item ou como
   * linha acrescentada. O orçamento com produto inativo não é aprovado, e a
   * tela avisa antes.
   */
  private async openQuotationsOf(
    companyId: string,
    productIds: string[],
  ): Promise<Map<string, number>> {
    if (!productIds.length) return new Map();
    const quotation = {
      companyId,
      isActive: true,
      status: { in: [...OPEN_QUOTATION] },
    } satisfies Prisma.QuotationWhereInput;
    const [items, lines] = await Promise.all([
      this.prisma.quotationProduct.findMany({
        where: { productId: { in: productIds }, quotation },
        select: { productId: true, quotationId: true },
      }),
      this.prisma.quotationItemLine.findMany({
        where: {
          productId: { in: productIds },
          quotationProduct: { quotation },
        },
        select: {
          productId: true,
          quotationProduct: { select: { quotationId: true } },
        },
      }),
    ]);
    const quotations = new Map<string, Set<string>>();
    const add = (productId: string, quotationId: string) =>
      quotations.set(
        productId,
        (quotations.get(productId) ?? new Set()).add(quotationId),
      );
    items.forEach((item) => add(item.productId, item.quotationId));
    lines.forEach((line) =>
      add(line.productId, line.quotationProduct.quotationId),
    );
    return new Map([...quotations].map(([id, set]) => [id, set.size]));
  }

  /** Os materiais que composição, orçamento, estoque ou papel já usam. */
  private async materialsInUse(
    tx: Prisma.TransactionClient,
    companyId: string,
    ids: string[],
  ): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const resource = (id: string) => `material:${id}`;
    const options = await tx.assemblyLineOption.findMany({
      where: { resourceId: { in: ids.map(resource) } },
      select: { resourceId: true },
    });
    const inLines = new Set(options.map((option) => option.resourceId));
    const linked = await tx.material.findMany({
      where: {
        id: { in: ids },
        companyId,
        OR: [
          { variations: { some: {} } },
          { quotationItems: { some: {} } },
          { stockItems: { some: {} } },
          { supplierLinks: { some: {} } },
          { paperVariations: { some: {} } },
        ],
      },
      select: { id: true },
    });
    return new Set([
      ...ids.filter((id) => inLines.has(resource(id))),
      ...linked.map((material) => material.id),
    ]);
  }
}
