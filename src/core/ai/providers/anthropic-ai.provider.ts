import Anthropic from '@anthropic-ai/sdk';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiMessage, AiProviderResponse, AiToolDefinition } from '../ai.types';
import { AiProviderError, providerErrorOf } from './ai-provider-error';
import { AiProviderKeys } from './ai-provider-keys';
import {
  AiCompleteParams,
  AiMediaInput,
  AiMediaParams,
  AiVendor,
  imageOf,
  mediaRequest,
  REFUSAL_MESSAGE,
} from './ai-provider.interface';
import { usageOf } from './ai-price';

type Block = Anthropic.Beta.Messages.BetaContentBlock;
type BlockParam = Anthropic.Beta.Messages.BetaContentBlockParam;
type Message = Anthropic.Beta.Messages.BetaMessageParam;
type Request = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

/** O teto da resposta, com o raciocínio do modelo dentro. */
const MAX_TOKENS = 16000;

/** Recusou por segurança: a própria Anthropic tenta o modelo que recomenda. */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

/** A API da Anthropic direto, pelo SDK oficial. */
@Injectable()
export class AnthropicAiProvider implements AiVendor {
  readonly name = 'anthropic' as const;
  private client?: Anthropic;
  private clientKey?: string;

  constructor(
    private readonly config: ConfigService,
    private readonly keys: AiProviderKeys,
  ) {}

  isConfigured(): boolean {
    return !!this.keys.get('anthropic');
  }

  chatModel(): string {
    return this.config.get<string>('ai.anthropic.model');
  }

  /** Ler o modelo do chat não gasta nada e confere o acesso a ele. */
  async checkKey(apiKey: string): Promise<void> {
    try {
      await clientOf(apiKey).models.retrieve(
        this.chatModel(),
        {},
        { timeout: 15000, maxRetries: 0 },
      );
    } catch (error) {
      throw providerErrorOf(error);
    }
  }

  /** O Claude lê imagem, mas não ouve áudio. */
  accepts(media: AiMediaInput): boolean {
    return (
      media.kind === 'image' &&
      IMAGE_TYPES.includes(imageOf(media.dataUrl).mimeType)
    );
  }

  complete(params: AiCompleteParams): Promise<AiProviderResponse> {
    const forced =
      params.toolChoice && params.toolChoice !== 'auto'
        ? params.toolChoice.function.name
        : undefined;
    const system = params.messages
      .filter((message) => message.role === 'system')
      .map((message) => message.content);
    // Os modelos atuais recusam a ferramenta obrigatória (HTTP 400): a
    // instrução pede a chamada, e quem recebe confere se ela veio
    if (forced) system.push(`Responda chamando a ferramenta ${forced}.`);

    return this.send(
      {
        system: system.join('\n\n'),
        messages: messagesOf(params.messages),
        ...(params.tools.length ? { tools: toolsOf(params.tools) } : {}),
        // A pergunta com consulta manda a conversa de novo a cada passo
        cache_control: { type: 'ephemeral' },
      },
      this.config.get<string>('ai.anthropic.effort'),
      params.timeoutMs,
    );
  }

