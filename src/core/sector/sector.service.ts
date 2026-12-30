import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ProductionSetupDto } from './dto/production-setup.dto';
import { CreateSectorDto } from './dto/create-sector.dto';
import { UpdateSectorDto } from './dto/update-sector.dto';
import { PrismaService } from 'nestjs-prisma';
import { SectorFilterDto } from './dto/filter.dto';
import {
  CategoryKind,
  Prisma,
  SectorAllocationCriterion,
  SectorKind,
  SectorNature,
} from '@prisma/client';
import { normalizeText } from '../material/material-text';
import {
  materialUsageCounts,
  removeMaterialFromCompositions,
} from '../material/material-compositions';
import { InactivateSectorDto } from './dto/inactivate-sector.dto';
import {
  baseProductsOfSector,
  createSectorBaseSelection,
} from 'src/seeds/company-base-products';
import { PAPER_LIBRARY } from 'src/seeds/paper-library-base';

export const SECTOR_CONTENTS_UNDECIDED =
  'Este setor tem materiais ou produtos sem destino. Abra a lista de novo e escolha o que fazer com cada um';
export const SECTOR_DESTINATION_NOT_FOUND =
  'O setor de destino não está ativo. Escolha outro setor';
export const SECTOR_PRODUCT_WITHOUT_GROUP =
  'Escolha um grupo do setor de destino, ou crie um, para cada produto que muda de setor';

export const BASE_PRODUCT_NOT_FOUND =
  'Um dos produtos escolhidos não é da lista deste setor';

// Entrega e Cliente Retira são as etapas de entrega do sistema (as mesmas
// de DELIVERY_STAGES na agenda): não nascem como setor de produção
const DELIVERY_NAMES = ['Entrega', 'Cliente Retira'].map(normalizeText);
export const DELIVERY_SECTOR_NAME =
  'Entrega e Cliente Retira são etapas de entrega do sistema e não entram como setor de produção';
export const sectorNameTaken = (name: string) =>
  `Já existe o setor "${name}" fora dos setores de produção. Use outro nome ou ajuste esse setor em Setores`;

type SetupSector = {
  id: string;
  name: string;
  kind: SectorKind;
  isProductionStage: boolean;
  isSystem: boolean;
};

/** O setor da etapa "Seus setores de produção" (o mesmo de productionWhere) */
const isProductionSector = (row: SetupSector) =>
  row.kind === 'PRODUCTION' && row.isProductionStage && !row.isSystem;

@Injectable()
export class SectorService {
  constructor(private readonly prisma: PrismaService) {}

  async create(createSectorDto: CreateSectorDto) {
    const company = await this.prisma.company.findUnique({
      where: { id: createSectorDto.companyId },
    });

    if (!company) {
      throw new NotFoundException('Empresa não encontrada.');
    }

    // Na empresa que já arrumou a ordem, o setor novo entra no fim
    const last = await this.prisma.companySector.aggregate({
      where: { companyId: createSectorDto.companyId },
      _max: { position: true },
    });
    const position = last._max.position ? last._max.position + 1 : 0;

    return this.prisma.companySector.create({
      data: {
        ...createSectorDto,
        position,
      },
    });
  }

  /**
   * A ordem dos setores (Maicol, 28/11/2026): a tela manda a lista inteira
   * na ordem nova. Vale nas listas de setores, no fluxo do produto e no
   * resultado por setor. O id de outra empresa é ignorado.
   */
  async saveOrder(companyId: string, ids: string[]) {
    // Todos os setores da empresa ganham posição: os da lista na ordem nova
    // e, depois deles, os que a tela não mandou (Entrega, Cliente Retira, os
    // filtrados), na ordem de antes. Com posição zero, iriam para o topo
    const all = await this.prisma.companySector.findMany({
      where: { companyId },
      select: { id: true },
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
    });
    const known = new Set(all.map((sector) => sector.id));
    const listed = [...new Set(ids)].filter((id) => known.has(id));
    const chosen = new Set(listed);
    const ordered = [
      ...listed,
      ...all.map((sector) => sector.id).filter((id) => !chosen.has(id)),
    ];
    await this.prisma.$transaction(
      ordered.map((id, index) =>
        this.prisma.companySector.update({
          where: { id },
          data: { position: index + 1 },
        }),
      ),
    );
    return { ordered: listed.length };
  }

