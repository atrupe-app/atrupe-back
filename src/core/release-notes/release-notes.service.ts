import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { PlanType, Prisma } from '@prisma/client';
import { PrismaService } from 'nestjs-prisma';
import { PlanControlService } from '../plan/plan-control.service';
import { BetaChannelService } from '../auth/beta-channel.service';
import {
  CreateReleaseNoteDto,
  PublishReleaseNoteDto,
  UpdateReleaseNoteDto,
} from './dto/release-note.dto';

/** Quem pede: o usuário da sessão. */
export type ReleaseReader = {
  userId: string;
  companyId?: string | null;
  isSystemAdmin?: boolean;
};

export const RELEASE_NOTE_NOT_FOUND = 'Novidade não encontrada';

/** A lista do sino e da página Novidades */
const LIST_LIMIT = 50;

const NOTE_SELECT = {
  id: true,
  title: true,
  summary: true,
  version: true,
  items: true,
  plans: true,
  highlight: true,
  publishedAt: true,
  requiresAcceptance: true,
  contractId: true,
  contractSummary: true,
  movesToNewVersion: true,
} satisfies Prisma.ReleaseNoteSelect;

/**
 * As novidades do sistema (19/11/2026). O Super Admin escreve e publica cada
 * atualização, para todos os planos ou só para alguns. O cliente vê:
 *
 * - o sino do topo, com as não vistas;
 * - o aviso "O que mudou" no painel, uma vez, na primeira abertura depois da
 *   atualização marcada como destaque;
 * - a página Novidades, com todas as publicadas para o plano dele.
 *
 * Só conta como não vista a publicada depois que o usuário foi criado: quem
 * chega agora não recebe o aviso de uma atualização antiga.
 */
@Injectable()
export class ReleaseNotesService {
  private readonly logger = new Logger(ReleaseNotesService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly planControl: PlanControlService,
    private readonly betaChannel?: BetaChannelService,
  ) {}

  /**
   * As publicadas que o leitor vê: as de todos os planos e as do plano da
   * empresa. O Super Admin vê todas. A conta em teste (TRIAL) vê as do Start,
   * o plano que ela testa.
   */
  private async visibleWhere(
    reader: ReleaseReader,
  ): Promise<Prisma.ReleaseNoteWhereInput> {
    const published = { publishedAt: { not: null, lte: new Date() } };
    if (reader.isSystemAdmin) return published;
    const info = reader.companyId
      ? await this.planControl.getCompanyPlanInfo(reader.companyId)
      : null;
    const planType = info?.planType as PlanType | undefined;
    const plans: PlanType[] = !planType
      ? []
      : planType === 'TRIAL'
        ? ['TRIAL', 'START']
        : [planType];
    return {
      ...published,
      OR: [
        { plans: { isEmpty: true } },
        ...(plans.length ? [{ plans: { hasSome: plans } }] : []),
      ],
    };
  }

