import { planGroupChange } from './group-change';
import { groupModeRef, modeSlug } from './group-cost';
import { AffinityMember, groupAffinityProblem } from './group-affinity';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'nestjs-prisma';
import { CostAuditService } from '../cost-base/cost-audit.service';
import { ASSET_POOL, AssetPool } from './asset-pool';
import { actorOfUser } from '../financial/cash-control/cash-ledger';
import { accountCodeOf } from '../financial/nature/account-code';
import { toProjectDateKey } from '../fiscal/utils/project-date.util';
import { UNIT_SYMBOL } from '../material/material-text';
import {
  AssetInput,
  activityHoursOf,
  depreciationOf,
  equipmentOwnCostOf,
  monthlyCostOf,
  productivityOf,
  setupUnitCostsOf,
  statusOf,
} from './asset-math';
import {
  AssetCostDto,
  AssetFilterDto,
  AssetReadingDto,
  AssetSetupDto,
  CreateAssetDto,
  ReadingFilterDto,
  SellAssetDto,
  ToggleAssetDto,
  UpdateAssetCostDto,
  UpdateAssetDto,
  DuplicateAssetDto,
  LinkAssetDto,
  UpdateAssetSetupDto,
} from './dto/asset.dto';

export const ASSET_NOT_FOUND = 'Patrimônio não encontrado';
export const READING_NOT_FOUND = 'Leitura não encontrada';
/** Teto de itens por página (SEG-2). */
export const ASSET_PAGE_LIMIT = 100;

const COST_NOT_FOUND = 'Custo não encontrado';
const SETUP_NOT_FOUND = 'Configuração não encontrada';

type ReadingRow = {
  id: string;
  date: Date;
  value: number;
  createdById: string | null;
  createdByName: string;
  createdAt: Date;
};

const readingView = (row: ReadingRow) => ({
  id: row.id,
  date: row.date.toISOString().slice(0, 10),
  value: row.value,
  createdById: row.createdById,
  createdByName: row.createdByName,
  createdAt: row.createdAt,
});

// "A leitura não pode voltar: em 05/10/2026 o contador marcava 12.345 km"
const backwardsMessage = (row: ReadingRow, unit: string | null) => {
  const day = row.date.toISOString().slice(0, 10).split('-').reverse();
  const value = row.value.toLocaleString('pt-BR', {
    maximumFractionDigits: 3,
  });
  return `A leitura não pode voltar: em ${day.join('/')} o contador marcava ${value}${unit ? ` ${unit}` : ''}`;
};

/** O recurso de máquina da composição: a configuração ou o grupo (P-28). */
export const machineResourceId = (setupId: string) => `machine:${setupId}`;

/** O modo do grupo como recurso da composição: `machine-group:<grupo>~<modo>`. */
export const groupResourceId = (groupId: string, setupName: string) =>
  `machine-group:${groupModeRef(groupId, modeSlug(setupName))}`;

export const GROUP_TAKES_OVER =
  'Com esta máquina o grupo passa a valer: estes produtos e processos, que hoje usam as máquinas dele, passam a usar o grupo. Salve de novo para confirmar, ou cancele para deixar como estava.';

/**
 * Troca o recurso nas linhas das composições (a máquina que entrou no grupo
 * vira o modo do grupo) e desfaz a repetição que sobra quando a mesma linha
 * já oferecia duas máquinas que agora são o mesmo grupo.
 */
export const moveResourceRefs = async (
  tx: Prisma.TransactionClient,
  moves: { from: string; to: string }[],
) => {
  for (const move of moves) {
    if (move.from === move.to) continue;
    await tx.assemblyLineOption.updateMany({
      where: { resourceId: move.from },
      data: { resourceId: move.to },
    });
  }
  const targets = [...new Set(moves.map((move) => move.to))];
  if (!targets.length) return;
  const options = await tx.assemblyLineOption.findMany({
    where: { resourceId: { in: targets } },
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      lineId: true,
      resourceId: true,
      line: { select: { selectedOptionId: true } },
    },
  });
  const kept = new Map<string, string>();
  for (const option of options) {
    const key = `${option.lineId}|${option.resourceId}`;
    const first = kept.get(key);
    if (!first) {
      // Entre as repetidas, fica a que estava escolhida na linha
      const chosen = options.find(
        (item) =>
          item.lineId === option.lineId &&
          item.resourceId === option.resourceId &&
          item.id === option.line.selectedOptionId,
      );
      kept.set(key, (chosen ?? option).id);
    }
  }
  const extra = options.filter(
    (option) => kept.get(`${option.lineId}|${option.resourceId}`) !== option.id,
  );
  if (extra.length) {
    await tx.assemblyLineOption.deleteMany({
      where: { id: { in: extra.map((option) => option.id) } },
    });
  }
};

export const ASSET_INCLUDE = {
  sector: {
    select: { id: true, name: true, allocationCriterion: true },
  },
  group: { select: { id: true, name: true } },
  costs: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: {
      subCategory: { select: { id: true, code: true, description: true } },
    },
  },
  setups: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
} satisfies Prisma.AssetInclude;

export type AssetRow = Prisma.AssetGetPayload<{
  include: typeof ASSET_INCLUDE;
}>;

// Os campos de valor que saem sem `values:values:view`
const VALUE_FIELDS = [
  'acquisitionValue',
  'residualValue',
  'monthlyDepreciation',
  'depreciableValue',
  'depreciatedValue',
  'remainingValue',
  'saleValue',
  'saleResult',
  'monthlyCost',
  'ownCost',
  // A configuração sai sem custo e sem preço; os custos do bem, inteiros
  'unitCost',
  'salePrice',
  'costs',
] as const;

const bad = (message: string): never => {
  throw new BadRequestException(message);
};

const dateOnly = (value: Date | null) =>
  value ? value.toISOString().slice(0, 10) : null;

const toDate = (value: string | null | undefined) =>
  value ? new Date(`${value.slice(0, 10)}T00:00:00.000Z`) : null;

/** O bem como as contas do patrimônio leem. */
export const assetInputOf = (row: {
  active: boolean;
  detailed: boolean;
  acquisitionDate: Date | null;
  acquisitionValue: number;
  usefulLifeMonths: number | null;
  residualPercent: number | null;
  usefulLifeReviewedAt: Date | null;
  monthlyProductivity: number | null;
}): AssetInput => ({
  active: row.active,
  detailed: row.detailed,
  acquisitionDate: row.acquisitionDate,
  acquisitionValue: row.acquisitionValue,
  usefulLifeMonths: row.usefulLifeMonths,
  residualPercent: row.residualPercent,
  usefulLifeReviewedAt: row.usefulLifeReviewedAt,
  monthlyProductivity: row.monthlyProductivity,
});

/**
 * As contas de um bem com os custos e as configurações dele: depreciação,
 * situação, custo mensal de cada custo, o custo próprio do equipamento no
 * mês e o custo por unidade de cada configuração. `pool` é a parte do
 * rateio do setor que cabe ao bem (a base de custos calcula; sem ela, zero).
 */
