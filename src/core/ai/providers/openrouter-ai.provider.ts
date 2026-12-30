import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { AiModelSelectionService } from '../ai-model-selection.service';
import { AiProviderResponse, AiProviderUsage } from '../ai.types';
import {
  AiCompleteParams,
  AiMediaInput,
  AiMediaParams,
  AiVendor,
  mediaRequest,
} from './ai-provider.interface';
import { openRouterProviderPreferences } from './openrouter-data-policy';

interface OpenRouterChoice {
  message?: {
    content?: string | null;
    tool_calls?: AiProviderResponse['toolCalls'];
  };
}

interface OpenRouterUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  /** Em créditos da OpenRouter, que são dólares */
  cost?: number;
}

interface ModelAttempt {
  model: string;
  status: 'success' | 'error';
  reason?: string;
  statusCode?: number;
}

/** A OpenRouter, a última opção da cadeia desde 30/12/2026. */
@Injectable()
export class OpenRouterAiProvider implements AiVendor {
  readonly name = 'openrouter' as const;
  private readonly logger = new Logger(OpenRouterAiProvider.name);

  constructor(
    private readonly config: ConfigService,
    private readonly modelSelection: AiModelSelectionService,
  ) {}

  isConfigured(): boolean {
    return !!this.config.get<string>('ai.apiKey');
  }

  chatModel(): string {
    return this.config.get<string>('ai.model');
  }

  /** O modelo de mídia padrão lê todos os formatos que o Atrupe recebe. */
  accepts(_media: AiMediaInput): boolean {
    return true;
  }

  async complete(params: AiCompleteParams): Promise<AiProviderResponse> {
    const apiKey = this.config.get<string>('ai.apiKey');

    if (!apiKey) {
      throw new ServiceUnavailableException(
        'Assistente de IA indisponível. Configure AI_API_KEY no backend.',
      );
    }

    const baseUrl = this.config.get<string>('ai.baseUrl');
    const models = await this.getModelChain();
    const attempts: ModelAttempt[] = [];
    const deadline = Date.now() + (params.timeoutMs ?? 60000);
    // O que outro provedor devolveu só serve para ele
    const messages = params.messages.map(
      ({ native: _, ...message }) => message,
    );

    for (let index = 0; index < models.length; index++) {
      const model = models[index];

      try {
        const response = await axios.post(
          `${baseUrl}/chat/completions`,
          {
            model,
            messages,
            tools: params.tools,
            tool_choice: params.toolChoice ?? 'auto',
            stream: false,
            session_id: params.conversationId,
            provider: openRouterProviderPreferences(this.config),
            // Tokens e custo na resposta, para a cota e o custo do mês
            usage: { include: true },
          },
          {
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
            },
            // Com outro modelo na fila, sobra tempo para ele
            timeout: Math.max(
              1000,
              Math.min(
                deadline - Date.now(),
                index < models.length - 1 ? 35000 : Infinity,
              ),
            ),
          },
        );

        const choice = (response.data?.choices?.[0] || {}) as OpenRouterChoice;
        const message = choice.message;

        if (!message) {
          throw new Error('Resposta inválida do provedor de IA.');
        }

        attempts.push({ model, status: 'success' });
        await this.modelSelection.recordModelSuccess(model);

        return {
          content: message.content || '',
          toolCalls: message.tool_calls || [],
          usage: this.readUsage(response.data?.usage),
          model,
          modelAttempts: attempts,
        };
      } catch (error) {
        const failure = this.describeFailure(error);
        attempts.push({
          model,
          status: 'error',
          reason: failure.reason,
          statusCode: failure.statusCode,
        });

        if (failure.retryable) {
          await this.modelSelection.recordModelFailure(
            model,
            failure.reason,
            failure.statusCode,
          );
        }

        const hasNextModel = index < models.length - 1;
        if (!failure.retryable || !hasNextModel) {
          this.logger.error(
            `Assistente de IA sem resposta. Modelo ${model}${
              failure.statusCode ? ` (HTTP ${failure.statusCode})` : ''
            }: ${failure.reason}`,
          );
          throw new ServiceUnavailableException(
            'Assistente de IA indisponível no momento. Tente novamente em instantes.',
          );
        }

        this.logger.warn(
          `Falha no modelo ${model}; tentando fallback ${models[index + 1]}: ${failure.reason}`,
        );
      }
    }