  /**
   * Os setores de produção da empresa, para a etapa "Seus setores de
   * produção" (área 9 §4.16; Maicol, 26/11/2026). Entrega e Cliente Retira
   * (do sistema) ficam de fora.
   */
  private productionWhere(companyId: string): Prisma.CompanySectorWhereInput {
    return {
      companyId,
      kind: 'PRODUCTION',
      isProductionStage: true,
      isSystem: false,
    };
  }

  async productionSetup(companyId: string) {
    const [company, sectors] = await Promise.all([
      this.prisma.company.findUnique({
        where: { id: companyId },
        select: { productionSectorsSetAt: true },
      }),
      this.prisma.companySector.findMany({
        where: this.productionWhere(companyId),
        select: { id: true, name: true, icon: true, isActive: true },
        orderBy: [{ position: 'asc' }, { name: 'asc' }],
      }),
    ]);
    return { done: !!company?.productionSectorsSetAt, sectors };
  }

  /** A empresa arrumou os setores na tela de Setores: a etapa não volta. */
  async finishProductionSetup(companyId: string) {
    await this.prisma.company.update({
      where: { id: companyId },
      data: { productionSectorsSetAt: new Date() },
    });
    return this.productionSetup(companyId);
  }

  /**
   * Grava a etapa: os marcados ficam ativos, os demais setores de produção
   * ficam inativos (não se apagam) e os novos nascem como etapa de produção.
   * O nome novo é comparado, sem acento nem maiúsculas, com todos os setores
   * da empresa: o de produção com o mesmo nome (até o inativo) fica ativo, em
   * vez de nascer de novo ou sumir em silêncio; o de mesmo nome fora da
   * produção e os nomes de entrega são recusados.
   */
  async saveProductionSetup(companyId: string, dto: ProductionSetupDto) {
    const all: SetupSector[] = await this.prisma.companySector.findMany({
      where: { companyId },
      select: {
        id: true,
        name: true,
        kind: true,
        isProductionStage: true,
        isSystem: true,
      },
    });
    const existing = all.filter(isProductionSector);
    const active = new Set(dto.activeIds);
    if (dto.activeIds.some((id) => !existing.some((row) => row.id === id))) {
      throw new NotFoundException('Setor não encontrado.');
    }
    const created: { name: string; icon?: string }[] = [];
    const seen = new Set<string>();
    for (const row of dto.newSectors ?? []) {
      const name = normalizeText(row.name);
      // O mesmo nome duas vezes na lista entra uma vez só
      if (!name || seen.has(name)) continue;
      seen.add(name);
      if (DELIVERY_NAMES.includes(name)) {
        throw new BadRequestException(DELIVERY_SECTOR_NAME);
      }
      const sameName = all.filter(
        (other) => normalizeText(other.name) === name,
      );
      const production = sameName.find(isProductionSector);
      if (production) {
        active.add(production.id);
      } else if (sameName.length) {
        throw new BadRequestException(sectorNameTaken(sameName[0].name));
      } else {
        created.push(row);
      }
    }
    if (!active.size && !created.length) {
      throw new BadRequestException(
        'Marque ou crie pelo menos um setor de produção',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.companySector.updateMany({
        where: { ...this.productionWhere(companyId), id: { in: [...active] } },
        data: { isActive: true },
      });
      // Inativar o setor inativa os grupos e os produtos dele, como na tela
      // de Setores (Maicol, 27/11/2026): antes, por aqui, o produto ficava
      // ativo num setor inativo
      const turnedOff = await tx.companySector.findMany({
        where: {
          ...this.productionWhere(companyId),
          id: { notIn: [...active] },
          isActive: true,
        },
        select: { id: true },
      });
      for (const row of turnedOff) await this.inactivateContents(tx, row.id);
      await tx.companySector.updateMany({
        where: {
          ...this.productionWhere(companyId),
          id: { notIn: [...active] },
        },
        data: { isActive: false },
      });
      for (const row of created) {
        await tx.companySector.create({
          data: {
            companyId,
            name: row.name.trim(),
            icon: row.icon || null,
            kind: 'PRODUCTION',
            isProductionStage: true,
            isActive: true,
          },
        });
      }
      await tx.company.update({
        where: { id: companyId },
        data: { productionSectorsSetAt: new Date() },
      });
    });
    return this.productionSetup(companyId);
  }