export const computeAsset = (row: AssetRow, today: Date, pool = 0) => {
  const input = assetInputOf(row);
  const setups = row.setups.map((setup) => ({
    id: setup.id,
    timePerUnit: setup.timePerUnit,
    monthlyProductivity: setup.monthlyProductivity,
  }));
  const productivity = productivityOf(input, setups);
  const depreciation = depreciationOf(input, today);
  const status = statusOf(input, today, {
    // O painel de locação não tem tempo de operação para informar
    sectorByTime:
      row.unit !== 'DAY' && row.sector?.allocationCriterion === 'ACTIVITY_TIME',
    setups,
  });
  const setupProductivity = new Map(
    setups.map((setup) => [setup.id, setup.monthlyProductivity]),
  );
  const costs = row.costs.map((cost) => ({
    ...cost,
    monthlyCost: monthlyCostOf(cost, {
      asset: productivity,
      setup: (setupId) => setupProductivity.get(setupId) ?? 0,
    }),
  }));
  const ownCost = row.active
    ? equipmentOwnCostOf(depreciation.monthlyDepreciation, costs)
    : 0;
  const setupVariable = (setupId: string) =>
    row.costs
      .filter(
        (cost) =>
          cost.nature === 'SETUP_VARIABLE' &&
          cost.setupId === setupId &&
          cost.yieldAmount > 0,
      )
      .reduce((sum, cost) => sum + cost.unitCost / cost.yieldAmount, 0);
  const setupUnitCosts = setupUnitCostsOf(
    ownCost + pool,
    setups,
    setupVariable,
  );
  const machineVariablePerUnit = row.costs
    .filter(
      (cost) => cost.nature === 'MACHINE_VARIABLE' && cost.yieldAmount > 0,
    )
    .reduce((sum, cost) => sum + cost.unitCost / cost.yieldAmount, 0);
  // O custo de uma unidade do bem: o mês dividido pela produtividade (P-28)
  const unitCost =
    row.detailed && productivity > 0
      ? Math.round((ownCost + pool) / productivity)
      : null;
  return {
    productivity,
    depreciation,
    status,
    costs,
    ownCost,
    setupUnitCosts,
    unitCost,
    machineVariablePerUnit,
  };
};

const omitValues = <T>(body: T, values: boolean): T => {
  if (values) return body;
  const prune = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(prune);
    if (!value || typeof value !== 'object' || value instanceof Date) {
      return value;
    }
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !(VALUE_FIELDS as readonly string[]).includes(key))
        .map(([key, child]) => [key, prune(child)]),
    );
  };
  return prune(body) as T;
};

/**
 * Patrimônios da empresa (módulo 4, P-1 a P-32): cadastro rápido, depreciação
 * calculada na leitura, custos e configurações produtivas, venda e
 * inativação (nunca exclusão). Toda escrita que muda custo vai para o
 * histórico (SEG-4); sem `values:values:view`, os valores não saem.
 */
