import {
  Body,
  Controller,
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
import { Throttle } from '@nestjs/throttler';
import { PrismaService } from 'src/config/prisma/prisma.service';
import { BetaChannelService } from '../auth/beta-channel.service';
import { JwtAuthGuard } from '../auth/guards/jwt.guard';
import { SystemAdminGuard } from '../auth/guards/system-admin.guard';
import { PublicThrottlerGuard } from '../user/guards/public-throttler.guard';
import { AccountReviewService, Actor } from './account-review.service';
import {
  ListReviewsQueryDto,
  PageViewDto,
  ReviewDecisionDto,
  UpdateSignupProtectionDto,
} from './dto/signup-protection.dto';
import { browserMetaOf } from './request-meta';
import { SignupProtectionService } from './signup-protection.service';

@ApiTags('Proteção do cadastro')
@Controller('signup-protection')
export class SignupProtectionController {
  constructor(
    private readonly protection: SignupProtectionService,
    private readonly reviews: AccountReviewService,
    private readonly prisma: PrismaService,
    private readonly betaChannel: BetaChannelService,
  ) {}

  /**
   * Os Termos de Uso do teste, para a tela do cadastro e /termos-de-uso. O
   * `entersBeta` diz se a conta nova começa no beta (09/12/2026), para a tela
   * avisar ao lado do aceite. Ele fica fora do texto e do hash aceitos.
   */
  @Get('terms')
  @UseGuards(PublicThrottlerGuard)
  @Throttle({ public: { limit: 30, ttl: 60000 } })
  @ApiOperation({ summary: 'Termos de Uso do teste gratuito (vigentes)' })
  terms() {
    return {
      ...this.protection.terms(),
      entersBeta: this.betaChannel.isBetaOpen(),
    };
  }

  /** Uma tela aberta por uma conta em teste. */
  @Post('page-view')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Registra a tela aberta (o AccessGuard confere o navegador)',
  })
  pageView(@Req() req, @Body() dto: PageViewDto) {
    const meta = browserMetaOf(req);
    return this.reviews.recordPageView(
      {
        userId: req.user.userId,
        email: req.user.username,
        companyId: req.user.companyId,
        isSystemAdmin: req.user.isSystemAdmin,
      },
      dto.path,
      { ...meta, automation: meta.automation || dto.automation === true },
    );
  }

  // ── Super Admin ─────────────────────────────────────────────────────────

  @Get('settings')
  @UseGuards(JwtAuthGuard, SystemAdminGuard)
  @ApiBearerAuth()
  settings() {
    return this.protection.settings();
  }

  @Put('settings')
  @UseGuards(JwtAuthGuard, SystemAdminGuard)
  @ApiBearerAuth()
  updateSettings(@Body() dto: UpdateSignupProtectionDto) {
    return this.protection.updateSettings(dto);
  }

  @Get('reviews')
  @UseGuards(JwtAuthGuard, SystemAdminGuard)
  @ApiBearerAuth()
  list(@Query() query: ListReviewsQueryDto) {
    return this.reviews.list(query.status);
  }

  @Get('reviews/:companyId/screens')
  @UseGuards(JwtAuthGuard, SystemAdminGuard)
  @ApiBearerAuth()
  screens(@Param('companyId', ParseUUIDPipe) companyId: string) {
    return this.reviews.screens(companyId);
  }

  @Post('reviews/:companyId/release')
  @UseGuards(JwtAuthGuard, SystemAdminGuard)
  @ApiBearerAuth()
  async release(
    @Req() req,
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Body() dto: ReviewDecisionDto,
  ) {
    return this.reviews.release(companyId, await this.actorOf(req), dto.note);
  }

  @Post('reviews/:companyId/block')
  @UseGuards(JwtAuthGuard, SystemAdminGuard)
  @ApiBearerAuth()
  async block(
    @Req() req,
    @Param('companyId', ParseUUIDPipe) companyId: string,
    @Body() dto: ReviewDecisionDto,
  ) {
    return this.reviews.blockManually(
      companyId,
      await this.actorOf(req),
      dto.note,
    );
  }

  private async actorOf(req: any): Promise<Actor> {
    const user = await this.prisma.user.findUnique({
      where: { id: req.user.userId },
      select: { name: true },
    });
    return {
      userId: req.user.userId,
      name: user?.name ?? req.user.username ?? 'Super Admin',
    };
  }
}
