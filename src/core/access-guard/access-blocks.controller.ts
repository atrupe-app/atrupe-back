import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { PrismaService } from 'src/config/prisma/prisma.service';
import { JwtAuthGuard } from '../auth/guards/jwt.guard';
import { SystemAdminGuard } from '../auth/guards/system-admin.guard';
import { AccessGuardService } from './access-guard.service';
import { SIGNAL_LABEL, Signal } from './access-signals';
import { HINT_LABEL, signupHintsOf } from './signup-hints';

class ReleaseDto {
  /** Obrigatório para liberar a segunda vez da empresa (o definitivo). */
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

const labelOf = (signal: string) => SIGNAL_LABEL[signal as Signal] ?? signal;

/**
 * Os bloqueios por acesso automatizado (seguranca.md, SEG-4). O Super Admin
 * vê tudo, com os indícios do cadastro, desbloqueia (a segunda vez da
 * empresa só com o motivo escrito) e ajusta os sinais; o administrador da
 * empresa vê os bloqueios da empresa dele, com o motivo, mas não desbloqueia.
 */
@ApiTags('Bloqueio por acesso automatizado')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('access-guard')
export class AccessBlocksController {
  constructor(
    private readonly access: AccessGuardService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('blocks')
  @UseGuards(SystemAdminGuard)
  @ApiOperation({ summary: 'Bloqueios (Super Admin)' })
  async blocks(@Query('all') all?: string) {
    const rows = await this.prisma.accessBlock.findMany({
      where: all === 'true' ? {} : { releasedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const named = await this.withNames(rows);
    const companyIds = Array.from(
      new Set(rows.map((row) => row.companyId).filter(Boolean)),
    ) as string[];
    const [hints, history] = await Promise.all([
      signupHintsOf(this.prisma, companyIds),
      this.prisma.accessBlock.groupBy({
        by: ['companyId'],
        where: { companyId: { in: companyIds } },
        _count: { _all: true },
      }),
    ]);
    const timesOf = new Map(
      history.map((row) => [row.companyId, row._count._all]),
    );
    return named.map((row) => ({
      ...row,
      // Quantas vezes a empresa já foi bloqueada, contando esta
      companyBlocks: row.companyId ? (timesOf.get(row.companyId) ?? 1) : 1,
      // Só informação: não bloqueiam nada
      signupHints: (row.companyId ? (hints.get(row.companyId) ?? []) : []).map(
        (hint) => ({ ...hint, label: HINT_LABEL[hint.kind] }),
      ),
    }));
  }

  @Post('blocks/:id/release')
  @UseGuards(SystemAdminGuard)
  @ApiOperation({ summary: 'Desbloqueia (Super Admin)' })
  release(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReleaseDto,
    @Req() req: any,
  ) {
    return this.access.release(id, req.user.userId, dto.note?.trim() || null);
  }

  @Get('signals')
  @UseGuards(SystemAdminGuard)
  @ApiOperation({ summary: 'Sinais vistos nos últimos 7 dias (Super Admin)' })
  async signals() {
    const rows = await this.prisma.accessSignal.findMany({
      where: { createdAt: { gte: new Date(Date.now() - 7 * 86_400_000) } },
      orderBy: { createdAt: 'desc' },
      take: 300,
    });
    return this.withNames(rows);
  }

  @Get('config')
  @UseGuards(SystemAdminGuard)
  config() {
    return this.access.getConfig();
  }

  @Put('config')
  @UseGuards(SystemAdminGuard)
  saveConfig(@Body() body: Record<string, unknown>) {
    return this.access.saveConfig(body);
  }

  @Get('company')
  @ApiOperation({
    summary: 'Bloqueios da empresa (administrador da empresa)',
  })
  async company(@Req() req: any) {
    if (!req.user?.isAdmin || !req.user?.companyId) {
      throw new ForbiddenException({
        code: 'ADMIN_ONLY',
        message: 'Só o administrador da conta vê os bloqueios.',
      });
    }
    const rows = await this.prisma.accessBlock.findMany({
      where: { companyId: req.user.companyId, releasedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    return this.withNames(rows);
  }

  private async withNames<
    T extends {
      userId: string | null;
      companyId: string | null;
      signal: string;
      triggeredByUserId?: string | null;
    },
  >(rows: T[]) {
    // No bloqueio da empresa (12/12/2026), o usuário é quem disparou o sinal
    const personOf = (row: T) => row.userId ?? row.triggeredByUserId ?? null;
    const userIds = Array.from(
      new Set(rows.map(personOf).filter(Boolean)),
    ) as string[];
    const companyIds = Array.from(
      new Set(rows.map((row) => row.companyId).filter(Boolean)),
    ) as string[];
    const [users, companies] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, name: true, email: true },
      }),
      this.prisma.company.findMany({
        where: { id: { in: companyIds } },
        select: { id: true, name: true },
      }),
    ]);
    const userOf = new Map(users.map((user) => [user.id, user]));
    const companyOf = new Map(
      companies.map((company) => [company.id, company]),
    );
    return rows.map((row) => ({
      ...row,
      signalLabel: labelOf(row.signal),
      userName: personOf(row)
        ? (userOf.get(personOf(row)!)?.name ?? null)
        : null,
      userEmail: personOf(row)
        ? (userOf.get(personOf(row)!)?.email ?? null)
        : null,
      companyName: row.companyId
        ? (companyOf.get(row.companyId)?.name ?? null)
        : null,
    }));
  }
}
