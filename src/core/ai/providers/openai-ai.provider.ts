import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { AiMessage, AiProviderResponse, AiToolCall } from '../ai.types';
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

/** Um item da API Responses, na entrada ou na saída. */
type Item = Record<string, any>;

interface OpenAiResponse {
  model?: string;
  status?: string;
  error?: { message?: string } | null;
  incomplete_details?: { reason?: string } | null;
  output?: Item[];
  usage?: {
    input_tokens?: number;
    input_tokens_details?: {
      cached_tokens?: number;
      cache_write_tokens?: number;
    };
    output_tokens?: number;
  };
}

/** O teto da resposta, com o raciocínio do modelo dentro. */
const MAX_TOKENS = 16000;

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

// Os formatos do gpt-transcribe entre os que o Atrupe recebe
const AUDIO_TYPES: Record<string, string> = {
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
};

const AUDIO_CONTEXT =
  'Pedido ou pergunta de uma empresa brasileira de comunicação visual e gráfica: banner, lona, adesivo, fachada em ACM, letra caixa. Quantidades, medidas e valores em algarismos, como 2 banners de 1,20 x 0,80.';

/**
 * A API da OpenAI direto. O chat vai pela Responses: nos modelos GPT-6, a
 * Chat Completions não aceita ferramenta com raciocínio.
 */
@Injectable()
export class OpenAiProvider implements AiVendor {
  readonly name = 'openai' as const;

  constructor(
    private readonly config: ConfigService,
    private readonly keys: AiProviderKeys,
  ) {}

  isConfigured(): boolean {
    return !!this.keys.get('openai');
  }

  chatModel(): string {
    return this.config.get<string>('ai.openai.model');
  }

  /** Ler o modelo do chat não gasta nada e confere o acesso a ele. */
  async checkKey(apiKey: string): Promise<void> {
    try {
      await axios.get(
        `${this.config.get<string>('ai.openai.baseUrl')}/models/${this.chatModel()}`,
        { headers: { Authorization: `Bearer ${apiKey}` }, timeout: 15000 },
      );
    } catch (error) {
      throw providerErrorOf(error);
    }
  }

  accepts(media: AiMediaInput): boolean {
    return media.kind === 'audio'
      ? media.format in AUDIO_TYPES
      : IMAGE_TYPES.includes(imageOf(media.dataUrl).mimeType);
  }

  complete(params: AiCompleteParams): Promise<AiProviderResponse> {
    return this.respond(
      {
        instructions: params.messages
          .filter((message) => message.role === 'system')
          .map((message) => message.content)
          .join('\n\n'),
        input: itemsOf(params.messages),
        ...(params.tools.length
          ? {
              tools: params.tools.map((tool) => ({
                type: 'function',
                name: tool.function.name,
                description: tool.function.description,
                parameters: tool.function.parameters,
                // O modo estrito exigiria todos os campos preenchidos
                strict: false,
              })),
              tool_choice:
                params.toolChoice && params.toolChoice !== 'auto'
                  ? {
                      type: 'function',
                      name: params.toolChoice.function.name,
                    }
                  : 'auto',
            }
          : {}),
      },
      this.config.get<string>('ai.openai.effort'),
      params.timeoutMs,
    );
  }

  completeMedia(params: AiMediaParams): Promise<AiProviderResponse> {
    if (params.media.kind === 'audio') return this.transcribe(params);
    return this.respond(
      {
        instructions: params.instructions,
        input: [
          {
            role: 'user',
            content: [
              { type: 'input_text', text: mediaRequest(params.media) },
              { type: 'input_image', image_url: params.media.dataUrl },
            ],
          },
        ],
      },
      'low',
      params.timeoutMs,
    );
  }

  private async respond(
    body: Item,
    effort: string,
    timeout = 60000,
  ): Promise<AiProviderResponse> {
    try {
      const { data } = await axios.post<OpenAiResponse>(
        `${this.config.get<string>('ai.openai.baseUrl')}/responses`,
        {
          ...body,
          model: this.chatModel(),
          reasoning: { effort },
          max_output_tokens: MAX_TOKENS,
          // A conversa fica no banco do Atrupe, e não na conta da OpenAI
          store: false,
        },
        { headers: this.headers(), timeout },
      );
      return this.read(data);
    } catch (error) {
      throw providerErrorOf(error);
    }
  }

