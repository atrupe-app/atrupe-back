import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma, ProductionAttachmentKind } from '@prisma/client';
import * as path from 'path';
import { PrismaService } from 'src/config/prisma/prisma.service';
import { toProjectDateKey } from '../fiscal/utils/project-date.util';
import { isOpen } from './engine/production-chain';
import { planAction } from './engine/task-machine';
import {
  AttachmentDto,
  DirectAttachmentDto,
  DirectFileDto,
  ReleaseNextDto,
  TaskActionDto,
  TaskScheduleDto,
  TimeEntryDto,
  TaskSlotDto,
  SplitTaskDto,
  UpdateTaskDto,
  UploadLinkDto,
  WorkStartDto,
} from './dto/production-task.dto';
import {
  ProductionAccessService,
  ProductionViewer,
} from './production-access.service';
import { VEHICLE_NOT_FOUND } from './production-config.service';
import { ProductionLiveService } from './production-live.service';
import { ProductionMirrorService } from './production-mirror.service';
import { dateColumn } from './production-project.service';
import {
  ChainRow,
  ProductionContext,
  ProductionViewService,
  TASK_NOT_FOUND,
} from './production-view.service';
import {
  ProductionFilesService,
  refusalOf,
} from './storage/production-files.service';
import { ProductionStorageService } from './storage/production-storage.service';
import {
  claimStorageKey,
  discardUnregistered,
  isStorageKeyOf,
  KEY_ALREADY_SAVED,
  newStorageKey,
  storageKeyRegistered,
} from './storage/storage-key';

/** Tamanho máximo do arquivo do anexo (D32, PO 13/10/2026). */
export const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;

/** Imagem, PDF, AI, CDR, TIFF, DXF e ZIP (contrato). SVG fica de fora. */
export const ATTACHMENT_EXTENSIONS: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.heic': 'image/heic',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.pdf': 'application/pdf',
  '.ai': 'application/postscript',
  '.eps': 'application/postscript',
  '.cdr': 'application/vnd.corel-draw',
  '.dxf': 'image/vnd.dxf',
  '.zip': 'application/zip',
};

const ATTACHMENT_NOT_FOUND = 'Anexo não encontrado';

/** O nome do arquivo: o tipo aceito e o nome seguro para a chave. */
export function nameOf(originalName: string) {
  const extension = path.extname(originalName).toLowerCase();
  const mime = ATTACHMENT_EXTENSIONS[extension];
  if (!mime) {
    bad('Tipo de arquivo não aceito: imagem, PDF, AI, CDR, TIFF, DXF ou ZIP');
  }
  const safeName =
    path
      .basename(originalName)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\w.-]+/g, '-')
      .slice(-120) || `arquivo${extension}`;
  return {
    fileName: path.basename(originalName).slice(-200),
    mime: mime!,
    safeName,
  };
}
const TASK_CLOSED = 'A tarefa já foi encerrada';

const bad = (message: string): never => {
  throw new BadRequestException(message);
};

const round1 = (value: number) => Math.round(value * 10) / 10;
const secondsBetween = (start: Date, end: Date) =>
  Math.max(0, Math.round((end.getTime() - start.getTime()) / 1000));
