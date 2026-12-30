import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from 'nestjs-prisma';
import { AiChatRequestDto } from './dto/ai-chat.dto';
import { AiQuotationDraftRequestDto } from './dto/ai-action.dto';
import { AiActionService, AiActionSummary } from './ai-action.service';
import { AiSafetyService } from './ai-safety.service';
import {
  AiPlanFeatures,
  AiToolRegistry,
  enabledFeatures,
} from './ai-tool-registry.service';
import { AI_FEATURE, AiQuota, AiUsageService } from './ai-usage.service';
import {
  AiMessage,
  AiProviderResponse,
  AiRequestUser,
  AiToolDefinition,
  AiToolExecutionResult,
  AiToolPeriod,
} from './ai.types';
import { nextStepSuggestions } from './ai-suggestions';
import { AI_PROVIDER, AiProvider } from './providers/ai-provider.interface';
import { SystemSettingsService } from '../system-settings/system-settings.service';
import { PlanControlService } from '../plan/plan-control.service';

const DRAFT_TOOL = 'propose_quotation_draft';

const NO_ANSWER_MESSAGE =
  'Não consegui concluir a resposta com segurança. Tente reformular a pergunta.';

const DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

/** O período que o modelo pediu à consulta, quando pediu um. */
export function periodOf(
  args: Record<string, unknown>,
): AiToolPeriod | undefined {
  const pick = (...keys: string[]) =>
    keys
      .map((key) => args?.[key])
      .find(
        (value): value is string =>
          typeof value === 'string' && DATE.test(value),
      );
  const startDate = pick('startDate', 'receivedStartDate');
  const endDate = pick('endDate', 'receivedEndDate');
  if (!startDate && !endDate) return undefined;
  return {
    ...(startDate ? { startDate } : {}),
    ...(endDate ? { endDate } : {}),
  };
}

/**
 * O que a resposta não resolveu, para o painel de qualidade do Super Admin:
 * a ajuda sem artigo para a pergunta, a consulta negada ou com erro e a
 * resposta vazia do modelo.
 */
export function gapsOf(
  tools: AiToolExecutionResult[],
  noAnswer: boolean,
): string[] {
  const gaps = new Set<string>();
  for (const tool of tools) {
    if (tool.status === 'denied') gaps.add('tool_denied');
    if (tool.status === 'error') gaps.add('tool_error');
    if (tool.name === 'search_help_content' && tool.status === 'success') {
      const found = tool.content as {
        processes?: unknown[];
        academy?: unknown[];
      } | null;
      if (!found?.processes?.length && !found?.academy?.length) {
        gaps.add('help_not_found');
      }
    }
  }
  if (noAnswer) gaps.add('no_answer');
  return [...gaps];
}

/** Por que o assistente está desligado para a empresa (access-status). */
export type AiAccessReason =
  | 'SYSTEM_OFF'
  | 'NOT_IN_PLAN'
  | 'PROVIDER_OFF'
  | 'QUOTA_EXCEEDED';

/** Depois de uma falha do provedor, por quanto tempo a tela trava o botão. */
const PROVIDER_DOWN_MS = 5 * 60 * 1000;