  async findAllWithProducts(companyId: string) {
    return this.prisma.companySector.findMany({
      where: {
        isActive: true,
        isSystem: false,
        companyId: companyId,
        product: {
          some: {}, // Garante que só retorna setores que possuem pelo menos um produto cadastrado
        },
      },
      select: {
        id: true,
        name: true,
        icon: true,
        color: true,
      },
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
    });
  }

  async findAll(filter: SectorFilterDto) {
    try {
      let where: Prisma.CompanySectorWhereInput = { isSystem: false };

      if (filter.companyId) {
        where = { ...where, companyId: filter.companyId };
      }

      if (filter.isProductionStage !== undefined) {
        where = { ...where, isProductionStage: filter.isProductionStage };
      }
      const [total, sectors] = await this.prisma.$transaction([
        this.prisma.companySector.count({ where }),
        this.prisma.companySector.findMany({
          where: where,
          take: +filter.limit,
          skip: (+filter.page - 1) * +filter.limit,
          orderBy: [
            {
              kind: 'asc',
            },
            {
              isActive: 'desc', // true (1) vem antes de false (0)
            },
            {
              position: 'asc',
            },
            {
              name: 'asc',
            },
          ],
        }),
      ]);

      return {
        total,
        lastPage: Math.ceil(total / +filter.limit),
        data: sectors,
      };
    } catch (e) {
      console.error(e);
      throw e;
    }
  }

  findOne(id: string) {
    return this.prisma.companySector.findFirst({ where: { id: id } });
  }

  /**
   * Inativar o setor inativa os grupos e os produtos dele. Reativar o setor
   * não os traz de volta: quem quiser reativa à mão (Maicol, 27/11/2026).
   */
  private async inactivateContents(
    db: Pick<Prisma.TransactionClient, 'category' | 'product'>,
    id: string,
  ) {
    await db.category.updateMany({
      where: { sectorId: id, isActive: true },
      data: { isActive: false },
    });
    // Os produtos do setor e os dos grupos do setor
    await db.product.updateMany({
      where: { ...this.ownProducts(id), isActive: true },
      data: { isActive: false },
    });
    // O produto de outro setor que passa por este perde a etapa, sem mais
    // nenhuma mudança (Maicol, 27/11/2026). A cobrança ligada a este setor
    // continua nele: o resultado por setor lê o setor da cobrança, e a venda
    // do passado não muda de setor quando ele é inativado
    const passing = await db.product.findMany({
      where: this.passingProducts(id),
      select: { id: true, productionStages: true },
    });
    for (const product of passing) {
      const stages = Array.isArray(product.productionStages)
        ? (product.productionStages as { id?: string }[])
        : [];
      const kept = stages.filter((stage) => stage?.id !== id);
      await db.product.update({
        where: { id: product.id },
        data: {
          productionStages: kept.length
            ? (kept as Prisma.InputJsonValue)
            : Prisma.DbNull,
        },
      });
    }
  }

  /** Os produtos do setor e os dos grupos do setor. */
  private ownProducts(id: string): Prisma.ProductWhereInput {
    return { OR: [{ sectorId: id }, { category: { sectorId: id } }] };
  }

  /** Os produtos de outros setores que têm este setor como etapa. */
  private passingProducts(id: string): Prisma.ProductWhereInput {
    return {
      NOT: this.ownProducts(id),
      productionStages: { array_contains: [{ id }] },
    };
  }