  /** Desde quando as novidades contam como não vistas para o usuário. */
  private async readerSince(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { createdAt: true },
    });
    return user?.createdAt ?? new Date(0);
  }

  /** A página Novidades e a lista do sino: as mais novas primeiro. */
  async list(reader: ReleaseReader) {
    const [where, since] = await Promise.all([
      this.visibleWhere(reader),
      this.readerSince(reader.userId),
    ]);
    const notes = await this.prisma.releaseNote.findMany({
      where,
      orderBy: { publishedAt: 'desc' },
      take: LIST_LIMIT,
      select: {
        ...NOTE_SELECT,
        reads: {
          where: { userId: reader.userId },
          select: { seenAt: true },
        },
      },
    });
    return notes.map(({ reads, ...note }) => ({
      ...note,
      // A anterior ao usuário nasce vista: não acende o sino
      seen: !!reads[0]?.seenAt || note.publishedAt! < since,
    }));
  }

  /**
   * O sino e o painel: quantas não vistas, e a atualização que o painel
   * anuncia (a mais nova em destaque que o usuário ainda não viu no aviso).
   */
  async summary(reader: ReleaseReader) {
    const [where, since] = await Promise.all([
      this.visibleWhere(reader),
      this.readerSince(reader.userId),
    ]);
    const fresh: Prisma.ReleaseNoteWhereInput = {
      AND: [where, { publishedAt: { gte: since } }],
    };
    const [unread, announce] = await Promise.all([
      this.prisma.releaseNote.count({
        where: {
          AND: [
            fresh,
            {
              reads: {
                none: { userId: reader.userId, seenAt: { not: null } },
              },
            },
          ],
        },
      }),
      this.prisma.releaseNote.findFirst({
        where: {
          AND: [
            fresh,
            { highlight: true },
            {
              reads: {
                none: { userId: reader.userId, announcedAt: { not: null } },
              },
            },
          ],
        },
        orderBy: { publishedAt: 'desc' },
        select: NOTE_SELECT,
      }),
    ]);
    return { unread, announce };
  }

  /** O sino aberto: marca como vistas as indicadas, ou todas as visíveis. */
  async markSeen(reader: ReleaseReader, ids?: string[]) {
    const where = await this.visibleWhere(reader);
    const notes = await this.prisma.releaseNote.findMany({
      where: ids?.length ? { AND: [where, { id: { in: ids } }] } : where,
      select: { id: true },
    });
    const now = new Date();
    await this.prisma.$transaction(
      notes.map((note) =>
        this.prisma.releaseNoteRead.upsert({
          where: {
            releaseNoteId_userId: {
              releaseNoteId: note.id,
              userId: reader.userId,
            },
          },
          create: {
            releaseNoteId: note.id,
            userId: reader.userId,
            seenAt: now,
          },
          update: { seenAt: now },
        }),
      ),
    );
    return { seen: notes.length };
  }

  /** O aviso do painel fechado: não abre de novo, e a novidade fica vista. */
  async markAnnounced(reader: ReleaseReader, id: string) {
    const where = await this.visibleWhere(reader);
    const note = await this.prisma.releaseNote.findFirst({
      where: { AND: [where, { id }] },
      select: { id: true },
    });
    if (!note) throw new NotFoundException(RELEASE_NOTE_NOT_FOUND);
    const now = new Date();
    await this.prisma.releaseNoteRead.upsert({
      where: {
        releaseNoteId_userId: { releaseNoteId: id, userId: reader.userId },
      },
      create: {
        releaseNoteId: id,
        userId: reader.userId,
        seenAt: now,
        announcedAt: now,
      },
      update: { seenAt: now, announcedAt: now },
    });
    return { id };
  }

  // ---------------------------------------------------------------------
  // Aceite do administrador (04/12/2026)
  // ---------------------------------------------------------------------

  /**
   * A novidade com aceite que a empresa ainda não aceitou: a mais nova
   * publicada, visível pelo plano, com o contrato anexado (texto inteiro)
   * quando houver. Só o administrador recebe; os demais usuários seguem
   * usando. Não há o corte pela criação do usuário: o aceite é da empresa.
   * Há o da criação da empresa (appliesSince).
   */
  async pending(reader: ReleaseReader, isAdmin: boolean) {
    if (!isAdmin || !reader.companyId || reader.isSystemAdmin) return null;
    const [where, since] = await Promise.all([
      this.visibleWhere(reader),
      this.appliesSince(reader.companyId),
    ]);
    const note = await this.prisma.releaseNote.findFirst({
      where: {
        AND: [
          where,
          { requiresAcceptance: true },
          { acceptances: { none: { companyId: reader.companyId } } },
          ...(since ? [{ publishedAt: { gte: since } }] : []),
        ],
      },
      orderBy: { publishedAt: 'desc' },
      select: {
        ...NOTE_SELECT,
        contract: {
          select: { id: true, name: true, version: true, contentUrl: true },
        },
      },
    });
    if (!note) return null;
    const { contract, ...rest } = note;
    return {
      ...rest,
      contract: contract
        ? {
            id: contract.id,
            name: contract.name,
            version: contract.version,
            html: contract.contentUrl ?? '',
          }
        : null,
    };
  }

  /**
   * Desde quando as novidades com aceite valem para a empresa: desde a
   * criação dela, no beta ou fora dele. A novidade anterior fala do que mudou
   * para quem já usava o sistema. A conta nova já nasce atualizada: ela aceita
   * os Termos do teste no cadastro e, ao contratar, a versão do contrato em
   * vigor. Por isso não recebe a caixa da atualização nem nenhum contrato para
   * assinar (12/12/2026; a caixa do contrato inteiro de 11/12 saiu).
   *
   * Fica fora do corte a empresa trazida do sistema anterior (migração
   * concluída). Ela é cliente antiga mesmo quando foi criada agora, e por
   * isso recebe a caixa e aceita a atualização.
   */
  private async appliesSince(companyId: string): Promise<Date | null> {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: {
        createdAt: true,
        migrationRuns: {
          where: { dryRun: false, status: 'COMPLETED' },
          select: { id: true },
          take: 1,
        },
      },
    });
    if (!company?.createdAt) return null;
    if (company.migrationRuns?.length) return null;
    return company.createdAt;
  }

  /**
   * O administrador aceita, em nome da empresa, a atualização e o contrato
   * anexado. O aceite da novidade fica por empresa; o do contrato vai para
   * ContractAcceptance (o registro jurídico, como na contratação), com o
   * contexto VERSION_UPDATE, e para UserContract, que o modal "Contrato de
   * Assinatura" lê. A novidade fica vista e anunciada para quem aceitou.
   * Com "passa para a versão nova", a empresa entra na lista do canal novo
   * na hora (Maicol, 04/12/2026): quem não aceita fica na versão atual.
   */
  async accept(
    reader: ReleaseReader,
    id: string,
    isAdmin: boolean,
    client: { ipAddress?: string | null; userAgent?: string | null },
  ) {
    if (!isAdmin || !reader.companyId) {
      throw new ForbiddenException(
        'Só o administrador da empresa aceita a atualização.',
      );
    }
    const pending = await this.pending(reader, true);
    if (!pending || pending.id !== id) {
      throw new NotFoundException(RELEASE_NOTE_NOT_FOUND);
    }
    const company = await this.prisma.company.findUnique({
      where: { id: reader.companyId },
      select: {
        id: true,
        name: true,
        legalName: true,
        cnpj: true,
        email: true,
      },
    });
    if (!company) throw new NotFoundException('Empresa não encontrada');
    const user = await this.prisma.user.findUnique({
      where: { id: reader.userId },
      select: { name: true, email: true },
    });
    if (!user) throw new NotFoundException('Usuário não encontrado');
    const who = { name: user.name, email: user.email };
    if (pending.contract && !pending.contract.html) {
      throw new BadRequestException(
        'O contrato anexado está sem texto: não dá para registrar o aceite.',
      );
    }
    const now = new Date();
    const result = await this.recordAcceptance(
      id,
      pending,
      company,
      reader.userId,
      who,
      client,
      now,
    );
    if (!result) {
      // Outro administrador (ou um segundo clique) aceitou no mesmo instante:
      // o aceite da empresa já está gravado, e vale o que ele fez
      const status = this.betaChannel
        ? await this.betaChannel.status(company.id)
        : null;
      return {
        id,
        acceptedAt: now,
        contractAcceptanceId: null,
        moved: pending.movesToNewVersion && !!status?.enabled,
      };
    }
    // O aceite já está gravado; a passagem para o beta vem depois, e se
    // falhar (beta fechado) o aceite vale e o Super Admin liga o beta à mão
    let moved = false;
    if (pending.movesToNewVersion && this.betaChannel) {
      try {
        await this.betaChannel.setCompany(company.id, true, reader.userId);
        moved = true;
      } catch (error) {
        this.logger.warn(
          `Aceite gravado, mas a empresa ${company.id} não entrou no beta: ${(error as Error).message}`,
        );
      }
    }
    return { ...result, moved };
  }

  /**
   * Grava o aceite numa transação: o registro jurídico do contrato, o
   * UserContract, o aceite da novidade e a leitura. Devolve null quando a
   * empresa já tinha aceitado (a chave única de release_note_acceptances).
   */
  private async recordAcceptance(
    id: string,
    pending: NonNullable<Awaited<ReturnType<ReleaseNotesService['pending']>>>,
    company: {
      id: string;
      name: string;
      legalName: string | null;
      cnpj: string | null;
      email: string | null;
    },
    userId: string,
    who: { name: string; email: string },
    client: { ipAddress?: string | null; userAgent?: string | null },
    now: Date,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        let contractAcceptanceId: string | null = null;
        if (pending.contract) {
          const acceptance = await tx.contractAcceptance.create({
            data: {
              contractId: pending.contract.id,
              contractVersion: pending.contract.version,
              termsSha256: createHash('sha256')
                .update(pending.contract.html, 'utf8')
                .digest('hex'),
              companyId: company.id,
              subscriptionId: null,
              context: 'VERSION_UPDATE',
              acceptedByUserId: userId,
              acceptedByName: who.name,
              acceptedByEmail: who.email,
              contractorType: company.cnpj ? 'PJ' : 'PF',
              contractorDocument: company.cnpj ?? '',
              contractorName: company.legalName || company.name,
              contractorTradeName: company.name,
              contractorEmail: company.email || who.email,
              representativeIsSessionUser: true,
              ipAddress: client.ipAddress ?? null,
              userAgent: client.userAgent ?? null,
            },
            select: { id: true },
          });
          contractAcceptanceId = acceptance.id;
          await tx.userContract.upsert({
            where: {
              userId_contractId: {
                userId: userId,
                contractId: pending.contract.id,
              },
            },
            create: {
              userId: userId,
              contractId: pending.contract.id,
              ipAddress: client.ipAddress ?? null,
              userAgent: client.userAgent ?? null,
            },
            update: {},
          });
        }
        await tx.releaseNoteAcceptance.create({
          data: {
            releaseNoteId: id,
            companyId: company.id,
            userId: userId,
            userName: who.name,
            userEmail: who.email,
            contractAcceptanceId,
            ipAddress: client.ipAddress ?? null,
            userAgent: client.userAgent ?? null,
            acceptedAt: now,
          },
        });
        await tx.releaseNoteRead.upsert({
          where: {
            releaseNoteId_userId: { releaseNoteId: id, userId: userId },
          },
          create: {
            releaseNoteId: id,
            userId: userId,
            seenAt: now,
            announcedAt: now,
          },
          update: { seenAt: now, announcedAt: now },
        });
        return { id, acceptedAt: now, contractAcceptanceId };
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return null;
      }
      throw error;
    }
  }

  /** As versões do contrato, para o Super Admin anexar à novidade. */
  async contracts() {
    return this.prisma.contract.findMany({
      orderBy: { version: 'desc' },
      select: { id: true, name: true, version: true, createdAt: true },
    });
  }

  // ---------------------------------------------------------------------
  // Super Admin
  // ---------------------------------------------------------------------

  /** Todas, rascunhos primeiro, com quantos usuários já viram. */
  async adminList() {
    const notes = await this.prisma.releaseNote.findMany({
      orderBy: [{ publishedAt: { sort: 'desc', nulls: 'first' } }],
      select: {
        ...NOTE_SELECT,
        createdByName: true,
        createdAt: true,
        updatedAt: true,
        _count: { select: { reads: { where: { seenAt: { not: null } } } } },
      },
    });
    return notes.map(({ _count, ...note }) => ({
      ...note,
      seenCount: _count.reads,
    }));
  }

  async create(dto: CreateReleaseNoteDto, authorName?: string | null) {
    return this.prisma.releaseNote.create({
      data: {
        title: dto.title.trim(),
        summary: dto.summary.trim(),
        version: dto.version?.trim() || null,
        items: this.items(dto.items),
        plans: [...new Set(dto.plans ?? [])],
        highlight: dto.highlight ?? true,
        requiresAcceptance: dto.requiresAcceptance ?? false,
        contractId: dto.contractId || null,
        contractSummary: dto.contractSummary?.trim() || null,
        movesToNewVersion: dto.movesToNewVersion ?? false,
        createdByName: authorName ?? null,
      },
      select: NOTE_SELECT,
    });
  }

  async update(id: string, dto: UpdateReleaseNoteDto) {
    await this.exists(id);
    return this.prisma.releaseNote.update({
      where: { id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.summary !== undefined ? { summary: dto.summary.trim() } : {}),
        ...(dto.version !== undefined
          ? { version: dto.version?.trim() || null }
          : {}),
        ...(dto.items !== undefined ? { items: this.items(dto.items) } : {}),
        ...(dto.requiresAcceptance !== undefined
          ? { requiresAcceptance: dto.requiresAcceptance }
          : {}),
        ...(dto.contractId !== undefined
          ? { contractId: dto.contractId || null }
          : {}),
        ...(dto.contractSummary !== undefined
          ? { contractSummary: dto.contractSummary?.trim() || null }
          : {}),
        ...(dto.movesToNewVersion !== undefined
          ? { movesToNewVersion: dto.movesToNewVersion }
          : {}),
        ...(dto.plans !== undefined ? { plans: [...new Set(dto.plans)] } : {}),
        ...(dto.highlight !== undefined ? { highlight: dto.highlight } : {}),
      },
      select: NOTE_SELECT,
    });
  }

  /** Publicar: agora, ou na data indicada (pode ser futura). */
  async publish(id: string, dto: PublishReleaseNoteDto) {
    await this.exists(id);
    return this.prisma.releaseNote.update({
      where: { id },
      data: {
        publishedAt: dto.publishedAt ? new Date(dto.publishedAt) : new Date(),
      },
      select: NOTE_SELECT,
    });
  }

  /** Voltar a rascunho: some do sino e da página; as leituras ficam. */
  async unpublish(id: string) {
    await this.exists(id);
    return this.prisma.releaseNote.update({
      where: { id },
      data: { publishedAt: null },
      select: NOTE_SELECT,
    });
  }

  async remove(id: string) {
    await this.exists(id);
    await this.prisma.releaseNote.delete({ where: { id } });
    return { id };
  }

  private async exists(id: string) {
    const found = await this.prisma.releaseNote.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!found) throw new NotFoundException(RELEASE_NOTE_NOT_FOUND);
  }

  /** As mudanças sem linha vazia, com o texto aparado. */
  private items(
    items: { kind: string; title?: string | null; text: string }[],
  ) {
    return items
      .map((item) => ({
        kind: item.kind,
        // O recurso (título do cartão na caixa de aviso, 04/12/2026)
        ...(item.title?.trim() ? { title: item.title.trim() } : {}),
        text: item.text.trim(),
      }))
      .filter((item) => item.text) as unknown as Prisma.InputJsonValue;
  }
}
