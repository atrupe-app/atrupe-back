import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseEnumPipe,
  Post,
  Put,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Request } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt.guard';
import {
  BlockLevelGuard,
  RequireUnblocked,
} from '../auth/guards/block-level.guard';
import { SystemAdminGuard } from '../auth/guards/system-admin.guard';
import { AiModelSelectionService } from './ai-model-selection.service';
import { AiService } from './ai.service';
import { AiProviderChain } from './providers/ai-provider-chain';
import { AI_KEY_PROVIDERS, AiKeyProvider } from './providers/ai-provider-keys';
import { UpdateAiProviderKeyDto } from './dto/update-ai-provider-key.dto';
import { SystemSettingsService } from '../system-settings/system-settings.service';
import { aiUsageMonth, isAiUsageMonth } from './ai-usage-month';
import { AiChatRequestDto } from './dto/ai-chat.dto';
import {
  AiQuotationDraftRequestDto,
  ApplyAiActionDto,
} from './dto/ai-action.dto';
import { UpdateAiModelConfigDto } from './dto/ai-model-config.dto';
import { AiFeedbackDto, AiTranscribeDto } from './dto/ai-feedback.dto';
import { AiMorningEmailDto, AiNoticeMarkDto } from './dto/ai-notice.dto';
import { AiChatThrottlerGuard } from './guards/ai-chat-throttler.guard';
import { AI_MEDIA_MAX_BYTES, AiMediaService } from './ai-media.service';
import { AiNoticeService } from './ai-notice.service';
import { AiQualityService } from './ai-quality.service';

@Controller('ai')
@UseGuards(JwtAuthGuard)
export class AiController {
  constructor(
    private readonly aiService: AiService,
    private readonly modelSelection: AiModelSelectionService,
    private readonly notices: AiNoticeService,
    private readonly quality: AiQualityService,
    private readonly media: AiMediaService,
    private readonly providers: AiProviderChain,
    private readonly settings: SystemSettingsService,
  ) {}

  // A chave global, o plano (ai_assistant) e a cota do mês da empresa
  @Get('access-status')
  getAccessStatus(@Req() req: Request) {
    return this.aiService.accessStatus((req as any).user);
  }

  // Quem responde, na ordem, e se cada um tem chave (superadmin; sem a chave)
  @Get('providers')
  @UseGuards(SystemAdminGuard)
  getProviders() {
    return this.providers.status();
  }

  // A chave de um provedor, com a senha de quem muda; ela nunca volta à tela
  @Put('providers/:name/key')
  @UseGuards(SystemAdminGuard)
  async updateProviderKey(
    @Param('name', new ParseEnumPipe(AI_KEY_PROVIDERS)) name: AiKeyProvider,
    @Body() dto: UpdateAiProviderKeyDto,
    @Req() req: Request,
  ) {
    await this.settings.assertAdminPassword(
      (req as any).user.userId,
      dto.password,
    );
    await this.providers.saveKey(name, dto.apiKey);
    return this.providers.status();
  }

  // O consumo do assistente por empresa no mês (padrão: o mês atual)
  @Get('usage')
  @UseGuards(SystemAdminGuard)
  getUsage(@Query('month') month?: string) {
    if (month !== undefined && !isAiUsageMonth(month)) {
      throw new BadRequestException('Informe o mês no formato AAAA-MM.');
    }
    return this.aiService.usageByCompany(month ?? aiUsageMonth());
  }

  @Post('chat')
  @UseGuards(AiChatThrottlerGuard)
  chat(@Body() dto: AiChatRequestDto, @Req() req: Request) {
    return this.aiService.chat(dto, (req as any).user);
  }

  // A proposta completa, para o cartão (sem valores para quem não os vê)
  @Get('actions/:id')
  getAction(@Param('id') id: string, @Req() req: Request) {
    return this.aiService.getAction(id, (req as any).user);
  }

  // Aplicar grava pelos serviços das telas: com a empresa bloqueada, não
  @Post('actions/:id/apply')
  @UseGuards(BlockLevelGuard)
  @RequireUnblocked()
  applyAction(
    @Param('id') id: string,
    @Body() dto: ApplyAiActionDto,
    @Req() req: Request,
  ) {
    return this.aiService.applyAction(id, (req as any).user, dto.edited);
  }

  @Post('actions/:id/discard')
  discardAction(@Param('id') id: string, @Req() req: Request) {
    return this.aiService.discardAction(id, (req as any).user);
  }