  /**
   * O que inativar o setor muda, para a janela da tela (29/12/2026): os
   * materiais e os produtos ativos dele, pelo nome, os produtos de outros
   * setores que perdem a etapa, os grupos que ficam inativos e os setores
   * (com os grupos) que podem receber o que for movido. As duas contagens
   * continuam para a tela que ainda só mostra os números.
   */
  async inactivationImpact(id: string) {
    const sector = await this.prisma.companySector.findUnique({
      where: { id },
      select: { companyId: true },
    });
    if (!sector) throw new NotFoundException('Setor não encontrado');
    const { companyId } = sector;

    const [materials, products, passing, groups, destinations] =
      await Promise.all([
        this.prisma.material.findMany({
          where: { sectorId: id, active: true },
          select: { id: true, code: true, name: true },
          orderBy: { name: 'asc' },
        }),
        this.prisma.product.findMany({
          where: { ...this.ownProducts(id), isActive: true },
          select: {
            id: true,
            code: true,
            name: true,
            category: { select: { name: true } },
          },
          orderBy: { name: 'asc' },
        }),
        this.prisma.product.findMany({
          where: { ...this.passingProducts(id), isActive: true },
          select: {
            id: true,
            name: true,
            sector: { select: { name: true } },
          },
          orderBy: { name: 'asc' },
        }),
        this.prisma.category.findMany({
          where: { sectorId: id, isActive: true },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        }),
        this.prisma.companySector.findMany({
          where: {
            companyId,
            isActive: true,
            isSystem: false,
            id: { not: id },
          },
          select: {
            id: true,
            name: true,
            Category: {
              where: { isActive: true, kind: CategoryKind.PRODUCT },
              select: { id: true, name: true },
              orderBy: { name: 'asc' },
            },
          },
          orderBy: [{ position: 'asc' }, { name: 'asc' }],
        }),
      ]);
    const usage = await materialUsageCounts(
      this.prisma,
      companyId,
      materials.map((material) => material.id),
    );

    return {
      ownProducts: products.length,
      passingProducts: passing.length,
      materials: materials.map((material) => ({
        ...material,
        usedInProducts: usage.get(material.id)?.products ?? 0,
        usedInProcesses: usage.get(material.id)?.processes ?? 0,
      })),
      products: products.map(({ category, ...product }) => ({
        ...product,
        group: category?.name ?? '',
      })),
      passing: passing.map((product) => ({
        id: product.id,
        name: product.name,
        sector: product.sector?.name ?? '',
      })),
      groups,
      destinations: destinations.map(({ Category: groups, ...row }) => ({
        ...row,
        groups,
      })),
    };
  }