@Injectable()
export class AssetService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: CostAuditService,
    // A base de custos dá a parte do rateio do setor que cabe ao bem
    @Optional() @Inject(ASSET_POOL) private readonly pool?: AssetPool,
  ) {}

  /* ---------------------------------------------------------------- leitura */

  async list(companyId: string, filter: AssetFilterDto, values: boolean) {
    const page = filter.page ?? 1;
    const limit = Math.min(filter.limit ?? 50, ASSET_PAGE_LIMIT);
    const search = filter.search?.trim();
    const rows = await this.prisma.asset.findMany({
      where: {
        companyId,
        ...(filter.sectorId ? { sectorId: filter.sectorId } : {}),
        ...(filter.kind ? { kind: filter.kind } : {}),
        ...(search ? { name: { contains: search, mode: 'insensitive' } } : {}),
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      include: ASSET_INCLUDE,
    });
    const today = new Date();
    const status = filter.status ?? 'ativos';
    const items = rows
      .map((row) => this.view(row, today, false))
      .filter((item) => {
        switch (status) {
          case 'em-depreciacao':
            return ['DEPRECIATING', 'DEPRECIATED'].includes(item.status);
          case 'em-revisao':
            return item.status === 'REVIEW_NEEDED';
          case 'inconsistencias':
            return item.status === 'INCONSISTENT';
          case 'inativos':
            return item.status === 'INACTIVE';
          default:
            return item.status !== 'INACTIVE';
        }
      });
    return omitValues(
      {
        data: items.slice((page - 1) * limit, page * limit),
        page,
        lastPage: Math.max(1, Math.ceil(items.length / limit)),
        total: items.length,
      },
      values,
    );
  }

  /** As contagens das abas da situação. */
  /**
   * As contas do plano para o custo do bem (despesa, 02) e para a venda
   * (receita, 01), numa lista plana: quem cuida de patrimônio pode não ter a
   * permissão do plano de contas (decisão do PO, 14/10).
   */
  async accounts(companyId: string, type: 'payable' | 'receivable') {
    const rows = await this.prisma.subCategory.findMany({
      where: {
        companyId,
        isActive: true,
        nature: {
          isActive: true,
          level1: type === 'payable' ? '02' : '01',
        },
      },
      select: {
        id: true,
        code: true,
        description: true,
        nature: {
          select: { code: true, level1: true, level2: true, description: true },
        },
      },
    });
    return rows
      .map((row) => {
        const code = accountCodeOf(row.nature, row.code);
        return {
          id: row.id,
          code,
          description: row.description ?? '',
          group: row.nature.description ?? '',
          label: [code, row.description].filter(Boolean).join(' — '),
        };
      })
      .sort((a, b) => a.code.localeCompare(b.code, 'pt-BR', { numeric: true }));
  }

  async quantity(companyId: string) {
    const rows = await this.prisma.asset.findMany({
      where: { companyId },
      include: ASSET_INCLUDE,
    });
    const today = new Date();
    const counts = {
      'em-depreciacao': 0,
      'em-revisao': 0,
      inconsistencias: 0,
      inativos: 0,
    };
    for (const row of rows) {
      const { status } = computeAsset(row, today);
      if (status === 'DEPRECIATING' || status === 'DEPRECIATED') {
        counts['em-depreciacao'] += 1;
      } else if (status === 'REVIEW_NEEDED') counts['em-revisao'] += 1;
      else if (status === 'INCONSISTENT') counts.inconsistencias += 1;
      else counts.inativos += 1;
    }
    return counts;
  }

  async detail(companyId: string, id: string, values: boolean) {
    const row = await this.findRow(companyId, id);
    return omitValues(await this.detailView(row), values);
  }

  /* ---------------------------------------------------------------- escrita */

  async create(companyId: string, userId: string, dto: CreateAssetDto) {
    await this.assertSector(companyId, dto.sectorId);
    this.assertImage(dto.imageUrl);
    const unit = dto.detailed ? dto.unit : null;
    if (dto.detailed && !unit) bad('Informe a unidade do bem detalhado');
    if (dto.groupId) {
      await this.assertGroup(
        companyId,
        dto.groupId,
        unit ?? null,
        dto.sectorId,
      );
    }
    const created = await this.prisma.asset.create({
      data: {
        companyId,
        name: dto.name,
        imageUrl: dto.imageUrl || null,
        kind: dto.kind,
        registerType: dto.registerType ?? null,
        sectorId: dto.sectorId,
        groupId: dto.groupId || null,
        detailed: dto.detailed,
        unit,
        monthlyProductivity: dto.detailed
          ? (dto.monthlyProductivity ?? null)
          : null,
        acquisitionDate: toDate(dto.acquisitionDate),
        acquisitionValue: dto.acquisitionValue,
        // Cadastro rápido: o padrão, com lembrete para revisar (P-24)
        usefulLifeMonths: 60,
        residualPercent: 30,
      },
      include: ASSET_INCLUDE,
    });
    if (created.detailed) await this.markAllocationOutdated(created.sectorId);
    const view = await this.detailView(created);
    await this.audit.record({
      companyId,
      userId,
      entity: 'ASSET',
      entityId: created.id,
      action: 'CREATE',
      after: view,
    });
    return view;
  }

  /**
   * Duplica o patrimônio (Maicol, 24/12/2026): a segunda máquina igual nasce
   * com o cadastro, os custos e as configurações produtivas da primeira,
   * sem a foto, as leituras e a venda. Com `link`, as duas ficam ligadas: um
   * custo e um preço só, que é o grupo de bens equivalentes criado aqui (ou o
   * grupo em que a primeira já está). Ligar pode levar as composições da
   * primeira para o grupo, e isso pede o ok de quem grava; sem o ok, nada é
   * criado.
   */
  async duplicate(
    companyId: string,
    userId: string,
    id: string,
    dto: DuplicateAssetDto,
  ) {
    const row = await this.findRow(companyId, id);
    if (!row.active) bad('Reative o patrimônio antes de duplicar');
    const name = dto.name.trim();
    if (!name) bad('Informe o nome do novo patrimônio');
    if (dto.link && !row.detailed) {
      bad('Só o patrimônio que produz pode ser ligado a outro');
    }

    const copy = await this.prisma.$transaction(async (tx) => {
      const created = await tx.asset.create({
        data: {
          companyId,
          name,
          kind: row.kind,
          registerType: row.registerType,
          sectorId: row.sectorId,
          detailed: row.detailed,
          unit: row.unit,
          monthlyProductivity: row.monthlyProductivity,
          acquisitionDate: row.acquisitionDate,
          acquisitionValue: row.acquisitionValue,
          usefulLifeMonths: row.usefulLifeMonths,
          residualPercent: row.residualPercent,
          offset: row.offset ?? Prisma.DbNull,
          digitalPrint: row.digitalPrint ?? Prisma.DbNull,
        },
        select: { id: true },
      });
      // As configurações primeiro: o custo por configuração aponta para elas
      const setupOf = new Map<string, string>();
      for (const setup of row.setups) {
        const made = await tx.assetSetup.create({
          data: {
            assetId: created.id,
            name: setup.name,
            abbreviation: setup.abbreviation,
            unit: setup.unit,
            timePerUnit: setup.timePerUnit,
            monthlyProductivity: setup.monthlyProductivity,
            priceRule: setup.priceRule,
            salePrice: setup.salePrice,
            profit: setup.profit,
          },
          select: { id: true },
        });
        setupOf.set(setup.id, made.id);
      }
      const costs = await tx.assetCost.findMany({ where: { assetId: id } });
      if (costs.length) {
        await tx.assetCost.createMany({
          data: costs.map((cost) => ({
            assetId: created.id,
            name: cost.name,
            nature: cost.nature,
            unitCost: cost.unitCost,
            yieldAmount: cost.yieldAmount,
            yieldUnit: cost.yieldUnit,
            subCategoryId: cost.subCategoryId,
            blocksSchedule: cost.blocksSchedule,
            blockStart: cost.blockStart,
            blockMinutes: cost.blockMinutes,
            setupId: cost.setupId ? (setupOf.get(cost.setupId) ?? null) : null,
          })),
        });
      }
      return created;
    });

    if (dto.link) {
      try {
        await this.link(companyId, userId, id, {
          otherId: copy.id,
          confirmed: dto.confirmed,
        });
      } catch (error) {
        // Sem o ok (ou sem afinidade), a cópia não fica
        await this.prisma.asset.delete({ where: { id: copy.id } });
        throw error;
      }
    }

    const created = await this.findRow(companyId, copy.id);
    if (created.detailed) await this.markAllocationOutdated(created.sectorId);
    const view = await this.detailView(created);
    await this.audit.record({
      companyId,
      userId,
      entity: 'ASSET',
      entityId: created.id,
      action: 'CREATE',
      after: view,
    });
    return view;
  }

  /**
   * Os equipamentos ligados a este, e os equivalentes que dá para ligar
   * (Maicol, 24/12/2026). Equivalente é o que justifica vender junto: mesmo
   * tipo, mesmo setor, mesma unidade de venda e os mesmos modos de trabalho.
   * A tela só mostra a ligação quando há o que ligar ou desligar: a partir
   * do segundo equipamento equivalente.
   */
  async links(companyId: string, id: string) {
    const row = await this.findRow(companyId, id);
    if (!row.active || !row.detailed || !row.unit) {
      return { linked: [], candidates: [] };
    }
    const others = await this.prisma.asset.findMany({
      where: {
        companyId,
        active: true,
        detailed: true,
        id: { not: id },
        unit: row.unit,
        sectorId: row.sectorId,
      },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        groupId: true,
        registerType: true,
        setups: { select: { name: true, unit: true } },
      },
    });
    const me = { id: row.id, name: row.name, setups: row.setups };
    const brief = (asset: { id: string; name: string }) => ({
      id: asset.id,
      name: asset.name,
    });
    return {
      linked: others
        .filter((other) => !!row.groupId && other.groupId === row.groupId)
        .map(brief),
      candidates: others
        .filter(
          (other) =>
            (!row.groupId || other.groupId !== row.groupId) &&
            other.registerType === row.registerType &&
            !groupAffinityProblem(me, [other]),
        )
        .map(brief),
    };
  }

  /**
   * Liga dois equipamentos equivalentes: um custo e um preço só. Por baixo é
   * o grupo de bens: o que um deles já tem, ou um novo com o nome do
   * primeiro. A entrada do segundo leva as composições para os dois juntos,
   * e isso pede o ok de quem grava; sem o ok, nada muda.
   */
  async link(companyId: string, userId: string, id: string, dto: LinkAssetDto) {
    if (dto.otherId === id) bad('Escolha outro equipamento');
    const [row, other] = await Promise.all([
      this.findRow(companyId, id),
      this.findRow(companyId, dto.otherId),
    ]);
    if (!row.active || !other.active) {
      bad('Reative o patrimônio antes de ligar');
    }
    if (!row.detailed || !other.detailed || !row.unit) {
      bad('Só o patrimônio que produz pode ser ligado a outro');
    }
    if (
      row.unit !== other.unit ||
      row.sectorId !== other.sectorId ||
      row.registerType !== other.registerType
    ) {
      bad(
        'Estes dois equipamentos não são equivalentes. Para ligar, eles precisam ter o mesmo tipo, o mesmo setor e a mesma unidade de venda',
      );
    }
    if (row.groupId && other.groupId && row.groupId !== other.groupId) {
      bad(
        'Os dois já estão ligados a outros equipamentos. Desligue um deles antes',
      );
    }
    if (row.groupId && row.groupId === other.groupId) {
      return this.detailView(row);
    }

    let groupId = other.groupId ?? row.groupId;
    let madeGroup = false;
    const moved: string[] = [];
    try {
      if (!groupId) {
        const taken = new Set(
          (
            await this.prisma.assetGroup.findMany({
              where: { companyId },
              select: { name: true },
            })
          ).map((group) => group.name.toLowerCase()),
        );
        let groupName = row.name;
        for (let n = 2; taken.has(groupName.toLowerCase()); n += 1) {
          groupName = `${row.name} (${n})`;
        }
        const group = await this.prisma.assetGroup.create({
          data: {
            companyId,
            name: groupName,
            unit: row.unit!,
            sectorId: row.sectorId,
          },
          select: { id: true },
        });
        groupId = group.id;
        madeGroup = true;
      }
      // Quem já está no grupo fica; o outro entra. É a entrada da segunda
      // máquina que leva as composições para o grupo: o ok é de quem grava
      for (const asset of [row, other]) {
        if (asset.groupId === groupId) continue;
        await this.update(companyId, userId, asset.id, {
          groupId,
          confirmed: dto.confirmed,
        });
        moved.push(asset.id);
      }
    } catch (error) {
      // Nada fica pela metade: quem entrou sai pelo caminho normal, que
      // devolve as composições a cada máquina
      for (const assetId of moved) {
        await this.update(companyId, userId, assetId, {
          groupId: null,
          confirmed: true,
        }).catch(() => undefined);
      }
      if (madeGroup && groupId) {
        await this.prisma.assetGroup
          .delete({ where: { id: groupId } })
          .catch(() => undefined);
      }
      throw error;
    }
    return this.detailView(await this.findRow(companyId, id));
  }

  async update(
    companyId: string,
    userId: string,
    id: string,
    dto: UpdateAssetDto,
  ) {
    const row = await this.findRow(companyId, id);
    if (!row.active) bad('Reative o patrimônio antes de editar');
    const before = await this.detailView(row);
    if (dto.imageUrl !== undefined) this.assertImage(dto.imageUrl);

    const sectorId = dto.sectorId ?? row.sectorId;
    if (dto.sectorId && dto.sectorId !== row.sectorId) {
      await this.assertSector(companyId, dto.sectorId);
    }
    const detailed = dto.detailed ?? row.detailed;
    const unit = detailed
      ? dto.unit !== undefined
        ? dto.unit
        : row.unit
      : null;
    if (detailed && !unit) bad('Informe a unidade do bem detalhado');

    // De detalhado para simplificado: as configurações saem; as usadas em
    // composição pedem confirmação (P-16)
    if (row.detailed && !detailed && row.setups.length) {
      const usage = await this.setupUsage(row.setups.map((setup) => setup.id));
      if (usage.length && !dto.confirmed) {
        throw new ConflictException({
          statusCode: 409,
          message:
            'As configurações deste bem são usadas em composições. Confirme para passar a simplificado',
          compositions: usage,
        });
      }
    }

    const acquisitionValue = dto.acquisitionValue ?? row.acquisitionValue;
    const residualPercent = dto.residualPercent ?? row.residualPercent;
    if (
      residualPercent !== null &&
      residualPercent >= 100 &&
      acquisitionValue > 0
    ) {
      bad('O residual precisa ser menor que o valor de aquisição');
    }

    // Troca de setor tira o bem do grupo de outro setor (P-5.2)
    let groupId = dto.groupId !== undefined ? dto.groupId || null : row.groupId;
    if (groupId) {
      const group = await this.prisma.assetGroup.findFirst({
        where: { id: groupId, companyId },
      });
      if (!group) throw new NotFoundException('Grupo não encontrado');
      const sameSector = !group.sectorId || group.sectorId === sectorId;
      if (dto.groupId === undefined && !sameSector) groupId = null;
      else await this.assertGroup(companyId, groupId, unit, sectorId);
      // Entrando num grupo, os modos de trabalho precisam combinar
      if (groupId && groupId !== row.groupId) {
        await this.assertGroupAffinity(companyId, groupId, {
          id: row.id,
          name: dto.name ?? row.name,
          setups: row.setups,
        });
      }
    }

    // Entrar ou sair do grupo mexe nas composições (18/12/2026): com a
    // segunda máquina o grupo passa a valer e as composições vão para ele,
    // com o ok de quem grava; sobrando uma só, voltam para a máquina
    const regroup =
      detailed && groupId !== row.groupId
        ? await this.groupChange(companyId, row, {
            toGroupId: groupId,
            confirmed: dto.confirmed === true,
          })
        : [];

    // A vida útil revista depois do fim: o bem fica depreciado (P-26). Só
    // conta como revisão mudar a vida útil ou o residual: o formulário manda
    // os dois em todo salvar (decisão do PO, 14/10)
    const usefulLifeMonths = dto.usefulLifeMonths ?? row.usefulLifeMonths;
    const reviewed =
      (dto.usefulLifeMonths !== undefined &&
        dto.usefulLifeMonths !== row.usefulLifeMonths) ||
      (dto.residualPercent !== undefined &&
        dto.residualPercent !== row.residualPercent);

    const updated = await this.prisma.$transaction(async (tx) => {
      if (row.detailed && !detailed) {
        await tx.assetSetup.deleteMany({ where: { assetId: id } });
      }
      await moveResourceRefs(tx, regroup);
      return tx.asset.update({
        where: { id },
        data: {
          ...(dto.name !== undefined && { name: dto.name }),
          ...(dto.imageUrl !== undefined && { imageUrl: dto.imageUrl || null }),
          ...(dto.kind !== undefined && { kind: dto.kind }),
          ...(dto.registerType !== undefined && {
            registerType: dto.registerType,
          }),
          sectorId,
          groupId,
          detailed,
          unit,
          monthlyProductivity: detailed
            ? dto.monthlyProductivity !== undefined
              ? dto.monthlyProductivity
              : row.monthlyProductivity
            : null,
          ...(dto.acquisitionDate !== undefined && {
            acquisitionDate: toDate(dto.acquisitionDate),
          }),
          acquisitionValue,
          residualPercent,
          usefulLifeMonths,
          ...(reviewed && { usefulLifeReviewedAt: new Date() }),
        },
        include: ASSET_INCLUDE,
      });
    });

    if (row.detailed !== detailed || row.sectorId !== updated.sectorId) {
      await this.markAllocationOutdated(row.sectorId);
      await this.markAllocationOutdated(updated.sectorId);
    }
    const view = await this.detailView(updated);
    await this.audit.record({
      companyId,
      userId,
      entity: 'ASSET',
      entityId: id,
      action: 'UPDATE',
      before,
      after: view,
    });
    return view;
  }

  /** Inativa ou reativa (nunca exclui). */
  async toggle(
    companyId: string,
    userId: string,
    id: string,
    dto: ToggleAssetDto,
  ) {
    const row = await this.findRow(companyId, id);
    if (dto.active && row.soldAt) bad('Patrimônio vendido não é reativado');
    const warnings: { message: string; compositions: unknown[] }[] = [];
    // Inativar a máquina que está em composições é recusado: primeiro ela
    // sai das composições (Maicol, 18/12/2026). No grupo com outras máquinas
    // ela pode sair, e o grupo segue
    const regroup =
      !dto.active && row.active
        ? await this.groupChange(companyId, row, {
            toGroupId: null,
            leaves: true,
            confirmed: true,
          })
        : [];
    const updated = await this.prisma.$transaction(async (tx) => {
      await moveResourceRefs(tx, regroup);
      return tx.asset.update({
        where: { id },
        data: dto.active
          ? { active: true, inactivatedAt: null, inactiveReason: null }
          : {
              active: false,
              // Inativo não fica em grupo: se voltar, volta como máquina
              groupId: null,
              inactivatedAt: new Date(),
              inactiveReason: dto.reason || null,
            },
        include: ASSET_INCLUDE,
      });
    });
    if (row.detailed && row.active !== updated.active) {
      await this.markAllocationOutdated(row.sectorId);
    }
    const view = await this.detailView(updated);
    await this.audit.record({
      companyId,
      userId,
      entity: 'ASSET',
      entityId: id,
      action: dto.active ? 'REACTIVATE' : 'INACTIVATE',
      before: { active: row.active },
      after: { active: updated.active, reason: dto.reason ?? null },
    });
    return { ...view, warnings };
  }

  /**
   * Venda do bem (P-25): o restante é a aquisição menos a depreciação
   * acumulada até a data; o resultado é o recebido menos o restante; a
   * receita entra no financeiro com a conta escolhida; o bem é inativado.
   */
  async sell(companyId: string, userId: string, id: string, dto: SellAssetDto) {
    const row = await this.findRow(companyId, id);
    if (!row.active) bad('Este patrimônio já está inativo');
    const account = await this.prisma.subCategory.findFirst({
      where: { id: dto.financialNatureId, companyId, isActive: true },
      select: {
        id: true,
        natureId: true,
        nature: { select: { level1: true } },
      },
    });
    // Receita: o primeiro nível do plano de contas é o 01
    if (!account || account.nature.level1 !== '01') {
      bad('Escolha uma conta de receita do plano de contas');
    }
    if (dto.bankAccountId) {
      const bank = await this.prisma.bankAccount.findFirst({
        where: { id: dto.bankAccountId, companyId },
        select: { id: true },
      });
      if (!bank) throw new NotFoundException('Conta bancária não encontrada');
    }

    // Vender é sair de vez: a mesma conferência do inativar
    const regroup = await this.groupChange(companyId, row, {
      toGroupId: null,
      leaves: true,
      confirmed: true,
    });

    const date = toDate(dto.date)!;
    const depreciation = depreciationOf(assetInputOf(row), date);
    const remaining =
      row.acquisitionValue - (depreciation.depreciatedValue ?? 0);
    const result = dto.value - remaining;

    // O valor chega em centavos; o contas a receber guarda reais (Float)
    const saleReais = dto.value / 100;
    const receivableId = await this.prisma.$transaction(async (tx) => {
      let entryId: string | null = null;
      if (dto.value > 0) {
        const receivable = await tx.receivable.create({
          data: {
            companyId,
            description: `Venda do patrimônio ${row.name}`,
            referenceDate: date,
            totalAmount: saleReais,
            totalValue: saleReais,
            installmentQty: 1,
            mainAdditionalFee: 0,
            natureId: account!.natureId,
            subCategoryId: account!.id,
          },
        });
        await tx.receivableInstallment.create({
          data: {
            receivableId: receivable.id,
            installmentNumber: 1,
            dueDate: date,
            amount: saleReais,
            additionalFee: 0,
            bankAccountId: dto.bankAccountId ?? null,
          },
        });
        entryId = receivable.id;
      }
      await moveResourceRefs(tx, regroup);
      await tx.asset.update({
        where: { id },
        data: {
          active: false,
          groupId: null,
          inactivatedAt: date,
          inactiveReason: 'Venda',
          soldAt: date,
          saleValue: dto.value,
          saleResult: result,
          saleReceivableId: entryId,
        },
      });
      return entryId;
    });
    if (row.detailed) await this.markAllocationOutdated(row.sectorId);

    const response = {
      received: dto.value,
      remaining,
      result,
      financialEntryId: receivableId,
    };
    await this.audit.record({
      companyId,
      userId,
      entity: 'ASSET',
      entityId: id,
      action: 'SELL',
      before: { active: true },
      after: response,
    });
    return response;
  }

  /* ----------------------------------------------------------- custos do bem */

  async addCost(
    companyId: string,
    userId: string,
    id: string,
    dto: AssetCostDto,
  ) {
    const row = await this.activeRow(companyId, id);
    await this.assertCost(companyId, row, dto);
    const cost = await this.prisma.assetCost.create({
      data: {
        assetId: id,
        name: dto.name,
        nature: dto.nature,
        unitCost: dto.unitCost,
        yieldAmount: dto.yieldAmount,
        yieldUnit: dto.yieldUnit,
        subCategoryId: dto.financialNatureId || null,
        lastOccurrence: toDate(dto.lastOccurrence),
        ...blockData(dto),
        setupId: dto.nature === 'SETUP_VARIABLE' ? dto.setupId! : null,
      },
    });
    await this.audit.record({
      companyId,
      userId,
      entity: 'ASSET_COST',
      entityId: cost.id,
      action: 'CREATE',
      after: cost,
    });
    return this.detail(companyId, id, true);
  }

  async updateCost(
    companyId: string,
    userId: string,
    id: string,
    costId: string,
    dto: UpdateAssetCostDto,
  ) {
    const row = await this.activeRow(companyId, id);
    const current = row.costs.find((cost) => cost.id === costId);
    if (!current) throw new NotFoundException(COST_NOT_FOUND);
    const merged: AssetCostDto = {
      name: dto.name ?? current.name,
      nature: dto.nature ?? current.nature,
      unitCost: dto.unitCost ?? current.unitCost,
      yieldAmount: dto.yieldAmount ?? current.yieldAmount,
      yieldUnit: dto.yieldUnit ?? current.yieldUnit,
      financialNatureId:
        dto.financialNatureId !== undefined
          ? dto.financialNatureId
          : current.subCategoryId,
      lastOccurrence:
        dto.lastOccurrence !== undefined
          ? dto.lastOccurrence
          : dateOnly(current.lastOccurrence),
      setupId: dto.setupId !== undefined ? dto.setupId : current.setupId,
      blocksSchedule: dto.blocksSchedule ?? current.blocksSchedule,
      blockStart:
        dto.blockStart !== undefined ? dto.blockStart : current.blockStart,
      blockMinutes:
        dto.blockMinutes !== undefined
          ? dto.blockMinutes
          : current.blockMinutes,
    };
    await this.assertCost(companyId, row, merged);
    const updated = await this.prisma.assetCost.update({
      where: { id: costId },
      data: {
        name: merged.name,
        nature: merged.nature,
        unitCost: merged.unitCost,
        yieldAmount: merged.yieldAmount,
        yieldUnit: merged.yieldUnit,
        subCategoryId: merged.financialNatureId || null,
        lastOccurrence: toDate(merged.lastOccurrence),
        ...blockData(merged),
        setupId: merged.nature === 'SETUP_VARIABLE' ? merged.setupId! : null,
      },
    });
    await this.audit.record({
      companyId,
      userId,
      entity: 'ASSET_COST',
      entityId: costId,
      action: 'UPDATE',
      before: current,
      after: updated,
    });
    return this.detail(companyId, id, true);
  }

  async removeCost(
    companyId: string,
    userId: string,
    id: string,
    costId: string,
  ) {
    const row = await this.activeRow(companyId, id);
    const current = row.costs.find((cost) => cost.id === costId);
    if (!current) throw new NotFoundException(COST_NOT_FOUND);
    await this.prisma.assetCost.delete({ where: { id: costId } });
    await this.audit.record({
      companyId,
      userId,
      entity: 'ASSET_COST',
      entityId: costId,
      action: 'DELETE',
      before: current,
    });
    return this.detail(companyId, id, true);
  }

  /* --------------------------------------------- configurações produtivas */

  async addSetup(
    companyId: string,
    userId: string,
    id: string,
    dto: AssetSetupDto,
  ) {
    const row = await this.activeRow(companyId, id);
    this.assertSetup(row, dto, null);
    if (row.groupId) {
      await this.assertGroupAffinity(companyId, row.groupId, {
        id: row.id,
        name: row.name,
        setups: [...row.setups, { name: dto.name, unit: dto.unit }],
      });
    }
    const setup = await this.prisma.$transaction(async (tx) => {
      const created = await tx.assetSetup.create({
        data: {
          assetId: id,
          name: dto.name,
          abbreviation: dto.abbreviation ?? '',
          unit: dto.unit,
          timePerUnit: dto.timePerUnit,
          monthlyProductivity: dto.monthlyProductivity,
        },
      });
      await this.syncProductivity(tx, id);
      return created;
    });
    await this.audit.record({
      companyId,
      userId,
      entity: 'ASSET_SETUP',
      entityId: setup.id,
      action: 'CREATE',
      after: setup,
    });
    return this.detail(companyId, id, true);
  }

  async updateSetup(
    companyId: string,
    userId: string,
    id: string,
    setupId: string,
    dto: UpdateAssetSetupDto,
  ) {
    const row = await this.activeRow(companyId, id);
    const current = row.setups.find((setup) => setup.id === setupId);
    if (!current) throw new NotFoundException(SETUP_NOT_FOUND);
    const merged: AssetSetupDto = {
      name: dto.name ?? current.name,
      abbreviation: dto.abbreviation ?? current.abbreviation,
      unit: dto.unit ?? current.unit,
      timePerUnit: dto.timePerUnit ?? current.timePerUnit,
      monthlyProductivity:
        dto.monthlyProductivity ?? current.monthlyProductivity,
    };
    this.assertSetup(row, merged, setupId);
    if (row.groupId) {
      await this.assertGroupAffinity(companyId, row.groupId, {
        id: row.id,
        name: row.name,
        setups: row.setups.map((setup) =>
          setup.id === setupId
            ? { name: merged.name, unit: merged.unit }
            : setup,
        ),
      });
    }
    // O bem agrupado aparece nas composições como o modo do grupo: se o nome
    // do modo muda e nenhuma outra máquina do grupo o tem, as linhas seguem
    const renamed: { from: string; to: string }[] = [];
    if (row.groupId && modeSlug(merged.name) !== modeSlug(current.name)) {
      const others = await this.prisma.assetSetup.findMany({
        where: {
          asset: { groupId: row.groupId, active: true, id: { not: row.id } },
        },
        select: { name: true },
      });
      const stillThere = others.some(
        (setup) => modeSlug(setup.name) === modeSlug(current.name),
      );
      if (!stillThere) {
        renamed.push({
          from: groupResourceId(row.groupId, current.name),
          to: groupResourceId(row.groupId, merged.name),
        });
      }
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      await moveResourceRefs(tx, renamed);
      const saved = await tx.assetSetup.update({
        where: { id: setupId },
        data: merged,
      });
      await this.syncProductivity(tx, id);
      return saved;
    });
    await this.audit.record({
      companyId,
      userId,
      entity: 'ASSET_SETUP',
      entityId: setupId,
      action: 'UPDATE',
      before: current,
      after: updated,
    });
    return this.detail(companyId, id, true);
  }

  async removeSetup(
    companyId: string,
    userId: string,
    id: string,
    setupId: string,
  ) {
    const row = await this.activeRow(companyId, id);
    const current = row.setups.find((setup) => setup.id === setupId);
    if (!current) throw new NotFoundException(SETUP_NOT_FOUND);
    if (row.groupId) {
      await this.assertGroupAffinity(companyId, row.groupId, {
        id: row.id,
        name: row.name,
        setups: row.setups.filter((setup) => setup.id !== setupId),
      });
    }
    // No grupo que vale (com outra máquina), as composições usam o modo do
    // grupo: a configuração só faz falta se nenhuma outra máquina tem o modo
    const groupMates = row.groupId
      ? await this.prisma.asset.findMany({
          where: {
            companyId,
            groupId: row.groupId,
            active: true,
            detailed: true,
            id: { not: row.id },
            setups: { some: {} },
          },
          select: { setups: { select: { name: true } } },
        })
      : [];
    const inGroup = !!row.groupId && groupMates.length > 0;
    const modeKept = groupMates.some((mate) =>
      mate.setups.some(
        (setup) => modeSlug(setup.name) === modeSlug(current.name),
      ),
    );
    const usage = inGroup
      ? modeKept
        ? []
        : await this.resourceUsage([
            groupResourceId(row.groupId!, current.name),
          ])
      : await this.setupUsage([setupId]);
    if (usage.length) {
      throw new ConflictException({
        statusCode: 409,
        message:
          'Esta configuração é usada em composições. Tire-a das composições antes de excluir',
        compositions: usage,
      });
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.assetSetup.delete({ where: { id: setupId } });
      await this.syncProductivity(tx, id);
    });
    await this.audit.record({
      companyId,
      userId,
      entity: 'ASSET_SETUP',
      entityId: setupId,
      action: 'DELETE',
      before: current,
    });
    return this.detail(companyId, id, true);
  }

  /* ------------------------------------------------- leituras do contador */

  /**
   * As leituras do contador do bem (hodômetro, horímetro, contador de m²),
   * a mais recente primeiro, com a unidade do bem para a tela.
   */
  async readings(companyId: string, id: string, filter: ReadingFilterDto) {
    const row = await this.findRow(companyId, id);
    const page = filter.page ?? 1;
    const limit = Math.min(filter.limit ?? 50, ASSET_PAGE_LIMIT);
    const where = { assetId: id, companyId };
    const [total, rows] = await Promise.all([
      this.prisma.assetReading.count({ where }),
      this.prisma.assetReading.findMany({
        where,
        // No mesmo dia, o contador maior é o mais recente
        orderBy: [{ date: 'desc' }, { value: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return {
      unit: row.unit,
      data: rows.map(readingView),
      page,
      lastPage: Math.max(1, Math.ceil(total / limit)),
      total,
    };
  }

  /**
   * Grava o que o contador marcava no dia. O contador não volta: a leitura
   * não fica abaixo da maior de um dia anterior nem acima da menor de um
   * dia posterior (no mesmo dia, qualquer ordem vale). Só bem ativo.
   */
  async addReading(
    companyId: string,
    user: { userId?: string; companyId: string },
    id: string,
    dto: AssetReadingDto,
  ) {
    const row = await this.activeRow(companyId, id);
    const day = dto.date.slice(0, 10);
    // O dia de hoje é o de São Paulo, como o resto do sistema
    if (day > toProjectDateKey(new Date())) {
      bad('A leitura não pode ser de um dia que ainda não chegou');
    }
    const date = toDate(day)!;
    const [before, after] = await Promise.all([
      this.prisma.assetReading.findFirst({
        where: { assetId: id, companyId, date: { lt: date } },
        orderBy: [{ value: 'desc' }, { date: 'desc' }],
      }),
      this.prisma.assetReading.findFirst({
        where: { assetId: id, companyId, date: { gt: date } },
        orderBy: [{ value: 'asc' }, { date: 'asc' }],
      }),
    ]);
    const unit = row.unit ? UNIT_SYMBOL[row.unit] : null;
    if (before && dto.value < before.value) {
      bad(backwardsMessage(before, unit));
    }
    if (after && dto.value > after.value) bad(backwardsMessage(after, unit));

    const actor = await actorOfUser(this.prisma, user);
    const created = await this.prisma.assetReading.create({
      data: {
        companyId,
        assetId: id,
        date,
        value: dto.value,
        createdById: actor.id,
        createdByName: actor.name,
      },
    });
    const view = readingView(created);
    await this.audit.record({
      companyId,
      userId: actor.id,
      entity: 'ASSET_READING',
      entityId: created.id,
      action: 'CREATE',
      after: view,
    });
    return view;
  }

  /** Apaga a leitura digitada errado (a ordem das outras continua valendo). */
  async removeReading(
    companyId: string,
    userId: string,
    id: string,
    readingId: string,
  ) {
    await this.findRow(companyId, id);
    const reading = await this.prisma.assetReading.findFirst({
      where: { id: readingId, assetId: id, companyId },
    });
    if (!reading) throw new NotFoundException(READING_NOT_FOUND);
    await this.prisma.assetReading.delete({ where: { id: readingId } });
    await this.audit.record({
      companyId,
      userId,
      entity: 'ASSET_READING',
      entityId: readingId,
      action: 'DELETE',
      before: readingView(reading),
    });
  }

  /* ---------------------------------------------------------------- apoio */

  /** O bem na lista: depreciação e situação calculadas. */
  view(row: AssetRow, today: Date, withDetail: boolean, pool = 0) {
    const computed = computeAsset(row, today, pool);
    const base = {
      id: row.id,
      name: row.name,
      imageUrl: row.imageUrl,
      kind: row.kind,
      registerType: row.registerType,
      sector: row.sector?.name ?? null,
      sectorId: row.sectorId,
      groupId: row.groupId,
      group: row.group ? { id: row.group.id, name: row.group.name } : null,
      detailed: row.detailed,
      unit: row.unit,
      monthlyProductivity: row.detailed ? computed.productivity : null,
      acquisitionDate: dateOnly(row.acquisitionDate),
      acquisitionValue: row.acquisitionValue,
      usefulLifeMonths: row.usefulLifeMonths,
      residualPercent: row.residualPercent,
      ...computed.depreciation,
      status: computed.status,
      inactivatedAt: row.inactivatedAt,
      inactiveReason: row.inactiveReason,
      sale: row.soldAt
        ? {
            date: dateOnly(row.soldAt),
            saleValue: row.saleValue,
            saleResult: row.saleResult,
            financialEntryId: row.saleReceivableId,
          }
        : null,
    };
    if (!withDetail) return base;
    return {
      ...base,
      ownCost: computed.ownCost,
      costs: computed.costs.map((cost) => ({
        id: cost.id,
        name: cost.name,
        nature: cost.nature,
        unitCost: cost.unitCost,
        yieldAmount: cost.yieldAmount,
        yieldUnit: cost.yieldUnit,
        financialNatureId: cost.subCategoryId,
        chartAccount: cost.subCategory
          ? [cost.subCategory.code, cost.subCategory.description]
              .filter(Boolean)
              .join(' — ')
          : null,
        lastOccurrence: dateOnly(cost.lastOccurrence),
        blocksSchedule: cost.blocksSchedule,
        blockStart: cost.blockStart,
        blockMinutes: cost.blockMinutes,
        monthlyCost: cost.monthlyCost,
        setupId: cost.setupId,
      })),
      setups: row.setups.map((setup) => ({
        id: setup.id,
        name: setup.name,
        abbreviation: setup.abbreviation,
        unit: setup.unit,
        timePerUnit: setup.timePerUnit,
        monthlyProductivity: setup.monthlyProductivity,
        activityHours: Math.round(activityHoursOf(setup) * 100) / 100,
        unitCost: computed.setupUnitCosts.get(setup.id) ?? null,
        // O preço praticado, gravado pela Precificação › Máquinas
        salePrice: setup.salePrice ?? null,
      })),
    };
  }

  /** O detalhe com os processos e as composições que usam as configurações. */
  private async detailView(row: AssetRow) {
    const pool =
      row.active && row.detailed && row.companyId
        ? ((await this.pool?.poolOf(row.companyId, row.id)) ?? 0)
        : 0;
    const view = this.view(row, new Date(), true, pool) as ReturnType<
      AssetService['view']
    > & { setups: unknown[] };
    // Onde o bem é usado: pelas configurações dele e, no grupo, pelos modos
    // do grupo que ele faz (18/12/2026)
    const usage = row.setups.length
      ? await this.resourceUsage([
          ...row.setups.map((setup) => machineResourceId(setup.id)),
          ...(row.groupId
            ? row.setups.map((setup) =>
                groupResourceId(row.groupId!, setup.name),
              )
            : []),
        ])
      : [];
    return {
      ...view,
      processes: usage
        .filter((item) => item.kind === 'PROCESS')
        .map(({ id, name }) => ({ id, name })),
      // Os produtos cuja composição usa o bem direto, sem passar por processo
      products: usage
        .filter((item) => item.kind === 'PRODUCT')
        .map(({ id, name }) => ({ id, name })),
    };
  }

  private async findRow(companyId: string, id: string) {
    const row = await this.prisma.asset.findFirst({
      where: { id, companyId },
      include: ASSET_INCLUDE,
    });
    if (!row) throw new NotFoundException(ASSET_NOT_FOUND);
    return row;
  }

  private async activeRow(companyId: string, id: string) {
    const row = await this.findRow(companyId, id);
    if (!row.active) throw new NotFoundException(ASSET_NOT_FOUND);
    return row;
  }

  private async assertSector(companyId: string, sectorId: string) {
    const sector = await this.prisma.companySector.findFirst({
      where: { id: sectorId, companyId, isActive: true },
      select: { id: true },
    });
    if (!sector) throw new NotFoundException('Setor não encontrado');
  }

  // A foto vem do upload da API (ALT-16): nada de data URL
  private assertImage(imageUrl: string | null | undefined) {
    if (imageUrl && !/^https?:\/\//i.test(imageUrl)) {
      bad('Envie a foto pelo upload de arquivos');
    }
  }

  /**
   * O que a mudança de grupo (ou a saída de vez) faz nas composições:
   * devolve as trocas de recurso a gravar. Recusa quando alguma composição
   * ficaria sem máquina, dizendo quais; e pede o ok quando a entrada no
   * grupo leva as composições para ele.
   */
  private async groupChange(
    companyId: string,
    row: {
      id: string;
      name: string;
      groupId: string | null;
      setups: { id: string; name: string }[];
    },
    options: { toGroupId: string | null; leaves?: boolean; confirmed: boolean },
  ) {
    const othersOf = async (groupId: string | null) =>
      groupId
        ? {
            id: groupId,
            others: await this.prisma.asset.findMany({
              where: {
                companyId,
                groupId,
                active: true,
                detailed: true,
                id: { not: row.id },
              },
              select: {
                id: true,
                setups: { select: { id: true, name: true } },
              },
            }),
          }
        : null;
    const plan = planGroupChange({
      asset: { id: row.id, setups: row.setups },
      fromGroup: await othersOf(row.groupId),
      toGroup:
        options.toGroupId && options.toGroupId !== row.groupId
          ? await othersOf(options.toGroupId)
          : null,
      leaves: options.leaves,
    });

    // O que ficaria sem máquina: recusa e diz onde
    const stranded = await this.resourceUsage(plan.lost);
    if (stranded.length) {
      throw new ConflictException({
        statusCode: 409,
        code: 'ASSET_IN_USE',
        // Os nomes vão no próprio texto: o aviso aparece inteiro em qualquer
        // tela, mesmo na que só mostra a mensagem
        message: `Não é possível: ${row.name} está em composições que ficariam sem máquina (${stranded
          .slice(0, 8)
          .map((item) => item.name)
          .join(
            ', ',
          )}${stranded.length > 8 ? ` e mais ${stranded.length - 8}` : ''}). Tire-a dessas composições antes.`,
        compositions: stranded,
        blocked: true,
      });
    }
    // Entrar no grupo leva as composições para ele: pede o ok
    const joining = plan.moves.filter((move) =>
      move.from.startsWith('machine:'),
    );
    if (joining.length && !options.confirmed) {
      const usage = await this.resourceUsage(joining.map((move) => move.from));
      if (usage.length) {
        throw new ConflictException({
          statusCode: 409,
          message: GROUP_TAKES_OVER,
          compositions: usage,
        });
      }
    }
    return plan.moves;
  }

  /**
   * Só se agrupa o que faz o mesmo trabalho que é vendido (18/12/2026): os
   * modos de trabalho do bem, que são as configurações produtivas dele,
   * precisam combinar com os dos outros bens do grupo.
   */
  private async assertGroupAffinity(
    companyId: string,
    groupId: string,
    entering: AffinityMember,
  ) {
    const others = await this.prisma.asset.findMany({
      where: { companyId, groupId, active: true, id: { not: entering.id } },
      select: {
        id: true,
        name: true,
        setups: { select: { name: true, unit: true } },
      },
    });
    const problem = groupAffinityProblem(entering, others);
    if (problem) bad(problem);
  }

  /** O grupo tem a mesma unidade e o mesmo setor do bem (P-5.2). */
  private async assertGroup(
    companyId: string,
    groupId: string,
    unit: string | null,
    sectorId: string | null,
  ) {
    const group = await this.prisma.assetGroup.findFirst({
      where: { id: groupId, companyId },
    });
    if (!group) throw new NotFoundException('Grupo não encontrado');
    if (
      group.unit !== unit ||
      (group.sectorId !== null && group.sectorId !== sectorId)
    ) {
      bad('O grupo precisa ter a mesma unidade e o mesmo setor do bem');
    }
    // O grupo que nasceu cadastrado ganha o setor do primeiro bem
    if (group.sectorId === null && sectorId) {
      await this.prisma.assetGroup.update({
        where: { id: group.id },
        data: { sectorId },
      });
    }
  }

  private async assertCost(
    companyId: string,
    row: AssetRow,
    dto: AssetCostDto,
  ) {
    if ((dto.nature === 'FIXED') !== (dto.yieldUnit === 'MONTH')) {
      bad('O custo fixo rende por mês; o variável, por unidade');
    }
    if (dto.nature === 'SETUP_VARIABLE') {
      if (
        !dto.setupId ||
        !row.setups.some((setup) => setup.id === dto.setupId)
      ) {
        throw new NotFoundException(SETUP_NOT_FOUND);
      }
    }
    if (dto.financialNatureId) {
      const account = await this.prisma.subCategory.findFirst({
        where: { id: dto.financialNatureId, companyId },
        select: { id: true },
      });
      if (!account) throw new NotFoundException('Conta não encontrada');
    }
    // Bloquear a agenda pede a data da última vez, o horário e a duração
    if (dto.blocksSchedule) {
      if (dto.nature !== 'FIXED') {
        bad('Só a manutenção periódica (custo fixo) bloqueia a agenda');
      }
      if (!dto.lastOccurrence) {
        bad('Informe a última ocorrência para saber a próxima manutenção');
      }
      if (!dto.blockStart || !dto.blockMinutes) {
        bad('Informe o horário e a duração do bloqueio da agenda');
      }
    }
  }

  private assertSetup(
    row: AssetRow,
    dto: AssetSetupDto,
    currentId: string | null,
  ) {
    if (!row.detailed) bad('Só o bem detalhado tem configuração produtiva');
    if (dto.unit !== row.unit) bad('A configuração usa a unidade do bem');
    const name = dto.name.trim().toLowerCase();
    if (
      row.setups.some(
        (setup) =>
          setup.id !== currentId && setup.name.trim().toLowerCase() === name,
      )
    ) {
      bad('Já existe uma configuração com este nome neste bem');
    }
  }

  // A produtividade do bem é a soma das configurações (P-31)
  private async syncProductivity(
    tx: Prisma.TransactionClient,
    assetId: string,
  ) {
    const setups = await tx.assetSetup.findMany({
      where: { assetId },
      select: { monthlyProductivity: true },
    });
    if (!setups.length) return;
    await tx.asset.update({
      where: { id: assetId },
      data: {
        monthlyProductivity: setups.reduce(
          (sum, setup) => sum + setup.monthlyProductivity,
          0,
        ),
      },
    });
  }

  /**
   * Os processos e as composições de produto que usam as configurações do
   * bem como recurso de máquina (P-16, P-18).
   */
  async setupUsage(setupIds: string[]) {
    return this.resourceUsage(setupIds.map(machineResourceId));
  }

  /** Os produtos e os processos cujas linhas usam estes recursos. */
  async resourceUsage(resourceIds: string[]) {
    if (!resourceIds.length) return [];
    const options = await this.prisma.assemblyLineOption.findMany({
      where: { resourceId: { in: resourceIds } },
      select: {
        line: {
          select: {
            process: { select: { id: true, name: true } },
            block: {
              select: {
                assembly: {
                  select: { product: { select: { id: true, name: true } } },
                },
              },
            },
          },
        },
      },
    });
    const found = new Map<
      string,
      { kind: 'PROCESS' | 'PRODUCT'; id: string; name: string }
    >();
    for (const option of options) {
      const process = option.line.process;
      const product = option.line.block?.assembly.product;
      if (process) {
        found.set(`p:${process.id}`, { kind: 'PROCESS', ...process });
      }
      if (product) {
        found.set(`r:${product.id}`, { kind: 'PRODUCT', ...product });
      }
    }
    return [...found.values()];
  }

  /**
   * No rateio manual, a lista de equipamentos do setor mudou: o rateio não
   * se atualiza sozinho e o setor avisa até ser salvo de novo (BC-3.1).
   */
  private async markAllocationOutdated(sectorId: string | null) {
    if (!sectorId) return;
    await this.prisma.companySector.updateMany({
      where: { id: sectorId, allocationCriterion: 'MANUAL' },
      data: { allocationOutdated: true },
    });
  }
}

/** O bloqueio da agenda só vale ligado; desligado, limpa o período. */
function blockData(dto: AssetCostDto) {
  return dto.blocksSchedule
    ? {
        blocksSchedule: true,
        blockStart: dto.blockStart ?? null,
        blockMinutes: dto.blockMinutes ?? null,
      }
    : { blocksSchedule: false, blockStart: null, blockMinutes: null };
}
