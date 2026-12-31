import { Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'nestjs-prisma';
import { CostBaseSnapshotService } from '../cost-base/cost-base-snapshot.service';
import {
  normalizeText,
  UNIT_SYMBOL,
  variationName,
} from '../material/material-text';
import { EngineOption, ResourceKind } from './engine/types';
import { parseDigitalPrinter, printPairOf } from '../print/digital';
import { groupModeRef, modeSlug, parseGroupRef } from '../asset/group-cost';

/** Teto de itens por página das listagens novas (SEG-2). */
export const RESOURCE_PAGE_LIMIT = 100;

/**
 * Um recurso que a linha pode usar (CP-3, IP-31), com custo e venda do
 * cadastro. A medida da folha e a do perfil vão em milímetros, como o
 * cadastro guarda.
 */
export type AssemblyResource = {
  resourceId: string;
  kind: ResourceKind;
  name: string;
  unit: string;
  unitCost: number;
  unitSale: number | null;
  sheet?: { width: number; height: number; wholeSheets: boolean };
  profile?: { x: number; y: number; barLength: number | null };
  weight?: number;
  /** O tipo do material, como na lista de Materiais: o filtro da composição. */
  materialType?: MaterialType;
  /** A marca e a cor, no recurso que é uma variação */
  brand?: string;
  color?: string;
  /**
   * O material inteiro, com as variações dele (Maicol, 31/12/2026): a linha
   * aponta para ele e o vendedor escolhe a marca e a cor na venda. O custo e
   * o preço aqui são os da primeira, para a conta do cadastro.
   */
  variations?: AssemblyResource[];
};

export type MaterialType = 'papel' | 'chapa' | 'perfil' | 'outros';

/** O papel é a folha com formato (A4, SRA3…); a chapa, a folha sem ele. */
export const materialTypeOf = (material: {
  shape: string | null;
  sheetFormat: string | null;
}): MaterialType =>
  material.sheetFormat
    ? 'papel'
    : material.shape === 'SHEET'
      ? 'chapa'
      : material.shape === 'PROFILE'
        ? 'perfil'
        : 'outros';

export type ResourceFilter = {
  kind?: ResourceKind;
  search?: string;
  unit?: string;
  page?: number;
  limit?: number;
};

const MATERIAL_SELECT = {
  id: true,
  name: true,
  unit: true,
  cost: true,
  price: true,
  shape: true,
  sheetFormat: true,
  profileX: true,
  profileY: true,
  barLength: true,
  sheetWidth: true,
  sheetHeight: true,
  wholeSheets: true,
  weight: true,
  variations: {
    orderBy: [{ createdAt: 'asc' }, { brand: 'asc' }, { color: 'asc' }],
    select: { id: true, brand: true, color: true, cost: true, price: true },
  },
} satisfies Prisma.MaterialSelect;

type MaterialRow = Prisma.MaterialGetPayload<{
  select: typeof MATERIAL_SELECT;
}>;

/**
 * O material; com variações (MT-3), o material inteiro, em que a venda
 * escolhe, e também um recurso por variação, para fixar uma delas.
 */
const materialResources = (material: MaterialRow): AssemblyResource[] => {
  const extra = {
    ...(material.shape === 'PROFILE' && material.profileX && material.profileY
      ? {
          profile: {
            x: material.profileX,
            y: material.profileY,
            barLength: material.barLength ?? null,
          },
        }
      : {}),
    ...(material.shape === 'SHEET' &&
    material.sheetWidth &&
    material.sheetHeight
      ? {
          sheet: {
            width: material.sheetWidth,
            height: material.sheetHeight,
            wholeSheets: material.wholeSheets,
          },
        }
      : {}),
    ...(material.weight ? { weight: material.weight } : {}),
    materialType: materialTypeOf(material),
  };
  const unit = UNIT_SYMBOL[material.unit];
  if (material.variations.length) {
    const variations = material.variations.map((variation) => ({
      resourceId: `material:${material.id}:${variation.id}`,
      kind: 'MATERIAL' as const,
      name: variationName(material.name, variation),
      unit,
      unitCost: variation.cost ?? 0,
      unitSale: variation.price ?? null,
      brand: variation.brand,
      color: variation.color,
      ...extra,
    }));
    return [
      {
        ...variations[0],
        resourceId: `material:${material.id}`,
        name: material.name,
        brand: undefined,
        color: undefined,
        variations,
      },
      ...variations,
    ];
  }
  return [
    {
      resourceId: `material:${material.id}`,
      kind: 'MATERIAL',
      name: material.name,
      unit,
      unitCost: material.cost ?? 0,
      unitSale: material.price ?? null,
      ...extra,
    },
  ];
};

type SectorRow = {
  id: string;
  name: string;
  saleUnit: string;
  hourCost: number | null;
  hourSale: number | null;
};

/**
 * A mão de obra do setor, por minuto: custo-hora ÷ 60 (o da base de custos,
 * quando ela já calcula) e hora vendida ÷ 60.
 */
const laborResource = (
  sector: SectorRow,
  hourCosts: Map<string, number>,
): AssemblyResource => ({
  resourceId: `labor:${sector.id}`,
  kind: 'LABOR',
  name: `Mão de obra · ${sector.name}`,
  unit: 'min',
  unitCost: (hourCosts.get(sector.id) ?? sector.hourCost ?? 0) / 60,
  unitSale: sector.hourSale === null ? null : sector.hourSale / 60,
});

type Rates = Awaited<ReturnType<CostBaseSnapshotService['ratesOf']>>;

const NO_RATES: Rates = { hourCosts: new Map(), machines: [] };

/**
 * A máquina como recurso (CP-21): a configuração produtiva do patrimônio, ou
 * o grupo de bens equivalentes como um recurso só (P-28), com o custo por
 * unidade da base de custos e o preço da precificação.
 */
const machineResource = (
  line: Rates['machines'][number],
): AssemblyResource => ({
  // O modo do grupo vai como `machine-group:<grupo>~<modo>` (18/12/2026)
  resourceId:
    line.kind === 'setup'
      ? `machine:${line.refId}`
      : `machine-group:${line.refId}`,
  kind: 'MACHINE',
  name: line.name,
  unit: UNIT_SYMBOL[line.unit],
  unitCost: line.cost ?? 0,
  unitSale: line.price,
});

/** O recurso como opção do motor: a folha passa para metros. */
export const toEngineOption = (
  resource: AssemblyResource,
  option: {
    id: string;
    configName?: string | null;
    perUnit?: number | null;
    lossPercent?: number | null;
    minimum?: number | null;
  },
): EngineOption => ({
  id: option.id,
  resourceId: resource.resourceId,
  ...(option.configName ? { configName: option.configName } : {}),
  name: option.configName
    ? `${resource.name} · ${option.configName}`
    : resource.name,
  unit: resource.unit,
  unitCost: resource.unitCost,
  unitSale: resource.unitSale,
  ...(resource.sheet
    ? {
        sheet: {
          width: resource.sheet.width / 1000,
          height: resource.sheet.height / 1000,
          wholeSheets: resource.sheet.wholeSheets,
        },
      }
    : {}),
  ...(resource.profile ? { profile: resource.profile } : {}),
  ...(resource.weight ? { weight: resource.weight } : {}),
  // Nulo volta ao valor da linha (IP-26)
  ...(option.perUnit != null ? { perUnit: option.perUnit } : {}),
  ...(option.lossPercent != null ? { lossPercent: option.lossPercent } : {}),
  ...(option.minimum != null ? { minimum: option.minimum } : {}),
});

/**
 * Os recursos da composição, montados dos cadastros da empresa:
 * - material: o material de produção ativo, ou cada variação dele;
 * - mão de obra: o setor ativo que vende por hora (o que vende por
 *   equipamento não oferece mão de obra, AB-19), pelo custo-hora e pela hora
 *   vendida do setor.
 *
 * - máquina: a configuração produtiva do bem detalhado, ou o grupo de bens
 *   equivalentes, com o custo por unidade da base de custos (módulo 4).
 *
 * O terceirizado entra pelo orçamento (módulo 2).
 */
@Injectable()
export class AssemblyResourceService {
  private readonly logger = new Logger(AssemblyResourceService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly costBase?: CostBaseSnapshotService,
  ) {}

  /**
   * O custo-hora e as máquinas da base de custos. Uma falha no cálculo não
   * derruba a composição: vale o custo-hora informado e não há máquina.
   */
  private async ratesOf(companyId: string): Promise<Rates> {
    if (!this.costBase) return NO_RATES;
    try {
      return await this.costBase.ratesOf(companyId);
    } catch (error) {
      this.logger.warn(
        `Base de custos da empresa ${companyId} não calculada: ${error?.message}`,
      );
      return NO_RATES;
    }
  }

  async list(companyId: string, filter: ResourceFilter) {
    const page = filter.page ?? 1;
    const limit = Math.min(filter.limit ?? 50, RESOURCE_PAGE_LIMIT);
    const search = normalizeText(filter.search);

    const rates = await this.ratesOf(companyId);
    const all = [
      ...(!filter.kind || filter.kind === 'LABOR'
        ? await this.laborOf(companyId, rates.hourCosts)
        : []),
      ...(!filter.kind || filter.kind === 'MACHINE'
        ? rates.machines.map(machineResource)
        : []),
      ...(!filter.kind || filter.kind === 'MATERIAL'
        ? await this.materialsOf(companyId)
        : []),
    ]
      .filter((item) => !search || normalizeText(item.name).includes(search))
      .filter((item) => !filter.unit || item.unit === filter.unit);

    return {
      // A lista diz só quantas variações há: elas já vêm como recursos
      data: all
        .slice((page - 1) * limit, page * limit)
        .map(({ variations, ...item }) => ({
          ...item,
          ...(variations ? { variationCount: variations.length } : {}),
        })),
      page,
      lastPage: Math.max(1, Math.ceil(all.length / limit)),
      total: all.length,
    };
  }

  /**
   * Uma linha só de impressão (18/12/2026): pela configuração escolhida da
   * impressora digital (ou pelo modo do grupo dela), a fórmula certa e a
   * outra configuração, com o recurso pronto para a linha irmã. Nulo quando
   * o recurso não é o print colorido nem o preto de uma impressora.
   */
  async printPair(companyId: string, resourceId: string) {
    const machine = 'machine:';
    const group = 'machine-group:';
    if (resourceId.startsWith(machine)) {
      const setupId = resourceId.slice(machine.length);
      const asset = await this.prisma.asset.findFirst({
        where: { companyId, setups: { some: { id: setupId } } },
        select: { digitalPrint: true },
      });
      const printer = parseDigitalPrinter(asset?.digitalPrint);
      if (!printer) return null;
      const pair = printPairOf(
        { color: printer.colorSetupId, black: printer.blackSetupId },
        setupId,
      );
      return pair && this.pairWith(pair, (ref) => `${machine}${ref}`);
    }
    if (!resourceId.startsWith(group)) return null;
    const { groupId, mode } = parseGroupRef(resourceId.slice(group.length));
    if (!mode) return null;
    const members = await this.prisma.asset.findMany({
      where: { companyId, groupId, active: true },
      select: {
        digitalPrint: true,
        setups: { select: { id: true, name: true } },
      },
    });
    // O modo do grupo leva o nome da configuração das máquinas dele
    const modeOf = (key: 'colorSetupId' | 'blackSetupId') => {
      for (const member of members) {
        const id = parseDigitalPrinter(member.digitalPrint)?.[key];
        const setup = id && member.setups.find((item) => item.id === id);
        if (setup) return modeSlug(setup.name);
      }
      return null;
    };
    const pair = printPairOf(
      { color: modeOf('colorSetupId'), black: modeOf('blackSetupId') },
      mode,
    );
    return (
      pair &&
      this.pairWith(pair, (ref) => `${group}${groupModeRef(groupId, ref)}`)
    );
  }

  private pairWith(
    pair: NonNullable<ReturnType<typeof printPairOf>>,
    toResource: (ref: string) => string,
  ) {
    return {
      formula: pair.formula,
      sibling: pair.sibling
        ? {
            formula: pair.sibling.formula,
            resourceId: toResource(pair.sibling.ref),
          }
        : null,
    };
  }

  /**
   * Os recursos pelos ids, como o motor precisa. O que não está mais no
   * cadastro (material inativo, setor inativo) fica de fora: a linha mostra
   * a opção sem recurso.
   */
  async resolve(
    companyId: string,
    resourceIds: string[],
  ): Promise<Map<string, AssemblyResource>> {
    const result = new Map<string, AssemblyResource>();
    const rates = await this.ratesOf(companyId);
    const wanted = new Set(resourceIds);
    const materialIds = new Set<string>();
    const sectorIds = new Set<string>();
    for (const id of resourceIds) {
      const [kind, key] = id.split(':');
      if (kind === 'material' && key) materialIds.add(key);
      if (kind === 'labor' && key) sectorIds.add(key);
    }
    rates.machines
      .map(machineResource)
      .filter((resource) => wanted.has(resource.resourceId))
      .forEach((resource) => result.set(resource.resourceId, resource));

    if (materialIds.size) {
      const materials = await this.prisma.material.findMany({
        where: { companyId, id: { in: [...materialIds] }, active: true },
        select: MATERIAL_SELECT,
      });
      materials
        .flatMap(materialResources)
        .forEach((resource) => result.set(resource.resourceId, resource));
    }
    if (sectorIds.size) {
      const sectors = await this.prisma.companySector.findMany({
        // A mão de obra do setor que vende pelo equipamento não é oferecida
        where: {
          companyId,
          id: { in: [...sectorIds] },
          isActive: true,
          saleUnit: 'HOUR',
        },
        select: {
          id: true,
          name: true,
          saleUnit: true,
          hourCost: true,
          hourSale: true,
        },
      });
      sectors
        .map((sector) => laborResource(sector, rates.hourCosts))
        .forEach((resource) => result.set(resource.resourceId, resource));
    }
    return result;
  }

  private async materialsOf(companyId: string) {
    const materials = await this.prisma.material.findMany({
      where: { companyId, active: true, productionMaterial: true },
      orderBy: [{ name: 'asc' }],
      select: MATERIAL_SELECT,
    });
    return materials.flatMap(materialResources);
  }

  private async laborOf(companyId: string, hourCosts: Map<string, number>) {
    const sectors = await this.prisma.companySector.findMany({
      // O administrativo não vende hora (Maicol, 31/12/2026). As linhas que já
      // usam a mão de obra dele continuam com custo: só a oferta muda
      where: {
        companyId,
        isActive: true,
        saleUnit: 'HOUR',
        nature: 'PRODUCTIVE',
      },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        saleUnit: true,
        hourCost: true,
        hourSale: true,
      },
    });
    return sectors.map((sector) => laborResource(sector, hourCosts));
  }
}