  /**
   * Inativa o setor com o destino de cada material e produto dele (Maicol,
   * 29/12/2026). O que tem `sectorId` muda de setor e continua ativo: o
   * produto entra num grupo do setor novo, um que existe ou um criado aqui.
   * O resto é inativado junto: o material sai das composições, como quando
   * é inativado em Materiais. Material ou produto ativo do setor sem destino
   * no corpo recusa tudo: a tela mostra a lista de novo. Os grupos do setor
   * ficam inativos e os produtos de outros setores perdem a etapa, como
   * antes.
   */
  async inactivate(id: string, dto: InactivateSectorDto) {
    const sector = await this.prisma.companySector.findUnique({
      where: { id },
      select: { companyId: true, isActive: true },
    });
    if (!sector) throw new NotFoundException('Setor não encontrado');
    const { companyId } = sector;

    const [materials, products, destinations] = await Promise.all([
      this.prisma.material.findMany({
        where: { sectorId: id, active: true },
        select: { id: true },
      }),
      this.prisma.product.findMany({
        where: { ...this.ownProducts(id), isActive: true },
        select: { id: true },
      }),
      this.prisma.companySector.findMany({
        where: { companyId, isActive: true, isSystem: false, id: { not: id } },
        select: {
          id: true,
          Category: {
            where: { isActive: true, kind: CategoryKind.PRODUCT },
            select: { id: true, name: true },
          },
        },
      }),
    ]);

    // Só o que ainda é do setor e está ativo: a linha de quem já saiu (outra
    // aba, outra pessoa) é ignorada
    const materialChoice = new Map(dto.materials.map((row) => [row.id, row]));
    const productChoice = new Map(dto.products.map((row) => [row.id, row]));
    const undecided =
      materials.filter((row) => !materialChoice.has(row.id)).length +
      products.filter((row) => !productChoice.has(row.id)).length;
    if (undecided) throw new BadRequestException(SECTOR_CONTENTS_UNDECIDED);

    const destination = new Map(destinations.map((row) => [row.id, row]));
    const movedMaterials = materials.flatMap((row) => {
      const sectorId = materialChoice.get(row.id)?.sectorId;
      return sectorId ? [{ id: row.id, sectorId }] : [];
    });
    const movedProducts = products.flatMap((row) => {
      const choice = productChoice.get(row.id);
      return choice?.sectorId ? [{ ...choice, sectorId: choice.sectorId }] : [];
    });
    for (const row of [...movedMaterials, ...movedProducts]) {
      if (!destination.has(row.sectorId)) {
        throw new BadRequestException(SECTOR_DESTINATION_NOT_FOUND);
      }
    }
    for (const row of movedProducts) {
      const groups = destination.get(row.sectorId)?.Category ?? [];
      const known =
        !!row.categoryId && groups.some((group) => group.id === row.categoryId);
      if (!known && !row.newGroup?.trim()) {
        throw new BadRequestException(SECTOR_PRODUCT_WITHOUT_GROUP);
      }
    }
    const inactivatedMaterials = materials.filter(
      (row) => !materialChoice.get(row.id)?.sectorId,
    );

    return this.prisma.$transaction(async (tx) => {
      for (const row of movedMaterials) {
        await tx.material.update({
          where: { id: row.id },
          data: { sectorId: row.sectorId },
        });
      }
      for (const row of inactivatedMaterials) {
        await removeMaterialFromCompositions(tx, companyId, row.id);
        await tx.material.update({
          where: { id: row.id },
          data: { active: false },
        });
      }

      // O grupo novo é criado uma vez por setor e nome; o nome de um grupo
      // ativo do setor (sem acento nem caixa) usa o que já existe
      const groupIds = new Map<string, string>();
      const groupOf = async (row: (typeof movedProducts)[number]) => {
        const groups = destination.get(row.sectorId)?.Category ?? [];
        if (row.categoryId && groups.some((g) => g.id === row.categoryId)) {
          return row.categoryId;
        }
        const name = (row.newGroup ?? '').trim();
        const key = `${row.sectorId}:${normalizeText(name)}`;
        const same = groups.find(
          (group) => normalizeText(group.name) === normalizeText(name),
        );
        if (same) return same.id;
        if (!groupIds.has(key)) {
          const created = await tx.category.create({
            data: {
              name,
              kind: CategoryKind.PRODUCT,
              companyId,
              sectorId: row.sectorId,
            },
            select: { id: true },
          });
          groupIds.set(key, created.id);
        }
        return groupIds.get(key) as string;
      };
      for (const row of movedProducts) {
        await tx.product.update({
          where: { id: row.id },
          data: { sectorId: row.sectorId, categoryId: await groupOf(row) },
        });
      }

      // O que ficou no setor é inativado; o produto que saiu dele perde a
      // etapa deste setor, como os outros que só passavam por aqui
      await this.inactivateContents(tx, id);
      const updated = await tx.companySector.update({
        where: { id },
        data: { isActive: false },
      });
      return {
        sector: updated,
        movedMaterials: movedMaterials.length,
        inactivatedMaterials: inactivatedMaterials.length,
        movedProducts: movedProducts.length,
        inactivatedProducts: products.length - movedProducts.length,
      };
    });
  }