  completeMedia(params: AiMediaParams): Promise<AiProviderResponse> {
    if (params.media.kind !== 'image') {
      throw new AiProviderError('O Claude não lê áudio.', 'request');
    }
    const image = imageOf(params.media.dataUrl);
    return this.send(
      {
        system: params.instructions,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image',
                source: {
                  type: 'base64',
                  media_type:
                    image.mimeType as Anthropic.Beta.Messages.BetaBase64ImageSource['media_type'],
                  data: image.data,
                },
              },
              { type: 'text', text: mediaRequest(params.media) },
            ],
          },
        ],
      },
      'low',
      params.timeoutMs,
    );
  }

  private async send(
    body: Omit<Request, 'model' | 'max_tokens'>,
    effort: string,
    timeout = 60000,
  ): Promise<AiProviderResponse> {
    const model = this.chatModel();
    try {
      const response = await this.getClient().beta.messages.create(
        {
          ...body,
          model,
          max_tokens: MAX_TOKENS,
          output_config: {
            effort:
              effort as Anthropic.Beta.Messages.BetaOutputConfig['effort'],
          },
          // O Haiku não tem modelo de reserva na Anthropic
          ...(model.includes('haiku')
            ? {}
            : { betas: [FALLBACK_BETA], fallbacks: 'default' as const }),
        },
        // Uma falha passa ao próximo provedor: sem insistir aqui
        { timeout, maxRetries: 0 },
      );
      return this.read(response);
    } catch (error) {
      throw providerErrorOf(error);
    }
  }

  private read(
    response: Anthropic.Beta.Messages.BetaMessage,
  ): AiProviderResponse {
    const text = response.content
      .filter((block) => block.type === 'text')
      .map((block) => (block as Anthropic.Beta.Messages.BetaTextBlock).text)
      .join('')
      .trim();
    const base = {
      model: response.model,
      provider: this.name,
      usage: usageOf(response.model, {
        input: response.usage.input_tokens,
        cacheRead: response.usage.cache_read_input_tokens ?? 0,
        cacheWrite: response.usage.cache_creation_input_tokens ?? 0,
        output: response.usage.output_tokens,
      }),
    };

    switch (response.stop_reason) {
      case 'tool_use':
        return {
          ...base,
          content: text,
          toolCalls: response.content.flatMap((block) =>
            block.type === 'tool_use'
              ? [
                  {
                    id: block.id,
                    type: 'function' as const,
                    function: {
                      name: block.name,
                      arguments: JSON.stringify(block.input ?? {}),
                    },
                  },
                ]
              : [],
          ),
          native: {
            provider: this.name,
            content: replayable(response.content),
          },
        };
      case 'refusal':
        return {
          ...base,
          content: REFUSAL_MESSAGE,
          toolCalls: [],
          refused: true,
        };
      case 'end_turn':
      case 'stop_sequence':
        return { ...base, content: text, toolCalls: [] };
      default:
        // Cortada no teto, a resposta ainda serve; a chamada de ferramenta,
        // que pode ter vindo pela metade, não
        if (response.stop_reason === 'max_tokens' && text) {
          return { ...base, content: text, toolCalls: [] };
        }
        throw new AiProviderError(
          `Resposta interrompida (${response.stop_reason}).`,
          'request',
        );
    }
  }

  private getClient(): Anthropic {
    const apiKey = this.keys.get('anthropic');
    // A chave trocada no painel vale já na próxima pergunta
    if (!this.client || this.clientKey !== apiKey) {
      this.client = clientOf(apiKey);
      this.clientKey = apiKey;
    }
    return this.client;
  }
}

/** Só a chave configurada: nada de credencial solta no ambiente. */
const clientOf = (apiKey: string) => new Anthropic({ apiKey, authToken: null });

/**
 * O que volta ao modelo no passo seguinte, sem mudar nada: os blocos de
 * raciocínio são conferidos pela API. Se um modelo de reserva assumiu no meio
 * da resposta, o raciocínio e as chamadas de antes da troca não voltam.
 */
export function replayable(content: Block[]): BlockParam[] {
  const boundary = content.map((block) => block.type).lastIndexOf('fallback');
  return content.filter(
    (block, index) =>
      index >= boundary ||
      !['thinking', 'redacted_thinking', 'tool_use'].includes(block.type),
  ) as BlockParam[];
}

function toolsOf(
  tools: AiToolDefinition[],
): Anthropic.Beta.Messages.BetaTool[] {
  return tools.map((tool, index) => ({
    name: tool.function.name,
    description: tool.function.description,
    input_schema: tool.function
      .parameters as unknown as Anthropic.Beta.Messages.BetaTool.InputSchema,
    // As ferramentas são as mesmas para todos do mesmo plano: o cache delas
    // serve de uma conversa para a outra
    ...(index === tools.length - 1
      ? { cache_control: { type: 'ephemeral' as const } }
      : {}),
  }));
}

/** A conversa no formato da Anthropic: começa na pessoa e alterna. */
function messagesOf(messages: AiMessage[]): Message[] {
  const result: Message[] = [];
  const push = (role: 'user' | 'assistant', content: BlockParam[]) => {
    if (!content.length) return;
    // O histórico cortado pode começar numa resposta, que a API recusa
    if (!result.length && role === 'assistant') return;
    const last = result[result.length - 1];
    // Os resultados do mesmo passo vão juntos, numa mensagem só
    if (last?.role === role) (last.content as BlockParam[]).push(...content);
    else result.push({ role, content: [...content] });
  };
  const textBlock = (text: string): BlockParam[] =>
    text?.trim() ? [{ type: 'text', text }] : [];

  for (const message of messages) {
    if (message.role === 'user') push('user', textBlock(message.content));
    if (message.role === 'tool') {
      push('user', [
        {
          type: 'tool_result',
          tool_use_id: message.tool_call_id,
          content: message.content,
        },
      ]);
    }
    if (message.role === 'assistant') {
      push(
        'assistant',
        message.native?.provider === 'anthropic'
          ? (message.native.content as BlockParam[])
          : [
              ...textBlock(message.content),
              ...(message.tool_calls ?? []).map(
                (call): BlockParam => ({
                  type: 'tool_use',
                  id: call.id,
                  name: call.function.name,
                  input: parseArguments(call.function.arguments),
                }),
              ),
            ],
      );
    }
  }
  return result;
}

function parseArguments(raw: string): Record<string, unknown> {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}