  private read(data: OpenAiResponse): AiProviderResponse {
    const output = data?.output ?? [];
    const parts = output
      .filter((item) => item.type === 'message')
      .flatMap((item): Item[] => item.content ?? []);
    // A recusa do modelo vem num campo próprio
    const refused = parts.some((part) => part.type === 'refusal');
    const text = refused
      ? REFUSAL_MESSAGE
      : parts
          .map((part) => part.text ?? '')
          .join('')
          .trim();
    const complete = data?.status === 'completed';
    if (!complete && !text) {
      throw new AiProviderError(
        data?.error?.message ||
          `Resposta interrompida (${data?.incomplete_details?.reason ?? data?.status}).`,
        'request',
      );
    }

    const model = this.chatModel();
    const usage = data.usage ?? {};
    const cacheRead = usage.input_tokens_details?.cached_tokens ?? 0;
    const cacheWrite = usage.input_tokens_details?.cache_write_tokens ?? 0;
    // Resposta cortada: a chamada pode ter vindo pela metade
    const toolCalls = complete
      ? output
          .filter((item) => item.type === 'function_call')
          .map(
            (item): AiToolCall => ({
              id: item.call_id,
              type: 'function',
              function: { name: item.name, arguments: item.arguments },
            }),
          )
      : [];
    return {
      content: text,
      toolCalls,
      model,
      provider: this.name,
      usage: usageOf(model, {
        input: (usage.input_tokens ?? 0) - cacheRead - cacheWrite,
        cacheRead,
        cacheWrite,
        output: usage.output_tokens,
      }),
      ...(toolCalls.length
        ? { native: { provider: this.name, content: output } }
        : {}),
      ...(refused ? { refused } : {}),
    };
  }

  private async transcribe(params: AiMediaParams): Promise<AiProviderResponse> {
    const media = params.media as Extract<AiMediaInput, { kind: 'audio' }>;
    const model = this.config.get<string>('ai.openai.transcriptionModel');
    const form = new FormData();
    form.append('model', model);
    form.append('prompt', AUDIO_CONTEXT);
    form.append('languages[]', 'pt');
    form.append(
      'file',
      new Blob([Buffer.from(media.data, 'base64')], {
        type: AUDIO_TYPES[media.format],
      }),
      `audio.${media.format}`,
    );
    try {
      const { data } = await axios.post<{ text?: string }>(
        `${this.config.get<string>('ai.openai.baseUrl')}/audio/transcriptions`,
        form,
        { headers: this.headers(), timeout: params.timeoutMs ?? 60000 },
      );
      return {
        content: data?.text ?? '',
        toolCalls: [],
        model,
        provider: this.name,
      };
    } catch (error) {
      throw providerErrorOf(error);
    }
  }

  private headers() {
    return {
      Authorization: `Bearer ${this.keys.get('openai')}`,
    };
  }
}

/** A conversa em itens da Responses. */
function itemsOf(messages: AiMessage[]): Item[] {
  return messages.flatMap((message): Item[] => {
    if (message.role === 'user') {
      return message.content?.trim()
        ? [{ role: 'user', content: message.content }]
        : [];
    }
    if (message.role === 'tool') {
      return [
        {
          type: 'function_call_output',
          call_id: message.tool_call_id,
          output: message.content,
        },
      ];
    }
    if (message.role !== 'assistant') return [];
    // O raciocínio volta junto da chamada, como a API pede
    if (message.native?.provider === 'openai') {
      return message.native.content as Item[];
    }
    return [
      ...(message.content?.trim()
        ? [{ role: 'assistant', content: message.content }]
        : []),
      ...(message.tool_calls ?? []).map((call) => ({
        type: 'function_call',
        call_id: call.id,
        name: call.function.name,
        arguments: call.function.arguments,
      })),
    ];
  });
}