  // O botão "Montar com IA" do orçamento: o texto do cliente vira proposta
  @Post('quotation-draft')
  @UseGuards(AiChatThrottlerGuard)
  quotationDraft(@Body() dto: AiQuotationDraftRequestDto, @Req() req: Request) {
    return this.aiService.quotationDraft(dto, (req as any).user);
  }

  // O resumo do dia (15/12/2026): consultas fixas, sem o modelo e sem cota.
  // Desde 29/12/2026 diz o que é novo e tira o que a pessoa resolveu ou adiou
  @Get('daily-summary')
  async dailySummary(@Req() req: Request) {
    const user = (req as any).user;
    const access = await this.aiService.access(user);
    return this.notices.today(user, access.features);
  }

  // Visto, "Resolvido", "Lembrar amanhã" e "Desfazer", só para a própria pessoa
  @Post('notices')
  async markNotices(@Body() dto: AiNoticeMarkDto, @Req() req: Request) {
    const user = (req as any).user;
    await this.aiService.access(user);
    return this.notices.mark(user, dto.action, dto.items);
  }

  // O resumo da manhã por e-mail, no e-mail de login da própria pessoa
  @Put('notices/email')
  async setMorningEmail(@Body() dto: AiMorningEmailDto, @Req() req: Request) {
    const user = (req as any).user;
    await this.aiService.access(user);
    return this.notices.setMorningEmail(user, dto.enabled);
  }

  // O que o assistente fez pela empresa no mês
  @Get('value-summary')
  async valueSummary(@Req() req: Request) {
    const user = (req as any).user;
    await this.aiService.access(user);
    return this.quality.valueSummary(user.companyId);
  }

  // A avaliação de uma resposta da própria conversa
  @Post('messages/:id/feedback')
  async feedback(
    @Param('id') id: string,
    @Body() dto: AiFeedbackDto,
    @Req() req: Request,
  ) {
    const user = (req as any).user;
    await this.aiService.access(user);
    return this.quality.setFeedback(
      id,
      user,
      dto.value === 'none' ? null : dto.value,
      dto.comment,
    );
  }

  // O que não resolveu no mês, para melhorar a ajuda e a proteção (superadmin)
  @Get('quality')
  @UseGuards(SystemAdminGuard)
  getQuality(@Query('month') month?: string) {
    if (month !== undefined && !isAiUsageMonth(month)) {
      throw new BadRequestException('Informe o mês no formato AAAA-MM.');
    }
    return this.quality.quality(month ?? aiUsageMonth());
  }

  // O áudio ou a foto do pedido vira texto; o arquivo não é guardado. Conta
  // uma mensagem na cota, menos no chat, onde quem conta é a pergunta
  @Post('transcribe')
  @UseGuards(AiChatThrottlerGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: AI_MEDIA_MAX_BYTES + 256 * 1024, files: 1 },
    }),
  )
  async transcribe(
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: AiTranscribeDto,
    @Req() req: Request,
  ) {
    const user = (req as any).user;
    const access = await this.aiService.access(user);
    return this.media.transcribe(
      file,
      dto.purpose === 'chat' ? 'chat' : 'order',
      user,
      access.limits,
    );
  }

  @Get('conversations')
  listConversations(@Req() req: Request) {
    return this.aiService.listConversations((req as any).user);
  }

  @Get('conversations/:id/messages')
  listMessages(@Param('id') id: string, @Req() req: Request) {
    return this.aiService.listMessages(id, (req as any).user);
  }

  @Delete('conversations/:id')
  deleteConversation(@Param('id') id: string, @Req() req: Request) {
    return this.aiService.deleteConversation(id, (req as any).user);
  }

  @Get('model/config')
  @UseGuards(SystemAdminGuard)
  getModelConfig() {
    return this.modelSelection.getConfig();
  }

  @Put('model/config')
  @UseGuards(SystemAdminGuard)
  updateModelConfig(@Body() dto: UpdateAiModelConfigDto) {
    return this.modelSelection.updateConfig(dto);
  }

  @Get('model/candidates')
  @UseGuards(SystemAdminGuard)
  getModelCandidates() {
    return this.modelSelection.getCandidates();
  }

  @Post('model/evaluate')
  @UseGuards(SystemAdminGuard)
  evaluateModels() {
    return this.modelSelection.evaluateAndMaybeSwitch('manual');
  }
}
