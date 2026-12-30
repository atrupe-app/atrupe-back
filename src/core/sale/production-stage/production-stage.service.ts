import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import {
  DeliveryScheduleStatus,
  Prisma,
  ProductionStageStatus,
} from '@prisma/client';
import { UpdateProductionStageDto } from './dto/update-production-stage.dto';
import { UpdateItemStageDto, WorkListQueryDto } from './dto/item-stage.dto';
import {
  ItemStage,
  OPEN,
  StageStatus,
  itemChanges,
  orderStatusAfter,
} from './stage-aggregate';
import { PrismaService } from 'src/config/prisma/prisma.service';
import { assertBelongsToCompany } from 'src/shared/tenant/company-scope';
import { compositionMeasure } from '../quotation/quotation-items.service';

const STAGE_NOT_FOUND = 'Etapa de produção nao encontrada';
const MANAGED_BY_PRODUCTION =
  'As etapas desta venda seguem o gerenciador de produção';
const ITEM_STAGE_NOT_FOUND = 'Etapa do item não encontrada';
export const FIXED_STAGE =
  'Esta etapa é cobrada na composição do produto e não sai do pedido';
export const STAGE_ALREADY_IN_ORDER = 'O pedido já passa por este setor';
export const FIXED_STAGE_SECTOR =
  'Esta etapa é cobrada na composição do produto e o setor dela não muda no pedido';
export const SCHEDULE_CLOSED =
  'A agenda deste pedido foi cancelada ou já entregue e as etapas dela não mudam';
// Entrega e Cliente Retira não são etapas de produção
const DELIVERY_STAGES = ['Entrega', 'Cliente Retira'];
/** A agenda fechada: entregue (FINISHED, DONE) ou cancelada */
const CLOSED_SCHEDULE: DeliveryScheduleStatus[] = [
  'CANCELED',
  'FINISHED',
  'DONE',
];

/**
 * Quem age na etapa: o nome fica gravado ao concluir (§4.16). O token não
 * traz o nome; o serviço o busca pelo userId (withName).
 */
export type StageActor = { userId?: string | null; name?: string | null };

/** Quem pede a lista do setor: o usuário da sessão (o cargo diz se é admin). */
export type SectorViewer = {
  companyId: string;
  userId?: string | null;
  role?: string | null;
  isAdmin?: boolean;
  isSystemAdmin?: boolean;
  /** Tem no cargo a permissão de ver todos os gerenciadores */
  seesAll?: boolean;
};

// O fluxo dos gerenciadores criados pelo LITE: o mesmo nome do padrão do
// ELITE (production-config.service)
const LITE_FLOW = 'Comunicação Visual';

export const NO_SECTOR_ACCESS = 'Você não tem acesso a este setor.';

/**
 * Concluir grava quem e quando; sair de concluído limpa. Sem mudança de
 * concluído (a pendência, a volta de outro estado), não mexe.
 */
const doneData = (
  status: string | undefined,
  actor?: StageActor,
  from?: string | null,
) =>
  status === 'DONE' && from !== 'DONE'
    ? {
        doneAt: new Date(),
        doneById: actor?.userId ?? null,
        doneByName: actor?.name ?? null,
      }
    : status && status !== 'DONE' && from === 'DONE'
      ? { doneAt: null, doneById: null, doneByName: null }
      : {};

/** "4 un · 1 × 0,5 m", como na Agenda de entrega (design §7). */
const workMeasure = (
  quantity: number,
  lines: { quantity: number; width: number | null; height: number | null }[],
) => {
  const mm = (value: number) =>
    (value / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 2 });
  const {
    quantity: total,
    width,
    height,
  } = compositionMeasure(quantity, lines);
  const size =
    width && height
      ? ` · ${mm(width)} × ${mm(height)} m`
      : width
        ? ` · ${mm(width)} m`
        : '';
  return `${total} un${size}`;
};

const WORK_OPEN: ProductionStageStatus[] = [
  'NOT_STARTED',
  'IN_PROGRESS',
  'PAUSED',
  'PENDING',
  'WAITING_PRODUCTION',
  'OVERDUE',
];

/**
 * A agenda de entrega da empresa: a companyId da agenda é opcional, então
 * vale também a empresa do orçamento ou do pedido dela.
 */
function scheduleOfCompany(
  companyId: string,
): Prisma.DeliveryScheduleWhereInput {
  return {
    OR: [
      { companyId },
      { quotation: { companyId } },
      { order: { quotation: { companyId } } },
    ],
  };
}

/**
 * Uma agenda por vez ao acrescentar setor: dois cliques ao mesmo tempo
 * leriam as etapas sem o setor e o criariam duas vezes. A trava, presa até o
 * fim da transação, faz o segundo esperar o primeiro e ver a etapa dele (o
 * padrão de stock/purchasing/numbering.ts).
 */