    throw new ServiceUnavailableException(
      'Assistente de IA indisponível no momento. Tente novamente em instantes.',
    );
  }

  /**
   * O áudio ou a foto do pedido (15/12/2026): uma chamada só, ao modelo de
   * mídia (ai.mediaModel), com a mesma política de dados das outras. O áudio
   * vai em base64 com o formato; a imagem, como data URL.
   */
  async completeMedia(params: AiMediaParams): Promise<AiProviderResponse> {
    const apiKey = this.config.get<string>('ai.apiKey');
    if (!apiKey) {
      throw new ServiceUnavailableException(
        'Assistente de IA indisponível. Configure AI_API_KEY no backend.',
      );
    }
    const model = this.config.get<string>('ai.mediaModel');
    const part =
      params.media.kind === 'audio'
        ? {
            type: 'input_audio',
            input_audio: {
              data: params.media.data,
              format: params.media.format,
            },
          }
        : { type: 'image_url', image_url: { url: params.media.dataUrl } };

    try {
      const response = await axios.post(
        `${this.config.get<string>('ai.baseUrl')}/chat/completions`,
        {
          model,
          messages: [
            { role: 'system', content: params.instructions },
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: mediaRequest(params.media),
                },
                part,
              ],
            },
          ],
          temperature: 0,
          max_tokens: 2000,
          stream: false,
          session_id: params.conversationId,
          provider: openRouterProviderPreferences(this.config),
          usage: { include: true },
        },
        {
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          timeout: params.timeoutMs ?? 90000,
        },
      );
      const message = (response.data?.choices?.[0] || {}) as OpenRouterChoice;
      return {
        content: message.message?.content || '',
        toolCalls: [],
        usage: this.readUsage(response.data?.usage),
        model,
      };
    } catch (error) {
      const failure = this.describeFailure(error);
      // O arquivo não vai ao log: só o modelo, o status e o motivo
      this.logger.error(
        `Leitura de ${params.media.kind === 'audio' ? 'áudio' : 'imagem'} sem resposta. Modelo ${model}${
          failure.statusCode ? ` (HTTP ${failure.statusCode})` : ''
        }: ${String(failure.reason).slice(0, 300)}`,
      );
      throw new ServiceUnavailableException(
        'Não consegui ler o arquivo agora. Tente de novo em instantes.',
      );
    }
  }

  private readUsage(usage?: OpenRouterUsage): AiProviderUsage | undefined {
    if (!usage) return undefined;
    return {
      promptTokens: usage.prompt_tokens,
      completionTokens: usage.completion_tokens,
      costUsd: usage.cost,
    };
  }

  private async getModelChain() {
    const activeModel = await this.modelSelection.getActiveModel();
    const fallbackModels = this.config.get<string[]>('ai.fallbackModels') || [];
    const maxRetries = this.config.get<number>('ai.modelMaxRetries') || 0;

    return Array.from(
      new Set([activeModel, ...fallbackModels].filter(Boolean)),
    ).slice(0, maxRetries + 1);
  }

  private describeFailure(error: any): {
    retryable: boolean;
    reason: string;
    statusCode?: number;
  } {
    const statusCode = error?.response?.status;
    const providerMessage = this.extractProviderMessage(error);
    const reason = providerMessage || error?.message || 'Falha desconhecida.';

    if (!statusCode) {
      return {
        retryable: true,
        reason,
      };
    }

    // 404 é do modelo, não da chamada: não existe, está sem provedor ou
    // nenhum provedor dele atende à política de dados. O próximo pode ter
    if ([404, 408, 409, 425, 429, 500, 502, 503, 504].includes(statusCode)) {
      return {
        retryable: true,
        reason,
        statusCode,
      };
    }

    if (
      [400, 422].includes(statusCode) &&
      /(tool|tools|tool_choice|function|functions)/i.test(reason)
    ) {
      return {
        retryable: true,
        reason,
        statusCode,
      };
    }

    return {
      retryable: false,
      reason,
      statusCode,
    };
  }

  private extractProviderMessage(error: any) {
    const data = error?.response?.data;
    if (!data) return undefined;
    if (typeof data === 'string') return data;
    return data.error?.message || data.message || data.error;
  }
}
