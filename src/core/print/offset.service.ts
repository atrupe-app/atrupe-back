import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { CostBaseSnapshotService } from '../cost-base/cost-base-snapshot.service';
import { PricingParametersService } from '../pricing/pricing-parameters.service';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'nestjs-prisma';
import { PAPER_SELECT } from '../material/paper';
import { OffsetMachine, rankMachines } from '../material/offset-calc';
import { PRINT_PRODUCT_SELECT, bleedOf } from '../material/print-count';
import { OffsetMachineDto, OffsetPlanDto } from './offset.dto';

export const OFFSET_OFF =
  'A gráfica offset não está ligada. Ligue em Configurações › Empresa e sistema › O que a empresa faz.';
export const ASSET_NOT_FOUND = 'Patrimônio não encontrado';

type SetupRow = { id: string; unit: string; timePerUnit: number };
const SETUP_SELECT = {
  select: { id: true, unit: true, timePerUnit: true },
} as const;

const KEYS = [
  'maxWidth',
  'maxHeight',
  'minWidth',
  'minHeight',
  'gripperMm',
  'towers',
  'makereadySheetsPerPlate',
  'setupMinutesPerPlate',
  'sheetsPerHour',
  'plateCents',
  'engravingCents',
  'hourCents',
] as const;

/** A máquina offset gravada no patrimônio; nula quando falta algum campo. */
export function parseOffsetMachine(asset: {
  id: string;
  name: string;
  offset: unknown;
}): OffsetMachine | null {
  const raw = asset.offset as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') return null;
  const machine: Record<string, unknown> = {
    id: asset.id,
    name: asset.name,
    workAndTurn: raw.workAndTurn === true,
  };
  for (const key of KEYS) {
    const value = Number(raw[key]);
    if (!Number.isFinite(value) || value < 0) return null;
    machine[key] = value;
  }
  return machine as unknown as OffsetMachine;
}

/**
 * A gráfica offset (área 8 §3.11.1 e §3.11.2): a máquina offset no
 * patrimônio (OF-7) e o cálculo do trabalho (OF-1 a OF-6), com a escolha da
 * máquina pelo menor custo (OF-5). Tudo só existe para a empresa que liga
 * o Offset em O que a empresa faz (Maicol, 28/11/2026).
 */
@Injectable()
export class OffsetService {
  private readonly logger = new Logger(OffsetService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly costBase: CostBaseSnapshotService,
    private readonly pricing: PricingParametersService,
  ) {}

  /**
   * O custo-hora de cada máquina pela Base de custos, como o resto do
   * sistema: a configuração produtiva por hora do patrimônio; sem ela, a
   * por unidade com o tempo por unidade. O bem sem configuração (ou a base
   * ainda não calculada) fica com o custo-hora informado na máquina offset.
   */
  private async hourCostsOf(
    companyId: string,
    assets: { id: string; setups: SetupRow[] }[],
  ) {
    const result = new Map<string, number>();
    let lines: { kind: string; refId: string; cost: number | null }[] = [];
    try {
      lines = (await this.costBase.ratesOf(companyId)).machines;
    } catch (error) {
      this.logger.warn(
        `Base de custos da empresa ${companyId} não calculada: ${error?.message}`,
      );
      return result;
    }
    const costOf = new Map(
      lines
        .filter((line) => line.kind === 'setup' && (line.cost ?? 0) > 0)
        .map((line) => [line.refId, line.cost as number]),
    );
    for (const asset of assets) {
      const byHour = asset.setups.find(
        (setup) => setup.unit === 'HR' && costOf.has(setup.id),
      );
      if (byHour) {
        result.set(asset.id, Math.round(costOf.get(byHour.id)!));
        continue;
      }
      const timed = asset.setups.find(
        (setup) => setup.timePerUnit > 0 && costOf.has(setup.id),
      );
      if (timed) {
        result.set(
          asset.id,
          Math.round((costOf.get(timed.id)! * 60) / timed.timePerUnit),
        );
      }
    }
    return result;
  }