const lockSchedule = (tx: Prisma.TransactionClient, scheduleId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`schedule-stage:${scheduleId}`}))`;

@Injectable()
export class ProductionStageService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * O nome de quem concluiu (§4.16): o req.user do JwtStrategy não traz o
   * nome, então ele vem do cadastro, uma vez por requisição. Sem userId ou
   * com o nome já dado, não busca.
   */
  private async withName(actor?: StageActor): Promise<StageActor | undefined> {
    if (!actor?.userId || actor.name) return actor;
    const user = await this.prisma.user.findUnique({
      where: { id: actor.userId },
      select: { name: true },
    });
    return { ...actor, name: user?.name ?? null };
  }

  /** A agenda cancelada ou já entregue não ganha nem perde etapa. */
  private async assertScheduleOpen(scheduleId: string) {
    const schedule = await this.prisma.deliverySchedule.findUnique({
      where: { id: scheduleId },
      select: { status: true },
    });
    if (schedule && CLOSED_SCHEDULE.includes(schedule.status)) {
      throw new BadRequestException(SCHEDULE_CLOSED);
    }
  }

  // Toda leitura e escrita fica nas agendas da empresa da sessão: a lista
  // trazia as etapas de todas as empresas, e o id de outra empresa alterava
  // ou apagava a etapa dela e recalculava a agenda dela
  findAll(companyId: string) {
    return this.prisma.productionStage.findMany({
      where: { schedule: scheduleOfCompany(companyId) },
    });
  }

  async findOne(id: string, companyId: string) {
    const productionStage = await this.prisma.productionStage.findFirst({
      where: { id, schedule: scheduleOfCompany(companyId) },
    });
    if (!productionStage) {
      throw new NotFoundException(STAGE_NOT_FOUND);
    }
    return productionStage;
  }

  async update(
    id: string,
    updateProductionStageDto: UpdateProductionStageDto,
    companyId: string,
    actor?: StageActor,
  ) {
    const productionStage = await this.findOne(id, companyId);
    await this.assertNotManaged(productionStage.scheduleId);
    // O setor da etapa (stageId) precisa ser da empresa: antes, o de outra
    // empresa era gravado e aparecia, com nome e ícone, na agenda
    await assertBelongsToCompany(
      this.prisma.companySector,
      updateProductionStageDto.stageId,
      { companyId },
      'Setor não encontrado.',
    );
    // Trocar o setor da etapa tiraria do pedido o ícone fixo (§4.16), que
    // veio de uma etapa de cobrança do produto e não sai (como no remove)
    if (
      updateProductionStageDto.stageId !== undefined &&
      productionStage.stageId &&
      updateProductionStageDto.stageId !== productionStage.stageId
    ) {
      const fixed = await this.prisma.productionItemStage.count({
        where: {
          scheduleId: productionStage.scheduleId,
          stageId: productionStage.stageId,
          fixed: true,
        },
      });
      if (fixed > 0) throw new BadRequestException(FIXED_STAGE_SECTOR);
    }

    // O anterior só muda quando o estado muda: gravar o mesmo estado (só a
    // nota, ou o setor) não perde para onde voltar
    const from = productionStage.status as StageStatus;
    const next = updateProductionStageDto.status as StageStatus | undefined;
    updateProductionStageDto.prevStatus =
      next && next !== from ? from : productionStage.prevStatus;
    // Com a troca de estado, os itens podem ser concluídos: o nome de quem
    // concluiu vem do cadastro, uma vez só
    const who = next ? await this.withName(actor) : actor;

    try {
      await this.prisma.productionStage.update({
        where: { id },
        data: updateProductionStageDto,
      });

      // Com etapas por item (§4.7), a ação no pedido vale para os itens
      // abertos daquele setor, e o pedido volta a ser o resumo deles
      const stageId =
        updateProductionStageDto.stageId ?? productionStage.stageId;
      if (next && stageId) {
        await this.applyToItems(
          productionStage.scheduleId,
          stageId,
          from,
          next,
          updateProductionStageDto.notes,
          who,
        );
      }

      await this.updateStatusIfAllStagesAreDone(productionStage.scheduleId);
    } catch (error) {
      console.error(error);
      throw new BadRequestException(
        'Não foi possível atualizar a etapa de produção.',
      );
    }
  }

  /**
   * A troca de estado na etapa de um item (área 9 §4.7; Maicol, 23/11/2026).
   * Vale só para aquele item; a etapa do pedido no mesmo setor é recalculada.
   */
  async updateItem(
    id: string,
    dto: UpdateItemStageDto,
    companyId: string,
    actor?: StageActor,
    // Pela lista do setor, o servidor confere o acesso de quem pediu
    viewer?: SectorViewer,
  ) {
    const item = await this.prisma.productionItemStage.findFirst({
      where: { id, schedule: scheduleOfCompany(companyId) },
    });
    if (!item) throw new NotFoundException(ITEM_STAGE_NOT_FOUND);
    await this.assertNotManaged(item.scheduleId);
    if (viewer) {
      const allowed = await this.allowedSectors(viewer);
      if (allowed && !allowed.includes(item.stageId)) {
        throw new ForbiddenException(NO_SECTOR_ACCESS);
      }
    }
    // O nome vem do cadastro em toda ação: o histórico grava quem fez
    // (26/12/2026); antes, só ao concluir
    const who = await this.withName(actor);
    await this.prisma.productionItemStage.update({
      where: { id },
      data: {
        status: dto.status,
        // Gravar o mesmo estado (só a nota) não perde para onde voltar
        prevStatus: dto.status === item.status ? item.prevStatus : item.status,
        ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
        ...doneData(dto.status, who, item.status),
      },
    });
    await this.logItem(id, item.status, dto.status, dto.notes, who);
    await this.syncOrderStage(item.scheduleId, item.stageId);
    await this.updateStatusIfAllStagesAreDone(item.scheduleId);
    return { ok: true };
  }

  /**
   * Aplica a ação do pedido aos itens do setor e recalcula o pedido. Cada
   * item recebe a troca que lhe cabe (itemChanges): tirar a pendência devolve
   * a cada item o próprio estado anterior, e voltar o pedido fechado reabre
   * os itens da etapa, em vez de o resumo desfazer a volta em silêncio.
   */
  private async applyToItems(
    scheduleId: string,
    stageId: string,
    from: StageStatus,
    next: StageStatus,
    notes?: string,
    actor?: StageActor,
  ) {
    const items = await this.prisma.productionItemStage.findMany({
      where: { scheduleId, stageId },
      select: { id: true, status: true, prevStatus: true },
    });
    if (!items.length) return;
    for (const item of itemChanges(items as ItemStage[], from, next)) {
      await this.prisma.productionItemStage.update({
        where: { id: item.id },
        data: {
          status: item.status,
          prevStatus: item.prevStatus,
          ...(notes !== undefined ? { notes } : {}),
          ...doneData(
            item.status,
            actor,
            items.find((row) => row.id === item.id)?.status,
          ),
        },
      });
      await this.logItem(
        item.id,
        items.find((row) => row.id === item.id)?.status ?? null,
        item.status,
        notes,
        actor,
        true,
      );
    }
    await this.syncOrderStage(scheduleId, stageId, next);
  }

  /**
   * A etapa do pedido no setor = o resumo das etapas dos itens (§4.7). Com
   * a ação feita no pedido, cancelar fica cancelado (orderStatusAfter).
   */
  private async syncOrderStage(
    scheduleId: string,
    stageId: string,
    action?: StageStatus,
  ) {
    const items = await this.prisma.productionItemStage.findMany({
      where: { scheduleId, stageId },
      select: { status: true },
    });
    if (!items.length) return;
    const status = orderStatusAfter(
      items.map((item) => item.status as StageStatus),
      action,
    );
    const order = await this.prisma.productionStage.findFirst({
      where: { scheduleId, stageId },
      select: { id: true, status: true },
    });
    if (!order || order.status === status) return;
    await this.prisma.productionStage.update({
      where: { id: order.id },
      data: { status, prevStatus: order.status },
    });
  }

  /**
   * Concluir tudo de uma vez (gerencial; Maicol, 23/11/2026): finaliza as
   * etapas de produção e as dos itens das agendas escolhidas, para quem não
   * usou a agenda do jeito certo limpar e começar de novo. Entrega e Cliente
   * Retira ficam como estão; a venda que segue o gerenciador fica de fora
   * (skipped), e a agenda cancelada ou já entregue também (closed): concluir
   * as etapas dela a traria de volta para a entrega. Cada etapa guarda o
   * estado de antes (prevStatus), como na troca de uma etapa.
   */
  async finishAll(
    scheduleIds: string[],
    companyId: string,
    actor?: StageActor,
  ) {
    const schedules = await this.prisma.deliverySchedule.findMany({
      where: { id: { in: scheduleIds }, ...scheduleOfCompany(companyId) },
      select: { id: true, status: true },
    });
    const ids: string[] = [];
    let skipped = 0;
    let closed = 0;
    for (const { id, status } of schedules) {
      if (CLOSED_SCHEDULE.includes(status)) {
        closed++;
        continue;
      }
      if (await this.isManaged(id)) {
        skipped++;
        continue;
      }
      ids.push(id);
    }
    if (ids.length) {
      const who = await this.withName(actor);
      // O histórico de cada etapa, marcado como conclusão agrupada
      // (26/12/2026): lido antes, porque o updateMany não devolve as linhas
      const concluded = await this.prisma.productionItemStage.findMany({
        where: { scheduleId: { in: ids }, status: { in: [...OPEN] } },
        select: { id: true, status: true },
      });
      // Um updateMany por estado aberto: cada etapa grava o próprio anterior
      await this.prisma.$transaction([
        ...OPEN.map((status) =>
          this.prisma.productionItemStage.updateMany({
            where: { scheduleId: { in: ids }, status },
            // Quem concluiu fica gravado (§4.16)
            data: {
              status: 'DONE',
              prevStatus: status,
              ...doneData('DONE', who, status),
            },
          }),
        ),
        ...OPEN.map((status) =>
          this.prisma.productionStage.updateMany({
            where: {
              scheduleId: { in: ids },
              status,
              OR: [
                { stageId: null },
                { stage: { name: { notIn: DELIVERY_STAGES } } },
              ],
            },
            data: { status: 'DONE', prevStatus: status },
          }),
        ),
        this.prisma.productionItemStageHistory.createMany({
          data: concluded.map((row) => ({
            itemStageId: row.id,
            fromStatus: row.status,
            toStatus: 'DONE',
            byId: who?.userId ?? null,
            byName: who?.name ?? null,
            grouped: true,
          })),
        }),
      ]);
    }
    for (const id of ids) await this.updateStatusIfAllStagesAreDone(id);
    return {
      finished: ids.length,
      skipped,
      closed,
      notFound: scheduleIds.length - schedules.length,
    };
  }

  async updateStatusIfAllStagesAreDone(scheduleId: string) {
    // Buscar o status atual da entrega
    const deliverySchedule = await this.prisma.deliverySchedule.findUnique({
      where: { id: scheduleId },
      select: { status: true },
    });

    // Entregue ou cancelada, não faz nada: a cancelada voltaria para a
    // produção ou a entrega
    if (
      !deliverySchedule ||
      CLOSED_SCHEDULE.includes(deliverySchedule.status)
    ) {
      return;
    }

    // Buscar todas as etapas de produção dessa agenda
    const allStages = await this.prisma.productionStage.findMany({
      where: { scheduleId },
      select: {
        id: true,
        status: true,
        stage: {
          select: {
            id: true,
            name: true,
            icon: true,
            color: true,
          },
        },
      },
    });

    // Separar a etapa de entrega
    const productionStages = allStages.filter(
      (stage) => !DELIVERY_STAGES.includes(stage.stage?.name ?? ''),
    );

    // Verificar se todas as etapas estão "DONE" ou "CANCELED"
    const allDoneOrCanceled = productionStages.every((stage) =>
      ['DONE', 'CANCELED'].includes(stage.status),
    );

    // Definir o novo status da entrega
    const newStatus = allDoneOrCanceled ? 'DELIVERING' : 'IN_PRODUCTION';

    // Atualizar o status da agenda de entrega
    await this.prisma.deliverySchedule.update({
      where: { id: scheduleId },
      data: { status: newStatus },
    });
  }

  /** Recalcula a agenda pela rota: só a agenda da empresa da sessão */
  async updateScheduleOfCompany(scheduleId: string, companyId: string) {
    const schedule = await this.prisma.deliverySchedule.findFirst({
      where: { id: scheduleId, ...scheduleOfCompany(companyId) },
      select: { id: true },
    });
    if (!schedule) {
      throw new NotFoundException('Agenda de entrega não encontrada.');
    }
    return this.updateStatusIfAllStagesAreDone(scheduleId);
  }

  /**
   * No ELITE, a venda com projeto de produção tem as etapas espelhadas das
   * tarefas do gerenciador, sem edição na agenda (D20, PO 14/10/2026).
   */
  private async assertNotManaged(scheduleId: string) {
    if (await this.isManaged(scheduleId)) {
      throw new ConflictException(MANAGED_BY_PRODUCTION);
    }
  }

  private async isManaged(scheduleId: string) {
    const managed = await this.prisma.productionProject.count({
      where: {
        quotation: {
          OR: [
            { DeliverySchedule: { is: { id: scheduleId } } },
            {
              deliveryInfo: {
                is: { deliverySchedule: { is: { id: scheduleId } } },
              },
            },
          ],
        },
      },
    });
    return managed > 0;
  }

  /**
   * O histórico da etapa do item (26/12/2026): cada troca de estado, com
   * quem fez e quando. Gravar a mesma situação sem nota não gera linha.
   */
  private async logItem(
    itemStageId: string,
    from: string | null | undefined,
    to: string | null | undefined,
    notes: string | undefined,
    actor?: StageActor,
    // Veio de uma ação em grupo: pela linha da ordem ou por vários pedidos
    grouped = false,
  ) {
    if (!to || (from === to && notes === undefined)) return;
    const who = await this.withName(actor);
    await this.prisma.productionItemStageHistory.create({
      data: {
        itemStageId,
        fromStatus: from ?? null,
        toStatus: to,
        notes: notes?.trim() || null,
        byId: who?.userId ?? null,
        byName: who?.name ?? null,
        grouped,
      },
    });
  }

  async itemHistory(id: string, companyId: string) {
    const item = await this.prisma.productionItemStage.findFirst({
      where: { id, schedule: scheduleOfCompany(companyId) },
      select: { id: true },
    });
    if (!item) throw new NotFoundException(ITEM_STAGE_NOT_FOUND);
    return this.prisma.productionItemStageHistory.findMany({
      where: { itemStageId: id },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        fromStatus: true,
        toStatus: true,
        notes: true,
        byName: true,
        grouped: true,
        createdAt: true,
      },
    });
  }

  /**
   * Os setores que a pessoa vê na lista de trabalhos (gerenciador
   * simplificado do LITE, 26/12/2026); null = todos. O acesso vem dos
   * gerenciadores de produção, os mesmos do ELITE: no LITE há um por setor.
   * Veem todos o administrador, quem tem a permissão "ver todos os
   * gerenciadores" no cargo e o perfil de gerente do ELITE. O gerenciador
   * sem ninguém adicionado fica só com eles (27/12/2026, igual ao ELITE);
   * o setor sem gerenciador ativo segue aberto.
   */
  async allowedSectors(viewer: SectorViewer): Promise<string[] | null> {
    if (viewer.isSystemAdmin || viewer.isAdmin || viewer.seesAll) return null;
    const [role, employee, managed] = await Promise.all([
      viewer.role
        ? this.prisma.role.findUnique({
            where: { id: viewer.role },
            select: { isAdmin: true },
          })
        : null,
      viewer.userId
        ? this.prisma.employee.findFirst({
            where: {
              companyId: viewer.companyId,
              userId: viewer.userId,
              isActive: true,
            },
            select: {
              productionProfile: { select: { role: true } },
              productionManagerUsers: {
                where: { manager: { isActive: true } },
                select: { manager: { select: { sectorId: true } } },
              },
            },
          })
        : null,
      this.prisma.productionManager.findMany({
        where: {
          companyId: viewer.companyId,
          isActive: true,
        },
        distinct: ['sectorId'],
        select: { sectorId: true },
      }),
    ]);
    if (role?.isAdmin || employee?.productionProfile?.role === 'MANAGER') {
      return null;
    }
    if (!managed.length) return null;
    const closed = new Set(managed.map((row) => row.sectorId));
    const mine = new Set(
      (employee?.productionManagerUsers ?? []).map(
        (row) => row.manager.sectorId,
      ),
    );
    const sectors = await this.prisma.companySector.findMany({
      where: { companyId: viewer.companyId, isProductionStage: true },
      select: { id: true },
    });
    return sectors
      .map((sector) => sector.id)
      .filter((id) => !closed.has(id) || mine.has(id));
  }

  /**
   * Os gerenciadores do LITE: um por setor de produção ativo, criado na
   * primeira vez com o nome do setor. São os mesmos cadastros que o ELITE
   * edita livremente (nome, setor, tempo), então nada se refaz ao subir de
   * plano.
   */
  private async ensureSectorManagers(companyId: string) {
    const sectors = await this.prisma.companySector.findMany({
      where: { companyId, isProductionStage: true, isActive: true },
      select: {
        id: true,
        name: true,
        productionManagers: { select: { id: true }, take: 1 },
      },
    });
    const missing = sectors.filter(
      (sector) =>
        !sector.productionManagers.length &&
        !DELIVERY_STAGES.includes(sector.name),
    );
    if (!missing.length) return;
    const flow =
      (await this.prisma.productionFlow.findFirst({
        where: { companyId },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      })) ??
      (await this.prisma.productionFlow.upsert({
        where: { companyId_name: { companyId, name: LITE_FLOW } },
        create: { companyId, name: LITE_FLOW },
        update: {},
        select: { id: true },
      }));
    await this.prisma.productionManager.createMany({
      data: missing.map((sector) => ({
        companyId,
        name: sector.name,
        sectorId: sector.id,
        flowId: flow.id,
      })),
    });
  }

  /** A configuração dos gerenciadores: cada um com o setor e quem acessa. */
  async accessConfig(companyId: string) {
    await this.ensureSectorManagers(companyId);
    const [people, managers] = await Promise.all([
      this.prisma.employee.findMany({
        where: {
          companyId,
          isActive: true,
          userId: { not: null },
          user: { isActive: true },
        },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, user: { select: { name: true } } },
      }),
      this.prisma.productionManager.findMany({
        where: { companyId, sector: { isProductionStage: true } },
        orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
        select: {
          id: true,
          name: true,
          isActive: true,
          sector: { select: { id: true, name: true, icon: true } },
          users: { select: { employeeId: true } },
        },
      }),
    ]);
    return {
      people: people.map((person) => ({
        id: person.id,
        name: person.name || person.user?.name || '',
      })),
      managers: managers.map((manager) => ({
        id: manager.id,
        name: manager.name,
        active: manager.isActive,
        sector: manager.sector,
        employeeIds: manager.users.map((row) => row.employeeId),
      })),
    };
  }

  private async companyEmployees(companyId: string, ids: string[]) {
    const unique = [...new Set(ids)];
    const found = await this.prisma.employee.findMany({
      where: {
        id: { in: unique },
        companyId,
        isActive: true,
        userId: { not: null },
      },
      select: { id: true },
    });
    if (found.length !== unique.length) {
      throw new BadRequestException(
        'Só entra no gerenciador quem tem usuário ativo nesta empresa.',
      );
    }
    return unique;
  }

  /** Grava o nome, a situação e quem acessa o gerenciador. */
  async saveManager(
    companyId: string,
    managerId: string,
    dto: { name?: string; active?: boolean; employeeIds?: string[] },
  ) {
    const manager = await this.prisma.productionManager.findFirst({
      where: { id: managerId, companyId },
      select: { id: true },
    });
    if (!manager) throw new NotFoundException('Gerenciador não encontrado.');
    const name = dto.name?.trim();
    if (dto.name !== undefined && !name) {
      throw new BadRequestException('Informe o nome do gerenciador.');
    }
    const ids =
      dto.employeeIds !== undefined
        ? await this.companyEmployees(companyId, dto.employeeIds)
        : null;
    await this.prisma.$transaction([
      this.prisma.productionManager.update({
        where: { id: managerId },
        data: {
          ...(name ? { name } : {}),
          ...(dto.active !== undefined ? { isActive: dto.active } : {}),
        },
      }),
      ...(ids
        ? [
            this.prisma.productionManagerUser.deleteMany({
              where: { managerId, employeeId: { notIn: ids } },
            }),
            this.prisma.productionManagerUser.createMany({
              data: ids.map((employeeId) => ({ managerId, employeeId })),
              skipDuplicates: true,
            }),
          ]
        : []),
    ]);
    return this.accessConfig(companyId);
  }

  /**
   * A lista de trabalhos do LITE (área 9 §4.16; Maicol, 26/11/2026): as
   * etapas dos itens, de todos os setores ou de um, na ordem da entrega. É o
   * mesmo registro da Agenda de entrega: concluir aqui conclui lá. A venda
   * que segue o gerenciador (ELITE) fica de fora.
   */
  async workList(
    companyId: string,
    query: WorkListQueryDto,
    viewer?: SectorViewer,
  ) {
    const done = query.view === 'done';
    // Os gerenciadores nascem aqui também: a regra de acesso não pode
    // depender de alguém ter aberto a configuração antes (27/12/2026)
    await this.ensureSectorManagers(companyId);
    const allowed = viewer ? await this.allowedSectors(viewer) : null;
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const base: Prisma.ProductionItemStageWhereInput = {
      schedule: {
        AND: [
          scheduleOfCompany(companyId),
          { isActive: true },
          done ? {} : { status: { in: ['IN_PRODUCTION', 'DELIVERING'] } },
        ],
      },
      // O que vira tarefa no gerenciador (PRO e ELITE) fica lá. Aqui ficam o
      // pedido sem projeto de produção e, no pedido com projeto, o item sem
      // composição: ele continua produzindo pelas etapas do LITE (Maicol,
      // 27/11/2026). Antes, esse item não aparecia em tela nenhuma
      quotationProduct: {
        OR: [
          { quotation: { productionProject: null } },
          { snapshot: { is: null } },
        ],
      },
      status: done ? 'DONE' : { in: WORK_OPEN },
      ...(done ? { updatedAt: { gte: since } } : {}),
      ...(allowed ? { stageId: { in: allowed } } : {}),
    };
    const [rows, counts] = await Promise.all([
      this.prisma.productionItemStage.findMany({
        where: {
          ...base,
          ...(query.stageId
            ? {
                stageId:
                  allowed && !allowed.includes(query.stageId)
                    ? { in: [] }
                    : query.stageId,
              }
            : {}),
        },
        include: {
          stage: { select: { id: true, name: true, icon: true, color: true } },
          schedule: {
            select: { id: true, scheduledDate: true, addScheduleTime: true },
          },
          quotationProduct: {
            select: {
              id: true,
              description: true,
              quantity: true,
              // A imagem do trabalho (Maicol, 27/12/2026): a trocada no
              // orçamento ou, sem ela, a do cadastro do produto
              imageUrl: true,
              product: { select: { imageUrl: true } },
              items: {
                select: { quantity: true, width: true, height: true },
                orderBy: { createdAt: 'asc' },
              },
              // Os complementos do item e a etapa de cada um (20/12/2026):
              // o setor vê o que vai fazer naquele trabalho
              lines: {
                where: { product: { isComplement: true } },
                orderBy: { createdAt: 'asc' },
                select: {
                  name: true,
                  product: {
                    select: {
                      items: {
                        orderBy: { position: 'asc' },
                        take: 1,
                        select: { sectorId: true },
                      },
                    },
                  },
                },
              },
              quotation: {
                select: {
                  id: true,
                  quotationNumber: true,
                  description: true,
                  approvedAt: true,
                  series: { select: { code: true } },
                  client: { select: { name: true } },
                },
              },
            },
          },
        },
        // Nos concluídos, o sem data (de antes da coluna) vai para o fim
        orderBy: done
          ? [{ doneAt: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }]
          : query.order === 'approval'
            ? [
                {
                  quotationProduct: {
                    quotation: { approvedAt: { sort: 'asc', nulls: 'last' } },
                  },
                },
                { schedule: { scheduledDate: 'asc' } },
                { order: 'asc' },
              ]
            : [{ schedule: { scheduledDate: 'asc' } }, { order: 'asc' }],
        take: 300,
      }),
      done
        ? Promise.resolve([])
        : this.prisma.productionItemStage.groupBy({
            by: ['stageId'],
            where: base,
            _count: { _all: true },
          }),
    ]);

    // O que ainda falta antes, no mesmo item: "depois de Impressão"
    const siblings = rows.length
      ? await this.prisma.productionItemStage.findMany({
          where: {
            quotationProductId: {
              in: [...new Set(rows.map((row) => row.quotationProductId))],
            },
          },
          select: {
            id: true,
            quotationProductId: true,
            scheduleId: true,
            order: true,
            status: true,
            stage: {
              select: { id: true, name: true, icon: true, color: true },
            },
          },
          orderBy: { order: 'asc' },
        })
      : [];

    // O nome do gerenciador de cada setor (Configurações › Produção): o
    // cartão e o título do setor acompanham quando ele é renomeado
    const managers = await this.prisma.productionManager.findMany({
      where: { companyId, isActive: true },
      orderBy: { createdAt: 'asc' },
      select: { sectorId: true, name: true },
    });
    const names: Record<string, string> = {};
    for (const manager of managers) {
      if (!names[manager.sectorId]) names[manager.sectorId] = manager.name;
    }

    return {
      // Os setores que a pessoa vê; null = todos
      allowed,
      names,
      counts: Object.fromEntries(
        (counts as { stageId: string; _count: { _all: number } }[]).map(
          (row) => [row.stageId, row._count._all],
        ),
      ),
      items: rows.map((row) => {
        const quotation = row.quotationProduct.quotation;
        return {
          id: row.id,
          status: row.status,
          notes: row.notes,
          fixed: row.fixed,
          doneAt: row.doneAt,
          doneByName: row.doneByName,
          sector: row.stage,
          scheduleId: row.scheduleId,
          scheduledDate: row.schedule.scheduledDate,
          addScheduleTime: row.schedule.addScheduleTime,
          approvedAt: quotation.approvedAt,
          quotationId: quotation.id,
          reference: [quotation.quotationNumber, quotation.series?.code]
            .filter(
              (part) => part !== null && part !== undefined && part !== '',
            )
            .join('-'),
          client: quotation.client?.name ?? null,
          description: quotation.description,
          item: row.quotationProduct.description ?? '',
          image:
            row.quotationProduct.imageUrl ||
            row.quotationProduct.product?.imageUrl ||
            null,
          // O que este setor faz a mais neste item: os complementos da etapa
          // dele. Dois do mesmo setor ficam no mesmo trabalho
          complements: (row.quotationProduct.lines ?? [])
            .filter((line) => line.product?.items[0]?.sectorId === row.stageId)
            .map((line) => line.name),
          measure: workMeasure(
            row.quotationProduct.quantity,
            row.quotationProduct.items,
          ),
          // O fluxo inteiro do item, só para ver (§4.16): na tela do setor
          // se conclui só a etapa dele
          flow: siblings
            .filter(
              (other) =>
                other.quotationProductId === row.quotationProductId &&
                other.scheduleId === row.scheduleId,
            )
            .map((other) => ({
              id: other.id,
              sector: other.stage,
              status: other.status,
              current: other.id === row.id,
            })),
          // A lista não espera mais o setor anterior; o campo fica vazio para
          // o front de antes (o back sobe primeiro) não cair no .length
          waitingFor: [] as string[],
        };
      }),
    };
  }

  /**
   * Acrescenta ao pedido um ícone livre (área 9 §4.16; Maicol, 26/11/2026):
   * o setor entra antes da Entrega ou do Cliente Retira, e cada item do
   * pedido passa por ele.
   */
  async addToSchedule(scheduleId: string, stageId: string, companyId: string) {
    const schedule = await this.prisma.deliverySchedule.findFirst({
      where: { id: scheduleId, ...scheduleOfCompany(companyId) },
      select: { id: true, status: true },
    });
    if (!schedule) throw new NotFoundException('Agenda não encontrada');
    // A cancelada também: o setor novo a traria de volta para a produção
    if (CLOSED_SCHEDULE.includes(schedule.status)) {
      throw new BadRequestException(SCHEDULE_CLOSED);
    }
    await this.assertNotManaged(scheduleId);
    const sector = await this.prisma.companySector.findFirst({
      where: {
        id: stageId,
        companyId,
        isActive: true,
        isProductionStage: true,
      },
      select: { id: true, name: true },
    });
    if (!sector || DELIVERY_STAGES.includes(sector.name)) {
      throw new NotFoundException('Setor não encontrado.');
    }
    await this.prisma.$transaction(async (tx) => {
      // Com a agenda travada, as etapas lidas aqui são as de agora: o
      // segundo clique vê o setor que o primeiro criou
      await lockSchedule(tx, scheduleId);
      const stages = await tx.productionStage.findMany({
        where: { scheduleId },
        select: { id: true, stageId: true, order: true, stage: true },
        orderBy: { order: 'asc' },
      });
      if (stages.some((stage) => stage.stageId === stageId)) {
        throw new ConflictException(STAGE_ALREADY_IN_ORDER);
      }
      const delivery = stages.filter((stage) =>
        DELIVERY_STAGES.includes(stage.stage?.name ?? ''),
      );
      const production = stages.filter((stage) => !delivery.includes(stage));
      const order =
        Math.max(0, ...production.map((stage) => stage.order ?? 0)) + 1;
      const items = await tx.quotationProduct.findMany({
        where: {
          quotation: {
            OR: [
              { DeliverySchedule: { is: { id: scheduleId } } },
              {
                deliveryInfo: {
                  is: { deliverySchedule: { is: { id: scheduleId } } },
                },
              },
            ],
          },
        },
        select: {
          id: true,
          productionItemStages: {
            where: { scheduleId },
            select: { order: true },
          },
        },
      });
      for (const [index, stage] of delivery.entries()) {
        await tx.productionStage.update({
          where: { id: stage.id },
          data: { order: order + 1 + index },
        });
      }
      await tx.productionStage.create({
        data: { scheduleId, stageId, order, prevStatus: null },
      });
      if (items.length) {
        await tx.productionItemStage.createMany({
          data: items.map((item) => ({
            scheduleId,
            quotationProductId: item.id,
            stageId,
            order:
              Math.max(0, ...item.productionItemStages.map((s) => s.order)) + 1,
          })),
        });
      }
    });
    // O pedido que estava pronto volta a ter o que fazer
    await this.updateStatusIfAllStagesAreDone(scheduleId);
    return { ok: true };
  }

  /**
   * Tira o ícone do pedido. O fixo, que veio de uma etapa de cobrança do
   * produto (§4.16), não sai; o livre sai do pedido e dos itens.
   */
  async remove(id: string, companyId: string) {
    const stage = await this.findOne(id, companyId);
    await this.assertNotManaged(stage.scheduleId);
    // A agenda cancelada ou entregue fica como foi: tirar uma etapa dela
    // apagaria o registro do que se fez (e de quem concluiu)
    await this.assertScheduleOpen(stage.scheduleId);
    if (stage.stageId) {
      const fixed = await this.prisma.productionItemStage.count({
        where: {
          scheduleId: stage.scheduleId,
          stageId: stage.stageId,
          fixed: true,
        },
      });
      if (fixed > 0) throw new BadRequestException(FIXED_STAGE);
    }
    const removed = await this.prisma.$transaction(async (tx) => {
      if (stage.stageId) {
        await tx.productionItemStage.deleteMany({
          where: { scheduleId: stage.scheduleId, stageId: stage.stageId },
        });
      }
      return tx.productionStage.delete({ where: { id } });
    });
    await this.updateStatusIfAllStagesAreDone(stage.scheduleId);
    return removed;
  }
}