  /**
   * A lista de produtos de fábrica do setor, que aparece uma vez só, na
   * primeira ativação. Setor criado pela empresa e setor de conta antiga não
   * têm lista.
   */
  async baseProducts(id: string) {
    const sector = await this.prisma.companySector.findUnique({
      where: { id },
      select: { baseName: true, baseProductsOfferedAt: true },
    });
    if (!sector) throw new NotFoundException('Setor não encontrado.');
    const pending = !!sector.baseName && !sector.baseProductsOfferedAt;
    return {
      pending,
      products: pending ? baseProductsOfSector(sector.baseName as string) : [],
      // A biblioteca de papéis tem papéis deste setor (23/12/2026): a tela
      // oferece a importação logo depois da ativação, no LITE
      papers:
        pending &&
        PAPER_LIBRARY.some((paper) => paper.sector === sector.baseName),
    };
  }

  /**
   * Ativa o setor. Na primeira vez, cria os produtos de fábrica escolhidos
   * (só eles) e marca a lista como oferecida; depois disso, só ativa.
   */
  async activate(id: string, codes: string[]) {
    const sector = await this.prisma.companySector.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        companyId: true,
        baseName: true,
        baseProductsOfferedAt: true,
      },
    });
    if (!sector) throw new NotFoundException('Setor não encontrado.');
    const pending = !!sector.baseName && !sector.baseProductsOfferedAt;
    if (pending) {
      const offered = new Set(
        baseProductsOfSector(sector.baseName as string).map((row) => row.code),
      );
      if (codes.some((code) => !offered.has(code))) {
        throw new BadRequestException(BASE_PRODUCT_NOT_FOUND);
      }
    }
    return this.prisma.$transaction(async (tx) => {
      const created = pending
        ? await createSectorBaseSelection(tx, sector.companyId, sector, codes)
        : { products: 0 };
      const updated = await tx.companySector.update({
        where: { id },
        data: {
          isActive: true,
          ...(pending ? { baseProductsOfferedAt: new Date() } : {}),
        },
      });
      return { sector: updated, createdProducts: created.products };
    });
  }

  async update(id: string, updateSectorDto: UpdateSectorDto) {
    if (updateSectorDto !== undefined && updateSectorDto.isActive === false) {
      await this.inactivateContents(this.prisma, id);
    }

    const data: Prisma.CompanySectorUncheckedUpdateInput = {
      ...updateSectorDto,
    };
    // O setor administrativo não tem rateio entre equipamentos: o custo dele
    // vai inteiro para o total administrativo. O rateio volta ao padrão; o
    // percentual que ele recebia na Distribuição é zerado pela base de
    // custos, quando ela existir.
    if (updateSectorDto?.nature === SectorNature.ADMINISTRATIVE) {
      data.allocationCriterion = SectorAllocationCriterion.ACQUISITION_VALUE;
      data.allocationPercentages = Prisma.DbNull;
      data.allocationPreviousCriterion = null;
      data.allocationOutdated = false;
      // O administrativo não recebe distribuição (BC-7)
      data.distributionPercentage = 0;
    }

    return await this.prisma.companySector.update({
      where: { id: id },
      data,
    });
  }

  async remove(id: string) {
    // Inativar categorias relacionadas ao setor quando o setor for removido
    await this.prisma.category.updateMany({
      where: {
        sectorId: id,
        isActive: true, // Só inativa categorias que estão ativas
      },
      data: {
        isActive: false,
      },
    });

    // Inativar produtos diretamente associados ao setor
    await this.prisma.product.updateMany({
      where: {
        sectorId: id,
        isActive: true, // Só inativa produtos que estão ativos
      },
      data: {
        isActive: false,
      },
    });

    // Inativar produtos das categorias associadas ao setor
    await this.prisma.product.updateMany({
      where: {
        category: {
          sectorId: id,
        },
        isActive: true, // Só inativa produtos que estão ativos
      },
      data: {
        isActive: false,
      },
    });

    return this.prisma.companySector.update({
      where: { id: id },
      data: { isActive: false },
    });
  }
}