  private async assertOn(companyId: string) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { worksWithOffset: true },
    });
    if (!company?.worksWithOffset) throw new ForbiddenException(OFFSET_OFF);
  }

  /** As máquinas da empresa, com a configuração offset de cada uma. */
  async machines(companyId: string) {
    await this.assertOn(companyId);
    const assets = await this.prisma.asset.findMany({
      where: { companyId, active: true, kind: 'MACHINES' },
      select: { id: true, name: true, offset: true, setups: SETUP_SELECT },
      orderBy: { name: 'asc' },
    });
    const hourCosts = await this.hourCostsOf(companyId, assets);
    return {
      data: assets.map((asset) => {
        const machine = parseOffsetMachine(asset);
        return {
          id: asset.id,
          name: asset.name,
          // O custo-hora da Base de custos, quando o bem tem configuração:
          // é ele que o cálculo usa, no lugar do informado
          costBaseHourCents: hourCosts.get(asset.id) ?? null,
          offset: machine
            ? (({ id: _id, name: _name, ...rest }) => rest)(machine)
            : null,
        };
      }),
    };
  }

  /** Grava (ou tira, com nulo) a configuração offset do patrimônio. */
  async saveMachine(
    companyId: string,
    assetId: string,
    dto: OffsetMachineDto | null,
  ) {
    await this.assertOn(companyId);
    // Só a máquina do patrimônio vira máquina offset: a lista e o plano
    // olham o mesmo tipo
    const asset = await this.prisma.asset.findFirst({
      where: { id: assetId, companyId, kind: 'MACHINES' },
      select: { id: true },
    });
    if (!asset) throw new NotFoundException(ASSET_NOT_FOUND);
    if (dto && (dto.minWidth > dto.maxWidth || dto.minHeight > dto.maxHeight)) {
      throw new BadRequestException(
        'O formato mínimo precisa ser menor que o máximo',
      );
    }
    await this.prisma.asset.update({
      where: { id: assetId },
      data: {
        offset: dto
          ? ({ ...dto } as unknown as Prisma.InputJsonValue)
          : Prisma.DbNull,
      },
    });
    return this.machines(companyId);
  }

  /**
   * O plano do trabalho: para cada máquina offset que aceita o papel, a
   * folha de máquina, as peças por folha, as chapas, as folhas de acerto,
   * as folhas inteiras a comprar e o custo. A primeira da lista é a
   * escolhida (a de menor custo). O papel é o da variação.
   */
  async plan(companyId: string, productId: string, dto: OffsetPlanDto) {
    await this.assertOn(companyId);
    const product = await this.prisma.product.findFirst({
      where: { id: productId, companyId },
      select: {
        id: true,
        ...PRINT_PRODUCT_SELECT,
        items: { select: { width: true, height: true }, take: 1 },
        variations: { select: { id: true, paper: { select: PAPER_SELECT } } },
      },
    });
    if (!product) throw new NotFoundException('Produto não encontrado');
    const variation = dto.variationId
      ? product.variations.find((item) => item.id === dto.variationId)
      : product.variations.length === 1
        ? product.variations[0]
        : undefined;
    if (dto.variationId && !variation) {
      throw new NotFoundException('Variação não encontrada');
    }
    const paper = variation?.paper ?? null;
    const width = dto.width || product.items[0]?.width || 0;
    const height = dto.height || product.items[0]?.height || 0;
    const bleedMm = dto.bleedMm ?? bleedOf(null, product).mm;
    const warnings: string[] = [];
    if (!paper) warnings.push('Escolha o papel na variação do produto.');
    else if (!paper.sheetWidth || !paper.sheetHeight) {
      warnings.push('O papel não tem a medida da folha.');
    }
    if (!(width > 0) || !(height > 0)) {
      warnings.push('Informe o tamanho final da peça.');
    }

    const assets = await this.prisma.asset.findMany({
      where: {
        companyId,
        active: true,
        kind: 'MACHINES',
        offset: { not: Prisma.DbNull },
      },
      select: { id: true, name: true, offset: true, setups: SETUP_SELECT },
    });
    const hourCosts = await this.hourCostsOf(companyId, assets);
    const machines = assets
      .map(parseOffsetMachine)
      .filter((machine): machine is OffsetMachine => !!machine)
      .map((machine) => ({
        ...machine,
        hourCents: hourCosts.get(machine.id) ?? machine.hourCents,
      }));
    if (!machines.length) {
      warnings.push(
        'Nenhuma máquina offset cadastrada. Informe os dados da máquina no patrimônio.',
      );
    }
    if (warnings.length || !paper) {
      return {
        bleedMm,
        paper: paper?.name ?? null,
        viable: [],
        unfit: [],
        warnings,
      };
    }
    // O custo do papel é o do cadastro do material (a folha inteira)
    const material = await this.prisma.material.findUnique({
      where: { id: paper.id },
      select: { cost: true },
    });
    // Sem o custo da folha, o preço sugerido sairia sem o papel: avisa, e a
    // tela não aplica o preço sozinha
    const paperCostMissing = !((material?.cost ?? 0) > 0);
    if (paperCostMissing) {
      warnings.push(
        'O papel não tem custo no cadastro: o preço sugerido não inclui o papel.',
      );
    }
    const ranked = rankMachines(
      {
        width,
        height,
        quantity: dto.quantity,
        frontColors: dto.frontColors,
        backColors: dto.backColors,
        bleedMm,
        workAndTurn: dto.workAndTurn ?? 'AUTO',
      },
      {
        name: paper.name,
        width: paper.sheetWidth as number,
        height: paper.sheetHeight as number,
        costCents: material?.cost ?? 0,
      },
      machines,
    );
    if (!ranked.viable.length) {
      warnings.push(
        'A peça não cabe em nenhuma máquina offset com este papel.',
      );
    }
    // O preço sugerido é o custo com o markup de referência da Precificação
    // (PR-1), a mesma regra do recurso sem preço próprio na composição
    const markup = await this.pricing.referenceMarkupOf(companyId);
    return {
      bleedMm,
      paper: paper.name,
      paperCostMissing,
      viable: ranked.viable.map((result) => ({
        ...result,
        suggestedCents: Math.round(result.costs.totalCents * markup),
      })),
      unfit: ranked.unfit,
      warnings,
    };
  }
}