const brDate = (day: string) => day.split('-').reverse().join('/');
/** "1h30" (GP-52) */
const hmText = (minutes: number) => {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? (m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`) : `${m} min`;
};
/**
 * O dia (YYYY-MM-DD) como coluna date, recusado com 400 quando não existe
 * (13/45, 30/02): a data inválida não chega ao banco como erro 500.
 */
const dayColumn = (day: string) => {
  const date = dateColumn(day);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day) {
    bad('Data inválida');
  }
  return date;
};
const HOUR = /^([01]\d|2[0-3]):[0-5]\d$/;
const NOT_SCHEDULED = 'Agende a tarefa antes de acrescentar tempo';

type UploadedFile = {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
};

type Tx = Prisma.TransactionClient;

/**
 * O que se faz na tarefa (GP-28, GP-43, GP-44, GP-25): estado, pendência,
 * liberar a próxima etapa, agenda, quem faz, veículo, relógio, correção de
 * tempo e anexos. Quem age é sempre o usuário da sessão; a tarefa precisa
 * estar visível a ele (GP-11). Cada mudança devolve a TaskView atualizada.
 */
@Injectable()
export class ProductionTaskService {
  private readonly logger = new Logger(ProductionTaskService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProductionAccessService,
    private readonly view: ProductionViewService,
    private readonly mirror: ProductionMirrorService,
    private readonly storage: ProductionStorageService,
    private readonly files: ProductionFilesService,
    private readonly live: ProductionLiveService,
  ) {}

  /* ------------------------------------------------------------ apoio */

  private async load(viewer: ProductionViewer, id: string) {
    const task = await this.prisma.productionTask.findFirst({
      where: { id, companyId: viewer.companyId },
      select: { projectId: true },
    });
    if (!task) throw new NotFoundException(TASK_NOT_FOUND);
    const ctx = await this.view.context(viewer, { id: task.projectId });
    const row = ctx.rowsById.get(id);
    // A tarefa que o operador não vê é, para ele, inexistente
    if (!row || !this.view.visible(ctx, row)) {
      throw new NotFoundException(TASK_NOT_FOUND);
    }
    const project = ctx.projects.get(row.projectId)!;
    return { ctx, row, project };
  }

  /**
   * A tarefa para a baixa no lote (ES-16): o setor, a venda e o consumo,
   * depois de conferir que quem pede vê a tarefa.
   */
  async lotTask(viewer: ProductionViewer, id: string) {
    const { row, project } = await this.load(viewer, id);
    const task = await this.prisma.productionTask.findUnique({
      where: { id: row.id },
      select: { code: true, consumption: true },
    });
    return {
      id: row.id,
      code: task!.code,
      sectorId: row.sectorId ?? null,
      stageName: row.stageName,
      quotationId: project.quotationId,
      number: project.number,
      consumption: task!.consumption,
      // A baixa conjunta recusa a tarefa cancelada
      status: row.status as string,
    };
  }

  /**
   * As configurações produtivas da máquina da tarefa (para o apontamento):
   * a do bem da configuração vendida, ou o bem com o nome da máquina.
   */
  async setupsFor(viewer: ProductionViewer, id: string) {
    await this.load(viewer, id);
    return this.machineSetups(viewer.companyId, id);
  }

  /** As configurações da máquina da tarefa, sem conferir quem pede. */
  private async machineSetups(companyId: string, id: string) {
    const task = await this.prisma.productionTask.findFirst({
      where: { id, companyId },
      select: { machine: true, machineSetupId: true },
    });
    const sold = task?.machineSetupId
      ? await this.prisma.assetSetup.findFirst({
          where: {
            id: task.machineSetupId,
            asset: { companyId },
          },
          select: { assetId: true },
        })
      : null;
    const asset = sold
      ? { id: sold.assetId }
      : task?.machine
        ? await this.prisma.asset.findFirst({
            where: {
              companyId,
              name: { equals: task.machine, mode: 'insensitive' },
            },
            select: { id: true },
          })
        : null;
    if (!asset) return { current: task?.machineSetupId ?? null, setups: [] };
    const setups = await this.prisma.assetSetup.findMany({
      where: { assetId: asset.id },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    return { current: task?.machineSetupId ?? null, setups };
  }

  /**
   * A configuração produtiva usada na impressão (item 10 do GP-48): o
   * impressor pode trocar no apontamento; o tempo estimado não muda (vem da
   * venda). Usa as configurações do patrimônio (AssetSetup).
   *
   * Confere agora, antes de qualquer escrita: a configuração precisa estar
   * entre as da máquina de cada tarefa (as de `setupsFor`), e não só ser da
   * empresa. Devolve a gravação, para rodar na transação de quem chama (a
   * baixa conjunta grava tudo ou nada).
   */
  async useSetup(viewer: ProductionViewer, ids: string[], setupId: string) {
    let setup: { id: string; name: string } | undefined;
    for (const id of ids) {
      const { setups } = await this.machineSetups(viewer.companyId, id);
      setup = setups.find((item) => item.id === setupId);
      if (!setup) {
        const task = await this.prisma.productionTask.findFirst({
          where: { id, companyId: viewer.companyId },
          select: { code: true },
        });
        bad(
          `A configuração escolhida não é da máquina da tarefa${task ? ` ${task.code}` : ''}`,
        );
      }
    }
    if (!setup) throw new NotFoundException('Configuração não encontrada');
    const chosen = setup;
    return async (tx: Tx) => {
      for (const id of ids) {
        const task = await tx.productionTask.findUnique({
          where: { id },
          select: { machineSetupId: true, machineQuality: true },
        });
        if (!task || task.machineSetupId === chosen.id) continue;
        await tx.productionTask.update({
          where: { id },
          data: { machineSetupId: chosen.id, machineQuality: chosen.name },
        });
        await this.log(
          tx,
          viewer,
          id,
          `Imprimiu em ${chosen.name}${task.machineQuality ? ` (vendido em ${task.machineQuality})` : ''}`,
        );
      }
    };
  }

  async lotUsed(viewer: ProductionViewer, id: string, text: string) {
    await this.prisma.$transaction((tx) => this.log(tx, viewer, id, text));
    return this.respond(viewer, id, text);
  }

  /** A baixa no histórico da tarefa, na transação da baixa conjunta. */
  lotUsedIn(tx: Tx, viewer: ProductionViewer, id: string, text: string) {
    return this.log(tx, viewer, id, text);
  }

  private async respond(viewer: ProductionViewer, id: string, message: string) {
    const task = await this.prisma.productionTask.findUnique({
      where: { id },
      select: { projectId: true },
    });
    const ctx = await this.view.context(viewer, { id: task!.projectId });
    const [view] = await this.view.views(ctx, [id]);
    return { message, task: view };
  }

  private log(
    tx: Tx,
    viewer: ProductionViewer,
    taskId: string,
    text: string,
    affects: string[] = [],
    kind: 'EVENT' | 'COMMENT' = 'EVENT',
  ) {
    return tx.productionTaskHistory.create({
      data: {
        taskId,
        byUserId: viewer.userId,
        byName: viewer.name,
        text,
        affects,
        kind,
      },
    });
  }

  /**
   * O comentário da equipe (VS-5; GP-47, item 3): texto livre de quem tem
   * acesso ao gerenciador, no histórico da tarefa, sem notificação. Vale
   * também na tarefa fechada: a conversa sobre o trabalho continua.
   */
  async comment(viewer: ProductionViewer, id: string, text?: string) {
    await this.load(viewer, id);
    const content = text?.trim() || bad('Escreva o comentário');
    await this.prisma.$transaction((tx) =>
      this.log(tx, viewer, id, content, [], 'COMMENT'),
    );
    return this.respond(viewer, id, 'Comentário registrado');
  }

  /** Fecha os trechos abertos da tarefa (de todos que estão nela). */
  private async closeEntries(tx: Tx, taskId: string, now: Date) {
    const open = await tx.productionTimeEntry.findMany({
      where: { taskId, end: null },
      select: { id: true, start: true },
    });
    for (const entry of open) {
      await tx.productionTimeEntry.update({
        where: { id: entry.id },
        data: { end: now, seconds: secondsBetween(entry.start, now) },
      });
    }
  }

  private assertOpenProject(status: string) {
    if (status === 'DONE' || status === 'CANCELED') {
      bad('O projeto já foi encerrado');
    }
  }

  /* ----------------------------------------------------------- estado */

  async action(
    viewer: ProductionViewer,
    id: string,
    dto: TaskActionDto,
    /** Roda antes de a tarefa ser concluída; recusando, nada é gravado */
    beforeComplete?: () => Promise<void>,
  ) {
    const { ctx, row, project } = await this.load(viewer, id);
    this.assertOpenProject(project.status);
    const { step, nextStep } = this.view.stepOf(ctx, row);
    const chainTask = ctx.chain.task(id)!;
    const { blocked, blockedBy } = ctx.chain.blocking(chainTask);
    const detail = await this.prisma.productionTask.findUnique({
      where: { id },
      select: { pendencyText: true, stageName: true },
    });
    const plan = planAction(dto.action, {
      status: row.status,
      blocked,
      blockedBy,
      stepName: step?.name ?? detail!.stageName,
      nextStepName: nextStep?.name ?? null,
      hasPendency: !!detail!.pendencyText,
    });
    if (!plan.ok) throw new BadRequestException(plan.message);
    if (plan.complete && beforeComplete) await beforeComplete();
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      if (plan.closeEntries) await this.closeEntries(tx, id, now);
      await tx.productionTask.update({
        where: { id },
        data: {
          status: plan.status,
          ...(plan.advanceStep && nextStep
            ? { currentStepId: nextStep.id }
            : {}),
          ...(plan.clearSchedule
            ? { scheduleDate: null, scheduleStart: null, scheduleMinutes: null }
            : {}),
          ...(plan.complete
            ? { completedBy: viewer.name, completedAt: now }
            : {}),
          ...(plan.clearCompletion
            ? { completedBy: null, completedAt: null }
            : {}),
          ...(plan.clearPendency
            ? { pendencyText: null, pendencyAt: null, pendencyBy: null }
            : {}),
        },
      });
      // Passou para a etapa seguinte sem agenda: os blocos da etapa que
      // terminou saem junto (GP-52), para não ocupar o gerenciador novo
      if (plan.clearSchedule) {
        await tx.productionTaskSlot.deleteMany({ where: { taskId: id } });
      }
      if (plan.clearPendency && dto.action === 'RESUME') {
        await this.log(
          tx,
          viewer,
          id,
          `Resolveu a pendência: ${detail!.pendencyText}`,
        );
      }
      for (const text of plan.history) await this.log(tx, viewer, id, text);
    });
    // Iniciar ou continuar com quem faz liga o relógio dele (GP-43)
    if (plan.mayOpenClock && dto.collaboratorId) {
      const type = ctx.types.get(row.taskTypeId);
      if (type?.timeControl) {
        await this.startClock(viewer, id, dto.collaboratorId, 'CLOCK');
      }
    }
    await this.mirror.sync(row.projectId);
    // A agenda viva da cadeia (24/11/2026): a ação muda a cadeia
    await this.live.after(viewer.companyId);
    return this.respond(viewer, id, plan.message);
  }

  /** O impedimento descrito: a tarefa fica pendente e os relógios param. */
  async pendency(viewer: ProductionViewer, id: string, text?: string) {
    const { row, project } = await this.load(viewer, id);
    this.assertOpenProject(project.status);
    const description = text?.trim() || bad('Descreva a pendência');
    if (!isOpen(row.status)) bad(TASK_CLOSED);
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await this.closeEntries(tx, id, now);
      await tx.productionTask.update({
        where: { id },
        data: {
          status: 'PENDING',
          pendencyText: description,
          pendencyAt: now,
          pendencyBy: viewer.name,
        },
      });
      await this.log(tx, viewer, id, `Adicionou pendência: ${description}`);
    });
    await this.mirror.sync(row.projectId);
    await this.live.after(viewer.companyId);
    return this.respond(viewer, id, 'Pendência registrada');
  }

  /** Libera as dependentes antes de concluir (FL-13, GP-37). */
  async releaseNext(viewer: ProductionViewer, id: string, dto: ReleaseNextDto) {
    const { ctx, row, project } = await this.load(viewer, id);
    this.assertOpenProject(project.status);
    if (!isOpen(row.status)) bad(TASK_CLOSED);
    const dependents = ctx.rows.filter((item) => item.dependsOn.includes(id));
    if (!dependents.length) bad('Nenhuma etapa espera por esta');
    if (row.releasedNext) bad('A próxima etapa já foi liberada');
    const task = await this.prisma.productionTask.findUnique({
      where: { id },
      select: { quantity: true },
    });
    const quantity = dto.quantity ?? null;
    if (quantity !== null && (quantity < 1 || quantity > task!.quantity)) {
      bad(`A quantidade vai de 1 a ${task!.quantity}`);
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.productionTask.update({
        where: { id },
        data: {
          releasedNext: {
            at: now.toISOString(),
            by: viewer.name,
            quantity,
            of: quantity !== null ? task!.quantity : null,
          },
        },
      });
      await this.log(
        tx,
        viewer,
        id,
        quantity !== null
          ? `Liberou a próxima etapa com ${quantity} de ${task!.quantity}`
          : 'Liberou a próxima etapa antes de concluir',
      );
    });
    await this.live.after(viewer.companyId);
    return this.respond(
      viewer,
      id,
      `${dependents.map((item) => item.stageName).join(', ')} liberada(s)`,
    );
  }

  /**
   * Agenda ou tira da agenda (GP-35); não recusa conflito. O agendamento é o
   * bloco 1 (GP-52): os outros blocos vêm no dia dele ou depois. Reagendar
   * para depois de algum deles é recusado com o dia do bloco, em vez de
   * apagar o resto do trabalho e o tempo lançado nele; tirar da agenda tira
   * os blocos junto.
   */
  async schedule(viewer: ProductionViewer, id: string, dto: TaskScheduleDto) {
    await this.load(viewer, id);
    if (dto.schedule === undefined) bad('Informe a agenda');
    const value = dto.schedule;
    if (value) {
      const start = value.start || null;
      // Só o dia (GP-49): a hora e os minutos ficam para depois
      const minutes =
        value.minutes === null || value.minutes === undefined
          ? null
          : Math.round(value.minutes);
      if (start && !(minutes && minutes > 0)) bad('Informe os minutos');
      if (minutes !== null && !(minutes > 0)) bad('Informe os minutos');
      const date = dayColumn(value.date);
      const earlier = await this.prisma.productionTaskSlot.findMany({
        where: { taskId: id, date: { lt: date } },
        select: { date: true },
        orderBy: { date: 'asc' },
      });
      if (earlier.length) {
        const days = [
          ...new Set(
            earlier.map((slot) => brDate(slot.date.toISOString().slice(0, 10))),
          ),
        ];
        bad(
          earlier.length === 1
            ? `O bloco de ${days[0]} ficaria antes do primeiro dia. Agende até ${days[0]} ou tire esse bloco antes (o resto de um trabalho dividido volta ao primeiro dia).`
            : `Os blocos de ${days.join(', ')} ficariam antes do primeiro dia. Agende até ${days[0]} ou tire esses blocos antes (o resto de um trabalho dividido volta ao primeiro dia).`,
        );
      }
      const message = start
        ? `Agendou para ${brDate(value.date)} às ${start}`
        : `Agendou para ${brDate(value.date)}, sem horário`;
      await this.prisma.$transaction(async (tx) => {
        await tx.productionTask.update({
          where: { id },
          data: {
            scheduleDate: date,
            scheduleStart: start,
            scheduleMinutes: minutes,
          },
        });
        await this.log(tx, viewer, id, message);
      });
      await this.live.after(viewer.companyId);
      return this.respond(viewer, id, message);
    }
    let message = 'Tirou da agenda';
    await this.prisma.$transaction(async (tx) => {
      await tx.productionTask.update({
        where: { id },
        data: {
          scheduleDate: null,
          scheduleStart: null,
          scheduleMinutes: null,
          scheduleLocked: false,
        },
      });
      // Sem o bloco 1, os outros blocos não têm de quem ser o resto: saem
      // junto, e o tempo lançado neles fica na tarefa (GP-52)
      const { count } = await tx.productionTaskSlot.deleteMany({
        where: { taskId: id },
      });
      if (count) {
        message =
          count === 1
            ? 'Tirou da agenda, com o outro bloco'
            : `Tirou da agenda, com os outros ${count} blocos`;
      }
      await this.log(tx, viewer, id, message);
    });
    return this.respond(viewer, id, message);
  }

  /** O dia do bloco 1 (YYYY-MM-DD); sem ele, a tarefa está fora da agenda. */
  private async firstBlockDay(id: string) {
    const task = await this.prisma.productionTask.findUnique({
      where: { id },
      select: { scheduleDate: true },
    });
    return task?.scheduleDate?.toISOString().slice(0, 10) ?? null;
  }

  /**
   * O cadeado (Maicol, 24/11/2026): "um simples cadeado que não deixa
   * atrasar nem adiantar". Travada, fica no horário; se a cadeia atrasar,
   * acende o alerta. Destravada, a agenda viva volta a mexer nela.
   */
  async lock(viewer: ProductionViewer, id: string, locked: boolean) {
    const { row } = await this.load(viewer, id);
    if (locked && !row.scheduleDate) bad('Agende a tarefa antes de travar');
    const message = locked
      ? 'Travou na agenda: a agenda viva não adianta nem atrasa'
      : 'Destravou na agenda: a agenda viva volta a reagendar';
    await this.prisma.$transaction(async (tx) => {
      await tx.productionTask.update({
        where: { id },
        data: { scheduleLocked: locked },
      });
      await this.log(tx, viewer, id, message);
    });
    await this.live.after(viewer.companyId);
    return this.respond(viewer, id, message);
  }

  /**
   * Acrescentar um bloco de agenda (GP-52; Maicol, 23/11/2026, ELITE): o
   * tempo extra, com motivo (ajuste, retrabalho, falta de material), ou mais
   * um bloco do trabalho. O tempo extra fica fora do vendido.
   */
  async addSlot(viewer: ProductionViewer, id: string, dto: TaskSlotDto) {
    await this.load(viewer, id);
    const date = dayColumn(dto.date);
    if (dto.start && !HOUR.test(dto.start)) bad('Hora inválida');
    const reason = dto.reason?.trim() || null;
    if (dto.kind === 'EXTRA' && !reason) bad('Diga o motivo do tempo extra');
    const first = await this.firstBlockDay(id);
    if (!first) bad(NOT_SCHEDULED);
    if (dto.date < first!) {
      bad(`O bloco vai no dia do primeiro (${brDate(first!)}) ou depois dele`);
    }
    const message =
      dto.kind === 'EXTRA'
        ? `Acrescentou ${hmText(dto.minutes)} em ${brDate(dto.date)} (${reason})`
        : `Agendou mais ${hmText(dto.minutes)} em ${brDate(dto.date)}`;
    await this.prisma.$transaction(async (tx) => {
      await tx.productionTaskSlot.create({
        data: {
          companyId: viewer.companyId,
          taskId: id,
          date,
          start: dto.start || null,
          minutes: dto.minutes,
          kind: dto.kind,
          reason,
          byName: viewer.name,
        },
      });
      await this.log(tx, viewer, id, message);
    });
    return this.respond(viewer, id, message);
  }

  /**
   * Dividir em dois dias (GP-52): o bloco 1 fica com os minutos escolhidos e
   * o resto do agendado vai para outro dia, num bloco novo.
   */
  async split(viewer: ProductionViewer, id: string, dto: SplitTaskDto) {
    await this.load(viewer, id);
    const date = dayColumn(dto.date);
    if (dto.start && !HOUR.test(dto.start)) bad('Hora inválida');
    const task = await this.prisma.productionTask.findUnique({
      where: { id },
      select: {
        scheduleDate: true,
        scheduleMinutes: true,
        estimatedMinutes: true,
      },
    });
    if (!task?.scheduleDate) bad('Agende a tarefa antes de dividir');
    const first = task!.scheduleDate!.toISOString().slice(0, 10);
    if (!(dto.date > first)) {
      bad(`O resto vai para um dia depois do primeiro (${brDate(first)})`);
    }
    const total = task!.scheduleMinutes || task!.estimatedMinutes;
    if (!(total > 1)) bad('Informe a duração da tarefa antes de dividir');
    if (!(dto.keepMinutes < total)) {
      bad('O que fica no primeiro dia precisa ser menor que o total');
    }
    const rest = total - dto.keepMinutes;
    const message = `Dividiu em dois dias: ${hmText(dto.keepMinutes)} no primeiro e ${hmText(rest)} em ${brDate(dto.date)}`;
    await this.prisma.$transaction(async (tx) => {
      await tx.productionTask.update({
        where: { id },
        data: { scheduleMinutes: dto.keepMinutes },
      });
      await tx.productionTaskSlot.create({
        data: {
          companyId: viewer.companyId,
          taskId: id,
          date,
          start: dto.start || null,
          minutes: rest,
          kind: 'NORMAL',
          byName: viewer.name,
        },
      });
      await this.log(tx, viewer, id, message);
    });
    return this.respond(viewer, id, message);
  }

  /**
   * Tirar um bloco (GP-52). O bloco do resto de um trabalho dividido devolve
   * os minutos ao bloco 1; o tempo já lançado nele volta para o bloco 1.
   */
  async removeSlot(viewer: ProductionViewer, id: string, slotId: string) {
    await this.load(viewer, id);
    const slot = await this.prisma.productionTaskSlot.findFirst({
      where: { id: slotId, taskId: id },
    });
    if (!slot) throw new NotFoundException('Bloco não encontrado');
    // Juntar os blocos de volta só antes de começar (24/11/2026)
    if (slot.kind === 'NORMAL') {
      const task = await this.prisma.productionTask.findUnique({
        where: { id },
        select: { status: true },
      });
      if (task?.status !== 'NOT_STARTED') {
        bad('A tarefa já começou: os blocos não se juntam mais');
      }
    }
    const message =
      slot.kind === 'EXTRA'
        ? `Tirou o tempo extra de ${hmText(slot.minutes)}`
        : `Juntou de volta ${hmText(slot.minutes)} ao primeiro dia`;
    await this.prisma.$transaction(async (tx) => {
      if (slot.kind === 'NORMAL') {
        const task = await tx.productionTask.findUnique({
          where: { id },
          select: { scheduleMinutes: true },
        });
        if (task?.scheduleMinutes) {
          await tx.productionTask.update({
            where: { id },
            data: { scheduleMinutes: task.scheduleMinutes + slot.minutes },
          });
        }
      }
      await tx.productionTaskSlot.delete({ where: { id: slotId } });
      await this.log(tx, viewer, id, message);
    });
    return this.respond(viewer, id, message);
  }

  /** Quem faz, e o veículo com os km (VS-7). */
  async update(viewer: ProductionViewer, id: string, dto: UpdateTaskDto) {
    await this.load(viewer, id);
    const messages: string[] = [];
    const data: Prisma.ProductionTaskUncheckedUpdateInput = {};
    if (dto.assigneeId !== undefined) {
      if (dto.assigneeId === null) {
        data.assigneeId = null;
        messages.push('Tirou a atribuição');
      } else {
        const person = await this.access.collaborator(
          viewer.companyId,
          dto.assigneeId,
        );
        data.assigneeId = person.id;
        messages.push(`Atribuiu a ${person.name}`);
      }
    }
    if (dto.vehicleId !== undefined) {
      if (dto.vehicleId === null) {
        data.vehicleId = null;
        data.km = null;
        messages.push('Tirou o veículo');
      } else {
        const vehicle = await this.prisma.productionVehicle.findFirst({
          where: {
            id: dto.vehicleId,
            companyId: viewer.companyId,
            isActive: true,
          },
          select: { id: true, name: true },
        });
        if (!vehicle) throw new NotFoundException(VEHICLE_NOT_FOUND);
        const km = dto.km ?? null;
        data.vehicleId = vehicle.id;
        data.km = km;
        messages.push(`Reservou ${vehicle.name}${km ? ` · ${km} km` : ''}`);
      }
    } else if (dto.km !== undefined) {
      data.km = dto.km;
      messages.push(dto.km ? `Mudou os km para ${dto.km}` : 'Tirou os km');
    }
    if (dto.priority !== undefined) {
      data.priority = dto.priority;
      messages.push(
        dto.priority === 'URGENT' ? 'Marcou como urgente' : 'Tirou a urgência',
      );
    }
    if (!messages.length) bad('Nada para mudar');
    await this.prisma.$transaction(async (tx) => {
      await tx.productionTask.update({ where: { id }, data });
      for (const text of messages) await this.log(tx, viewer, id, text);
    });
    return this.respond(viewer, id, messages[messages.length - 1]);
  }

  /* ---------------------------------------------------------- relógio */

  /**
   * O operador liga e para o próprio relógio; o gerente, o de qualquer um
   * (no coletivo, quem arrasta é o líder). O colaborador precisa ter acesso
   * ao gerenciador da etapa.
   */
  private async workTarget(
    viewer: ProductionViewer,
    ctx: ProductionContext,
    row: ChainRow,
    collaboratorId: string,
  ) {
    if (!viewer.manager && collaboratorId !== viewer.employeeId) {
      throw new ForbiddenException('Você só liga e para o seu relógio');
    }
    const person = await this.prisma.employee.findFirst({
      where: {
        id: collaboratorId,
        ...this.access.collaboratorWhere(viewer.companyId),
      },
      select: {
        id: true,
        name: true,
        user: { select: { name: true } },
        productionProfile: { select: { role: true } },
      },
    });
    if (!person)
      throw new NotFoundException('Tarefa ou colaborador não encontrado');
    const managerId = this.view.stepOf(ctx, row).managerId;
    const manager = managerId ? ctx.managers.get(managerId) : null;
    const hasAccess =
      person.productionProfile?.role === 'MANAGER' ||
      (person.id === viewer.employeeId && viewer.manager) ||
      !!manager?.users.some((user) => user.employeeId === person.id);
    return {
      id: person.id,
      name: person.name || person.user?.name || '',
      hasAccess,
    };
  }

  async workStart(viewer: ProductionViewer, id: string, dto: WorkStartDto) {
    await this.startClock(
      viewer,
      id,
      dto.collaboratorId,
      dto.source ?? 'CLOCK',
    );
    await this.mirror.sync(
      (await this.prisma.productionTask.findUnique({
        where: { id },
        select: { projectId: true },
      }))!.projectId,
    );
    await this.live.after(viewer.companyId);
    return this.respond(viewer, id, 'Colaborador na tarefa: o relógio começou');
  }

  private async startClock(
    viewer: ProductionViewer,
    id: string,
    collaboratorId: string,
    source: 'CLOCK' | 'DRAG',
  ) {
    const { ctx, row, project } = await this.load(viewer, id);
    this.assertOpenProject(project.status);
    const target = await this.workTarget(viewer, ctx, row, collaboratorId);
    if (!target.hasAccess) {
      bad('O colaborador não tem acesso a este gerenciador');
    }
    if (!isOpen(row.status)) bad(TASK_CLOSED);
    const { blocked, blockedBy } = ctx.chain.blocking(ctx.chain.task(id)!);
    if (blocked) bad(`Esta etapa espera ${blockedBy}`);
    if (!ctx.types.get(row.taskTypeId)?.timeControl) {
      bad('Este tipo de tarefa não controla o tempo');
    }
    const now = new Date();
    const self = target.id === viewer.employeeId;
    try {
      await this.prisma.$transaction(async (tx) => {
        // Uma tarefa por pessoa: a que estava aberta fecha antes (GP-43)
        const open = await tx.productionTimeEntry.findFirst({
          where: { employeeId: target.id, end: null },
          select: { id: true, start: true, taskId: true },
        });
        if (open?.taskId === id) return;
        if (open) {
          await tx.productionTimeEntry.update({
            where: { id: open.id },
            data: { end: now, seconds: secondsBetween(open.start, now) },
          });
          await this.log(
            tx,
            viewer,
            open.taskId,
            self
              ? 'Saiu da tarefa (relógio parado)'
              : `${target.name} saiu da tarefa (relógio parado)`,
            [target.id],
          );
        }
        // O relógio do dia vai para o bloco agendado para hoje (GP-52);
        // sem bloco hoje, é o bloco 1. Hoje no fuso da empresa: às 22h de
        // Brasília ainda é hoje, embora em UTC já seja amanhã
        const todaySlot = await tx.productionTaskSlot.findFirst({
          where: {
            taskId: id,
            date: dateColumn(toProjectDateKey(now)),
          },
          select: { id: true },
          orderBy: { createdAt: 'asc' },
        });
        await tx.productionTimeEntry.create({
          data: {
            companyId: viewer.companyId,
            taskId: id,
            employeeId: target.id,
            start: now,
            source,
            slotId: todaySlot?.id ?? null,
          },
        });
        const task = await tx.productionTask.findUnique({
          where: { id },
          select: { assigneeId: true, status: true },
        });
        await tx.productionTask.update({
          where: { id },
          data: {
            assigneeId: task!.assigneeId ?? target.id,
            ...(task!.status === 'NOT_STARTED' || task!.status === 'PAUSED'
              ? { status: 'IN_PROGRESS' }
              : {}),
          },
        });
        await this.log(
          tx,
          viewer,
          id,
          self
            ? 'Entrou na tarefa (relógio ligado)'
            : `${target.name} entrou na tarefa (relógio ligado)`,
          [target.id],
        );
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'O relógio dessa pessoa acabou de ser ligado',
        );
      }
      throw error;
    }
  }

  /** Para o relógio; não muda o estado da tarefa nem dá erro sem relógio. */
  async workStop(viewer: ProductionViewer, id: string, collaboratorId: string) {
    const { ctx, row } = await this.load(viewer, id);
    const target = await this.workTarget(viewer, ctx, row, collaboratorId);
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const open = await tx.productionTimeEntry.findFirst({
        where: { taskId: id, employeeId: target.id, end: null },
        select: { id: true, start: true },
      });
      if (!open) return;
      await tx.productionTimeEntry.update({
        where: { id: open.id },
        data: { end: now, seconds: secondsBetween(open.start, now) },
      });
      await this.log(
        tx,
        viewer,
        id,
        target.id === viewer.employeeId
          ? 'Saiu da tarefa (relógio parado)'
          : `${target.name} saiu da tarefa (relógio parado)`,
        [target.id],
      );
    });
    await this.live.after(viewer.companyId);
    return this.respond(viewer, id, 'Relógio parado');
  }

  /* ------------------------------------------------- correção de tempo */

  private assertTimeEditor(viewer: ProductionViewer) {
    if (!viewer.timeEditor) {
      throw new ForbiddenException('Só o gerente corrige e lança tempo');
    }
  }

  /**
   * O bloco de agenda do trecho (GP-52): o id de um bloco da tarefa, ou nulo
   * para o bloco 1. O bloco de outra tarefa é recusado.
   */
  private async slotOf(id: string, slotId: string | null | undefined) {
    if (!slotId) return null;
    const slot = await this.prisma.productionTaskSlot.findFirst({
      where: { id: slotId, taskId: id },
      select: { id: true },
    });
    return slot?.id ?? bad('Bloco não encontrado');
  }

  /**
   * Corrige os minutos e a pessoa de um trecho; o antes fica (GP-44). Com o
   * slotId (GP-52), o trecho passa para aquele bloco (nulo: o bloco 1); sem
   * ele, fica no bloco em que estava.
   */
  async correctEntry(
    viewer: ProductionViewer,
    id: string,
    entryId: string,
    dto: TimeEntryDto,
  ) {
    this.assertTimeEditor(viewer);
    await this.load(viewer, id);
    const entry = await this.prisma.productionTimeEntry.findFirst({
      where: { id: entryId, taskId: id },
      select: {
        id: true,
        employeeId: true,
        end: true,
        seconds: true,
        slotId: true,
      },
    });
    if (!entry) throw new NotFoundException('Apontamento não encontrado');
    if (!entry.end) bad('Pare o relógio antes de corrigir');
    const note = dto.note?.trim() || bad('Diga o motivo da correção');
    if (dto.minutes < 0) bad('O tempo não pode ser negativo');
    const person = await this.access.collaborator(
      viewer.companyId,
      dto.collaboratorId,
    );
    const slotId =
      dto.slotId === undefined
        ? entry.slotId
        : await this.slotOf(id, dto.slotId);
    const moved = slotId !== entry.slotId;
    const before = {
      collaboratorId: entry.employeeId,
      minutes: round1(entry.seconds / 60),
      ...(moved ? { slotId: entry.slotId } : {}),
    };
    const after = {
      collaboratorId: person.id,
      minutes: round1(dto.minutes),
      ...(moved ? { slotId } : {}),
    };
    await this.prisma.$transaction(async (tx) => {
      await tx.productionTimeEntry.update({
        where: { id: entryId },
        data: {
          seconds: Math.round(dto.minutes * 60),
          employeeId: person.id,
          source: 'CORRECTION',
          note,
          slotId,
        },
      });
      await tx.productionTimeCorrection.create({
        data: {
          taskId: id,
          entryId,
          byUserId: viewer.userId,
          byName: viewer.name,
          before,
          after,
          note,
        },
      });
      await this.log(
        tx,
        viewer,
        id,
        `Corrigiu o apontamento: ${before.minutes} min → ${after.minutes} min (${person.name})${moved ? (slotId ? ', passou para outro bloco' : ', passou para o bloco 1') : ''}. ${note}`,
        [...new Set([before.collaboratorId, after.collaboratorId])],
      );
    });
    return this.respond(viewer, id, 'Apontamento corrigido');
  }

  /** Lança tempo à mão: o trecho termina agora (GP-44). */
  async addEntry(viewer: ProductionViewer, id: string, dto: TimeEntryDto) {
    this.assertTimeEditor(viewer);
    await this.load(viewer, id);
    if (!(dto.minutes > 0)) bad('Informe o tempo');
    const note = dto.note?.trim() || bad('Diga o motivo do lançamento');
    const person = await this.access.collaborator(
      viewer.companyId,
      dto.collaboratorId,
    );
    const now = new Date();
    const seconds = Math.round(dto.minutes * 60);
    const minutes = round1(dto.minutes);
    // Quem e quanto em cada bloco (GP-52): o bloco precisa ser da tarefa
    const slotId = await this.slotOf(id, dto.slotId);
    await this.prisma.$transaction(async (tx) => {
      const entry = await tx.productionTimeEntry.create({
        data: {
          companyId: viewer.companyId,
          taskId: id,
          slotId,
          employeeId: person.id,
          start: new Date(now.getTime() - seconds * 1000),
          end: now,
          seconds,
          source: 'CORRECTION',
          note,
        },
      });
      await tx.productionTimeCorrection.create({
        data: {
          taskId: id,
          entryId: entry.id,
          byUserId: viewer.userId,
          byName: viewer.name,
          before: Prisma.DbNull,
          after: { collaboratorId: person.id, minutes },
          note,
        },
      });
      await this.log(
        tx,
        viewer,
        id,
        `Lançou ${minutes} min para ${person.name}. ${note}`,
        [person.id],
      );
    });
    return this.respond(viewer, id, 'Tempo lançado');
  }

  /* ----------------------------------------------------------- anexos */

  private fileOf(file?: UploadedFile) {
    if (!file?.originalname || !file.buffer?.length) bad('Escolha o arquivo');
    if (file!.size > ATTACHMENT_MAX_BYTES) bad('O arquivo passa de 20 MB');
    const name = nameOf(file!.originalname);
    return {
      fileName: name.fileName,
      mime:
        file!.mimetype && file!.mimetype !== 'application/octet-stream'
          ? file!.mimetype
          : name.mime,
      size: file!.size,
      buffer: file!.buffer,
      safeName: name.safeName,
    };
  }

  private async attachmentView(attachmentId: string) {
    const attachment = await this.prisma.productionAttachment.findUnique({
      where: { id: attachmentId },
      select: {
        id: true,
        name: true,
        kind: true,
        versions: {
          orderBy: { version: 'asc' },
          select: {
            version: true,
            fileName: true,
            size: true,
            mime: true,
            storageKey: true,
            uploadedBy: true,
            uploadedAt: true,
            current: true,
            removedAt: true,
          },
        },
      },
    });
    const now = new Date();
    return {
      id: attachment!.id,
      name: attachment!.name,
      kind: attachment!.kind,
      versions: attachment!.versions.map(({ storageKey, ...version }) => ({
        ...version,
        uploadedAt: version.uploadedAt.toISOString(),
        removedAt: version.removedAt?.toISOString() ?? null,
        url: version.removedAt ? null : this.storage.signedUrl(storageKey, now),
      })),
    };
  }

  private folderOf(viewer: ProductionViewer, taskId: string) {
    return `production/${viewer.companyId}/${taskId}`;
  }

  private keyOf(viewer: ProductionViewer, taskId: string, safeName: string) {
    return newStorageKey(this.folderOf(viewer, taskId), safeName);
  }

  private async upload(
    viewer: ProductionViewer,
    taskId: string,
    file: ReturnType<ProductionTaskService['fileOf']>,
  ) {
    const key = this.keyOf(viewer, taskId, file.safeName);
    await this.storage.put(key, file.buffer, file.mime);
    return key;
  }

  /** O espaço da empresa, com o teto do arquivo (GP-48 item 27). */
  storageSummary(viewer: ProductionViewer) {
    return this.files.summary(viewer.companyId, this.storage.configured());
  }

  /** O arquivo enviado pelo servidor (até 20 MB) também conta no espaço. */
  private async assertServerUploadFits(viewer: ProductionViewer, size: number) {
    this.files.assertFits(await this.storageSummary(viewer), size);
  }

  /**
   * O link para o navegador enviar o arquivo direto ao armazenamento: confere
   * o tipo, o teto do arquivo e o espaço antes de liberar.
   */
  async uploadLink(viewer: ProductionViewer, id: string, dto: UploadLinkDto) {
    await this.load(viewer, id);
    const name = nameOf(dto.fileName);
    this.files.assertFits(await this.storageSummary(viewer), dto.size);
    const key = this.keyOf(viewer, id, name.safeName);
    // O PUT precisa mandar este mime como Content-Type (vai na assinatura)
    return {
      key,
      url: this.storage.uploadUrl(key, dto.size, name.mime),
      mime: name.mime,
    };
  }

  /**
   * O arquivo que o navegador enviou: a chave precisa ter o formato que o
   * link gerou (desta tarefa e deste nome) e não estar registrada, e o
   * tamanho vale o do armazenamento, não o que a tela disse. O tipo é o do
   * link, que o armazenamento já exigiu no envio. Sem espaço, o arquivo é
   * apagado (só o de chave sem registro) e a entrada recusada.
   */
  private async receivedFile(
    viewer: ProductionViewer,
    id: string,
    dto: DirectFileDto,
  ) {
    const name = nameOf(dto.fileName);
    if (!isStorageKeyOf(dto.key, this.folderOf(viewer, id), name.safeName)) {
      bad('Arquivo inválido para esta tarefa. Envie de novo.');
    }
    if (await storageKeyRegistered(this.prisma, dto.key)) {
      throw new ConflictException(KEY_ALREADY_SAVED);
    }
    const size = await this.storage.sizeOf(dto.key);
    if (size === null)
      bad('O arquivo não chegou ao armazenamento. Envie de novo.');
    const summary = await this.storageSummary(viewer);
    const refusal = refusalOf(summary, size!);
    if (refusal) {
      await discardUnregistered(this.prisma, dto.key, (key) =>
        this.storage.remove(key),
      );
      throw new UnprocessableEntityException(refusal);
    }
    return {
      fileName: name.fileName,
      mime: name.mime,
      size: size!,
      storageKey: dto.key,
    };
  }

  private async createAttachment(
    viewer: ProductionViewer,
    id: string,
    dto: AttachmentDto,
    file: { fileName: string; mime: string; size: number; storageKey: string },
  ) {
    const name =
      dto.name?.trim() ||
      path.parse(file.fileName).name.trim() ||
      bad('Dê um nome ao anexo');
    const attachmentId = await this.prisma.$transaction(async (tx) => {
      // A chave travada: o envio repetido não cria duas linhas
      await claimStorageKey(tx, file.storageKey);
      const attachment = await tx.productionAttachment.create({
        data: {
          taskId: id,
          name,
          kind: (dto.kind ?? 'OTHER') as ProductionAttachmentKind,
          versions: {
            create: {
              version: 1,
              fileName: file.fileName,
              size: file.size,
              mime: file.mime,
              storageKey: file.storageKey,
              uploadedById: viewer.userId,
              uploadedBy: viewer.name,
              current: true,
            },
          },
        },
        select: { id: true },
      });
      await this.log(tx, viewer, id, `Anexou ${name} v1 (${file.fileName})`);
      return attachment.id;
    });
    return this.attachmentView(attachmentId);
  }

  async addAttachment(
    viewer: ProductionViewer,
    id: string,
    dto: AttachmentDto,
    upload?: UploadedFile,
  ) {
    await this.load(viewer, id);
    const file = this.fileOf(upload);
    if (!dto.name?.trim()) bad('Dê um nome ao anexo');
    await this.assertServerUploadFits(viewer, file.size);
    const storageKey = await this.upload(viewer, id, file);
    return this.createAttachment(viewer, id, dto, { ...file, storageKey });
  }

  /** O anexo novo com o arquivo que o navegador já enviou (vários de uma vez). */
  async addAttachmentDirect(
    viewer: ProductionViewer,
    id: string,
    dto: DirectAttachmentDto,
  ) {
    await this.load(viewer, id);
    const file = await this.receivedFile(viewer, id, dto);
    return this.createAttachment(viewer, id, dto, file);
  }

  private async attachmentOf(taskId: string, attachmentId: string) {
    const attachment = await this.prisma.productionAttachment.findFirst({
      where: { id: attachmentId, taskId },
      select: {
        id: true,
        name: true,
        versions: {
          select: {
            version: true,
            storageKey: true,
            current: true,
            uploadedById: true,
          },
        },
      },
    });
    if (!attachment) throw new NotFoundException(ATTACHMENT_NOT_FOUND);
    return attachment;
  }

  private async createVersion(
    viewer: ProductionViewer,
    id: string,
    attachment: Awaited<ReturnType<ProductionTaskService['attachmentOf']>>,
    file: { fileName: string; mime: string; size: number; storageKey: string },
  ) {
    const version =
      Math.max(0, ...attachment.versions.map((item) => item.version)) + 1;
    await this.prisma.$transaction(async (tx) => {
      // A chave travada: o envio repetido não cria duas linhas
      await claimStorageKey(tx, file.storageKey);
      await tx.productionAttachmentVersion.updateMany({
        where: { attachmentId: attachment.id },
        data: { current: false },
      });
      await tx.productionAttachmentVersion.create({
        data: {
          attachmentId: attachment.id,
          version,
          fileName: file.fileName,
          size: file.size,
          mime: file.mime,
          storageKey: file.storageKey,
          uploadedById: viewer.userId,
          uploadedBy: viewer.name,
          current: true,
        },
      });
      await this.log(
        tx,
        viewer,
        id,
        `Anexou ${attachment.name} v${version} (${file.fileName})`,
      );
    });
    return this.attachmentView(attachment.id);
  }

  /** A versão nova vira a válida; as anteriores ficam (GP-26). */
  async addVersion(
    viewer: ProductionViewer,
    id: string,
    attachmentId: string,
    upload?: UploadedFile,
  ) {
    await this.load(viewer, id);
    const attachment = await this.attachmentOf(id, attachmentId);
    const file = this.fileOf(upload);
    await this.assertServerUploadFits(viewer, file.size);
    const storageKey = await this.upload(viewer, id, file);
    return this.createVersion(viewer, id, attachment, { ...file, storageKey });
  }

  async addVersionDirect(
    viewer: ProductionViewer,
    id: string,
    attachmentId: string,
    dto: DirectFileDto,
  ) {
    await this.load(viewer, id);
    const attachment = await this.attachmentOf(id, attachmentId);
    const file = await this.receivedFile(viewer, id, dto);
    return this.createVersion(viewer, id, attachment, file);
  }

  /**
   * Apagar libera o espaço: o gerente apaga qualquer arquivo; o operador, só
   * o que ele mesmo enviou.
   */
  private assertCanDelete(
    viewer: ProductionViewer,
    versions: { uploadedById: string | null }[],
  ) {
    if (
      !viewer.manager &&
      versions.some((item) => item.uploadedById !== viewer.userId)
    ) {
      throw new ForbiddenException(
        'Só o gerente apaga arquivos enviados por outra pessoa',
      );
    }
  }

  /** Apaga o anexo com todas as versões. */
  async deleteAttachment(
    viewer: ProductionViewer,
    id: string,
    attachmentId: string,
  ) {
    await this.load(viewer, id);
    const attachment = await this.attachmentOf(id, attachmentId);
    this.assertCanDelete(viewer, attachment.versions);
    await this.prisma.$transaction(async (tx) => {
      await tx.productionAttachment.delete({ where: { id: attachment.id } });
      await this.log(tx, viewer, id, `Apagou o anexo ${attachment.name}`);
    });
    await this.removeFiles(attachment.versions.map((item) => item.storageKey));
    return { deleted: true };
  }

  /**
   * Apaga uma versão. Apagar a válida passa a validade para a mais recente;
   * apagar a única apaga o anexo.
   */
  async deleteVersion(
    viewer: ProductionViewer,
    id: string,
    attachmentId: string,
    version: number,
  ) {
    await this.load(viewer, id);
    const attachment = await this.attachmentOf(id, attachmentId);
    const target = attachment.versions.find((item) => item.version === version);
    if (!target) throw new NotFoundException('Versão não encontrada');
    if (attachment.versions.length === 1) {
      return this.deleteAttachment(viewer, id, attachmentId);
    }
    this.assertCanDelete(viewer, [target]);
    const rest = attachment.versions.filter((item) => item.version !== version);
    const latest = Math.max(...rest.map((item) => item.version));
    await this.prisma.$transaction(async (tx) => {
      await tx.productionAttachmentVersion.deleteMany({
        where: { attachmentId, version },
      });
      if (target.current) {
        await tx.productionAttachmentVersion.updateMany({
          where: { attachmentId, version: latest },
          data: { current: true },
        });
      }
      await this.log(tx, viewer, id, `Apagou ${attachment.name} v${version}`);
    });
    await this.removeFiles([target.storageKey]);
    return this.attachmentView(attachmentId);
  }

  /**
   * O banco já soltou o arquivo: a falha no armazenamento só fica no log. A
   * chave que ainda está noutro registro (dado de antes da chave única) não
   * perde o arquivo.
   */
  private async removeFiles(keys: string[]) {
    for (const key of keys) {
      if (await storageKeyRegistered(this.prisma, key)) continue;
      await this.storage
        .remove(key)
        .catch((error) =>
          this.logger.warn(`Arquivo não apagado (${key}): ${error.message}`),
        );
    }
  }

  async setCurrentVersion(
    viewer: ProductionViewer,
    id: string,
    attachmentId: string,
    version: number,
  ) {
    await this.load(viewer, id);
    const attachment = await this.attachmentOf(id, attachmentId);
    if (!attachment.versions.some((item) => item.version === version)) {
      throw new NotFoundException('Versão não encontrada');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.productionAttachmentVersion.updateMany({
        where: { attachmentId },
        data: { current: false },
      });
      await tx.productionAttachmentVersion.updateMany({
        where: { attachmentId, version },
        data: { current: true },
      });
      await this.log(
        tx,
        viewer,
        id,
        `Marcou ${attachment.name} v${version} como a válida`,
      );
    });
    return this.attachmentView(attachmentId);
  }
}