/** O plano da empresa, lido uma vez por requisição. */
export interface AiAccess {
  features: AiPlanFeatures;
  limits: Record<string, number>;
}

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly safety: AiSafetyService,
    private readonly tools: AiToolRegistry,
    private readonly settings: SystemSettingsService,
    @Inject(AI_PROVIDER) private readonly provider: AiProvider,
    private readonly planControl: PlanControlService,
    private readonly usage: AiUsageService,
    private readonly actions: AiActionService,
  ) {}

  /**
   * Para o widget: ligado é a chave do Super Admin (para todas as contas ou
   * só para as escolhidas) e o plano, com cota no mês. Cota
   * estourada desliga o envio (QUOTA_EXCEEDED), mas as conversas continuam
   * abertas para leitura.
   */
  async accessStatus(user: AiRequestUser): Promise<{
    enabled: boolean;
    reason?: AiAccessReason;
    quota: AiQuota | null;
  }> {
    const systemEnabled = await this.settings.isAiAccessEnabled(user.companyId);
    const plan = user.companyId
      ? await this.planControl.getCompanyPlanInfo(user.companyId)
      : null;
    const quota = user.companyId
      ? await this.usage.quota(user.companyId, plan?.limits)
      : null;
    const reason: AiAccessReason | undefined = !systemEnabled
      ? 'SYSTEM_OFF'
      : !plan?.features?.[AI_FEATURE]
        ? 'NOT_IN_PLAN'
        : this.providerOff()
          ? 'PROVIDER_OFF'
          : quota && this.usage.isExceeded(quota)
            ? 'QUOTA_EXCEEDED'
            : undefined;
    return { enabled: !reason, ...(reason ? { reason } : {}), quota };
  }

  /**
   * O provedor fora do ar (Maicol, 21/12/2026: o botão fica apagado até
   * funcionar): sem nenhuma chave configurada, ou com todos os provedores
   * em falha nos últimos minutos. A próxima resposta boa libera de novo.
   */
  private providerDownUntil = 0;

  private providerOff(): boolean {
    return !this.provider.isConfigured() || Date.now() < this.providerDownUntil;
  }

  private async askProvider(
    params: Parameters<AiProvider['complete']>[0],
  ): Promise<AiProviderResponse> {
    try {
      const response = await this.provider.complete(params);
      this.providerDownUntil = 0;
      return response;
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        this.providerDownUntil = Date.now() + PROVIDER_DOWN_MS;
      }
      throw error;
    }
  }

  async chat(dto: AiChatRequestDto, user: AiRequestUser) {
    const access = await this.ensureAccess(user);

    // Cota estourada: nem grava a mensagem, nem chama o provedor
    const quota = await this.usage.quota(user.companyId, access.limits);
    if (this.usage.isExceeded(quota)) throw this.usage.quotaExceeded(quota);

    const conversation = await this.getOrCreateConversation(dto, user);
    const safetyResult = this.safety.inspectUserMessage(dto.message);

    await this.prisma.aiMessage.create({
      data: {
        conversationId: conversation.id,
        role: 'user',
        content: dto.message,
        metadata: {
          context: dto.context || {},
          safety: safetyResult,
        } as any,
      },
    });

    // A mensagem barrada pela proteção não vai ao modelo e não conta na cota
    if (safetyResult.blocked) {
      const blockedMessage =
        safetyResult.reason ||
        'Posso ajudar com dúvidas sobre operação, relatórios e uso do Atrupe.';

      const blockedReply = await this.prisma.aiMessage.create({
        data: {
          conversationId: conversation.id,
          role: 'assistant',
          content: blockedMessage,
          metadata: {
            safety: safetyResult,
            blocked: true,
            provider: null,
            model: null,
          } as any,
        },
      });

      return {
        conversationId: conversation.id,
        messageId: blockedReply.id,
        message: blockedMessage,
        sources: [],
        toolCalls: [],
        actions: [],
        suggestions: [],
      };
    }

    await this.usage.reserveMessage(user.companyId, access.limits);

    const historyLimit = this.config.get<number>('ai.maxHistoryMessages') || 20;
    const maxToolCalls = this.config.get<number>('ai.maxToolCalls') || 5;

    const history = await this.prisma.aiMessage.findMany({
      where: { conversationId: conversation.id },
      orderBy: { createdAt: 'desc' },
      take: historyLimit,
    });

    const messages: AiMessage[] = [
      {
        role: 'system',
        content: this.safety.buildSystemPrompt(dto.context?.currentPath),
      },
      ...history
        .reverse()
        .filter((message) => ['user', 'assistant'].includes(message.role))
        .map((message) => ({
          role: message.role as 'user' | 'assistant',
          content: message.content,
        })),
    ];

    const tools = this.tools.getDefinitions(access.features);
    const executedTools: AiToolExecutionResult[] = [];
    const suspiciousToolCalls: string[] = [];
    let response: AiProviderResponse;
    try {
      response = await this.complete(conversation.id, messages, tools, user);
    } catch (error) {
      // Sem resposta do provedor, a mensagem não conta
      await this.usage.releaseMessage(user.companyId);
      throw error;
    }

    for (let i = 0; response.toolCalls.length && i < maxToolCalls; i++) {
      messages.push({
        role: 'assistant',
        content: response.content || '',
        tool_calls: response.toolCalls,
        native: response.native,
      });

      for (const toolCall of response.toolCalls) {
        const args = this.parseToolArguments(toolCall.function.arguments);
        const result = await this.tools.execute(
          toolCall.function.name,
          args,
          user,
          access.features,
          {
            conversationId: conversation.id,
            currentPath: dto.context?.currentPath,
            quotationId: dto.context?.quotationId,
            quotationItemId: dto.context?.quotationItemId,
            productId: dto.context?.productId,
            payableId: dto.context?.payableId,
          },
        );
        executedTools.push({ ...result, period: periodOf(args) });
        if (result.status === 'denied' || result.status === 'error') {
          suspiciousToolCalls.push(toolCall.function.name);
        }
        messages.push({
          role: 'tool',
          tool_call_id: toolCall.id,
          content: JSON.stringify(result.content),
        });
      }

      response = await this.complete(conversation.id, messages, tools, user);
    }

    const finalMessage = response.content || NO_ANSWER_MESSAGE;

    const actions = this.actionsOf(executedTools);
    const suggestions = nextStepSuggestions(executedTools, access.features);
    const gaps = gapsOf(executedTools, !response.content);
    const toolCalls = executedTools.map((tool) => ({
      name: tool.name,
      status: tool.status,
      ...(tool.period ? { period: tool.period } : {}),
    }));
    const assistantMessage = await this.prisma.aiMessage.create({
      data: {
        conversationId: conversation.id,
        role: 'assistant',
        content: finalMessage,
        toolCalls: executedTools.map((tool) => ({
          name: tool.name,
          status: tool.status,
          ...(tool.period ? { period: tool.period } : {}),
          ...(tool.action ? { actionId: tool.action.id } : {}),
        })) as any,
        metadata: {
          provider: response.provider ?? null,
          model: response.model ?? null,
          modelAttempts: response.modelAttempts || [],
          safety: {
            input: safetyResult,
            suspiciousToolCalls,
          },
          // O que o painel de qualidade do Super Admin lista
          ...(gaps.length ? { gaps } : {}),
          ...(suggestions.length ? { suggestions } : {}),
        } as any,
      },
    });

    await this.actions.attachMessage(
      actions.map((action) => action.id),
      assistantMessage.id,
    );

    return {
      conversationId: conversation.id,
      messageId: assistantMessage.id,
      message: finalMessage,
      sources: this.extractSources(executedTools),
      toolCalls,
      actions,
      suggestions,
    };
  }

  /**
   * O atalho "Montar com IA" do orçamento (sem chat): o vendedor cola o
   * texto do cliente e recebe a proposta. Conta uma mensagem na cota.
   */
  async quotationDraft(dto: AiQuotationDraftRequestDto, user: AiRequestUser) {
    const access = await this.ensureAccess(user);
    const quota = await this.usage.quota(user.companyId, access.limits);
    if (this.usage.isExceeded(quota)) throw this.usage.quotaExceeded(quota);

    const safetyResult = this.safety.inspectDraftText(dto.text);
    if (safetyResult.blocked)
      throw new BadRequestException(safetyResult.reason);

    await this.usage.reserveMessage(user.companyId, access.limits);
    const tool = this.tools
      .getDefinitions(access.features)
      .find((definition) => definition.function.name === DRAFT_TOOL);
    let response: AiProviderResponse;
    try {
      response = await this.askProvider({
        conversationId: `quotation-draft:${randomUUID()}`,
        messages: [
          { role: 'system', content: this.safety.buildDraftPrompt() },
          { role: 'user', content: dto.text },
        ],
        tools: tool ? [tool] : [],
        toolChoice: { type: 'function', function: { name: DRAFT_TOOL } },
      });
    } catch (error) {
      await this.usage.releaseMessage(user.companyId);
      throw error;
    }
    await this.usage.recordTokens(user.companyId, response.usage);

    const call = response.toolCalls.find(
      (toolCall) => toolCall.function.name === DRAFT_TOOL,
    );
    if (!call) {
      throw new UnprocessableEntityException(
        'Não encontrei produtos e quantidades no texto. Confira o pedido e tente de novo.',
      );
    }
    const result = await this.tools.execute(
      DRAFT_TOOL,
      this.parseToolArguments(call.function.arguments),
      user,
      access.features,
      { quotationId: dto.quotationId },
    );
    if (!result.action) {
      const content = result.content as { reason?: string; message?: string };
      if (result.status === 'denied') {
        throw new ForbiddenException(content?.reason);
      }
      // O erro interno fica no log; a tela recebe o aviso
      this.logger.error(`Montar com IA falhou: ${content?.message}`);
      throw new UnprocessableEntityException(
        'Não consegui montar a proposta. Tente de novo em instantes.',
      );
    }
    return this.actions.get(result.action.id, user);
  }

  getAction(id: string, user: AiRequestUser) {
    return this.actions.get(id, user);
  }

  async applyAction(id: string, user: AiRequestUser, edited?: unknown) {
    return this.actions.apply(id, user, edited);
  }

  discardAction(id: string, user: AiRequestUser) {
    return this.actions.discard(id, user);
  }

  private actionsOf(tools: AiToolExecutionResult[]): AiActionSummary[] {
    return tools
      .map((tool) => tool.action)
      .filter((action): action is AiActionSummary => !!action);
  }

  /** O consumo de cada empresa no mês (superadmin). */
  usageByCompany(month: string) {
    return this.usage.usageByCompany(month);
  }

  async listConversations(user: AiRequestUser) {
    await this.ensureAccess(user);

    return this.prisma.aiConversation.findMany({
      where: {
        companyId: user.companyId,
        userId: user.userId,
        deletedAt: null,
      },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        title: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async listMessages(conversationId: string, user: AiRequestUser) {
    await this.ensureAccess(user);

    await this.ensureConversationAccess(conversationId, user);
    const messages = await this.prisma.aiMessage.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        role: true,
        content: true,
        toolCalls: true,
        metadata: true,
        createdAt: true,
      },
    });
    // A falha de um provedor (saldo, limite, chave) é assunto da Atrupe
    return messages.map((message) => {
      if (!message.metadata || typeof message.metadata !== 'object') {
        return message;
      }
      const { modelAttempts: _, ...metadata } = message.metadata as Record<
        string,
        unknown
      >;
      return { ...message, metadata };
    });
  }

  async deleteConversation(conversationId: string, user: AiRequestUser) {
    await this.ensureAccess(user);

    await this.ensureConversationAccess(conversationId, user);
    await this.prisma.aiConversation.update({
      where: { id: conversationId },
      data: { deletedAt: new Date() },
    });
    return { success: true };
  }

  /** Cada chamada ao provedor soma os tokens e o custo do mês. */
  private async complete(
    conversationId: string,
    messages: AiMessage[],
    tools: AiToolDefinition[],
    user: AiRequestUser,
  ) {
    const response = await this.askProvider({
      conversationId,
      messages,
      tools,
    });
    await this.usage.recordTokens(user.companyId, response.usage);
    return response;
  }

  private async getOrCreateConversation(
    dto: AiChatRequestDto,
    user: AiRequestUser,
  ) {
    if (dto.conversationId) {
      await this.ensureConversationAccess(dto.conversationId, user);
      return this.prisma.aiConversation.update({
        where: { id: dto.conversationId },
        data: { updatedAt: new Date() },
      });
    }

    return this.prisma.aiConversation.create({
      data: {
        companyId: user.companyId,
        userId: user.userId,
        title: this.makeTitle(dto.message),
      },
    });
  }

  private async ensureConversationAccess(
    conversationId: string,
    user: AiRequestUser,
  ) {
    const conversation = await this.prisma.aiConversation.findFirst({
      where: {
        id: conversationId,
        companyId: user.companyId,
        userId: user.userId,
        deletedAt: null,
      },
    });

    if (!conversation) throw new NotFoundException('Conversa não encontrada.');
  }

  private parseToolArguments(raw: string) {
    try {
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  private makeTitle(message: string) {
    const compact = message.replace(/\s+/g, ' ').trim();
    return compact.length > 70 ? `${compact.slice(0, 67)}...` : compact;
  }

  private extractSources(tools: AiToolExecutionResult[]) {
    return Array.from(
      new Set(
        tools
          .filter((tool) => tool.status === 'success')
          .map((tool) => tool.name),
      ),
    );
  }

  /**
   * O acesso para as rotas vizinhas do chat (resumo do dia, avaliação, áudio
   * e foto): as mesmas travas, sem a cota, que cada rota confere se gastar.
   */
  access(user: AiRequestUser): Promise<AiAccess> {
    return this.ensureAccess(user);
  }

  /**
   * A chave do Super Admin (desligada, só para as contas escolhidas ou para
   * todas) e o plano da empresa (ai_assistant). Devolve o plano para a mensagem não
   * ler de novo.
   */
  private async ensureAccess(user: AiRequestUser): Promise<AiAccess> {
    const enabled = await this.settings.isAiAccessEnabled(user.companyId);
    if (!enabled) {
      throw new ServiceUnavailableException(
        'O Assistente IA esta temporariamente indisponivel.',
      );
    }

    if (!user.companyId) {
      throw new ForbiddenException('Usuário sem empresa ativa.');
    }

    const plan = await this.planControl.getCompanyPlanInfo(user.companyId);
    if (!plan?.features?.[AI_FEATURE]) {
      // O 403 do sistema: diz de qual plano em diante o recurso existe
      await this.planControl.enforceFeature(user.companyId, AI_FEATURE);
    }

    return {
      features: enabledFeatures(plan?.features),
      limits: plan?.limits ?? {},
    };
  }
}
