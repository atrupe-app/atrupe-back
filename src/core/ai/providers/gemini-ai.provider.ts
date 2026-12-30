import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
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

interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  functionResponse?: {
    id?: string;
    name: string;
    response: Record<string, unknown>;
  };
  inlineData?: { mimeType: string; data: string };
}

interface GeminiContent {
  role?: string;
  parts?: GeminiPart[];
}

interface GeminiResponse {
  candidates?: { content?: GeminiContent; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: {
    promptTokenCount?: number;
    cachedContentTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
}

/** O teto da resposta, com o raciocínio do modelo dentro. */
const MAX_TOKENS = 16000;

/**
 * A chamada que outro provedor fez não tem a assinatura que o Gemini confere;
 * este é o valor da documentação para esse caso.
 */
const FOREIGN_SIGNATURE = 'skip_thought_signature_validator';

/** O Gemini nem sempre dá um id à chamada; este é nosso e não volta a ele. */
const LOCAL_ID = 'local-';

const REFUSED = ['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII'];

const IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
];

const AUDIO_TYPES: Record<string, string> = {
  wav: 'audio/wav',
  mp3: 'audio/mp3',
  ogg: 'audio/ogg',
  aac: 'audio/aac',
  m4a: 'audio/m4a',
  flac: 'audio/flac',
  aiff: 'audio/aiff',
};

/** A API do Gemini direto. A chave precisa ser de um projeto com faturamento. */
@Injectable()
export class GeminiAiProvider implements AiVendor {
  readonly name = 'gemini' as const;

  constructor(
    private readonly config: ConfigService,
    private readonly keys: AiProviderKeys,
  ) {}

  isConfigured(): boolean {
    return !!this.keys.get('gemini');
  }

  chatModel(): string {
    return this.config.get<string>('ai.gemini.model');
  }

  /** Ler o modelo do chat não gasta nada e confere o acesso a ele. */
  async checkKey(apiKey: string): Promise<void> {
    try {
      await axios.get(
        `${this.config.get<string>('ai.gemini.baseUrl')}/models/${this.chatModel()}`,
        { headers: { 'x-goog-api-key': apiKey }, timeout: 15000 },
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
    const forced =
      params.toolChoice && params.toolChoice !== 'auto'
        ? params.toolChoice.function.name
        : undefined;
    return this.generate(
      this.chatModel(),
      {
        systemInstruction: {
          parts: params.messages
            .filter((message) => message.role === 'system')
            .map((message) => ({ text: message.content })),
        },
        contents: contentsOf(params.messages),
        ...(params.tools.length
          ? { tools: [{ functionDeclarations: declarationsOf(params.tools) }] }
          : {}),
        ...(forced
          ? {
              toolConfig: {
                functionCallingConfig: {
                  mode: 'ANY',
                  allowedFunctionNames: [forced],
                },
              },
            }
          : {}),
        generationConfig: {
          maxOutputTokens: MAX_TOKENS,
          thinkingConfig: {
            thinkingLevel: this.config.get<string>('ai.gemini.effort'),
          },
        },
      },
      params.timeoutMs,
    );
  }

  completeMedia(params: AiMediaParams): Promise<AiProviderResponse> {
    const { media } = params;
    return this.generate(
      this.config.get<string>('ai.gemini.mediaModel'),
      {
        systemInstruction: { parts: [{ text: params.instructions }] },
        contents: [
          {
            role: 'user',
            parts: [
              { text: mediaRequest(media) },
              {
                inlineData:
                  media.kind === 'audio'
                    ? { mimeType: AUDIO_TYPES[media.format], data: media.data }
                    : imageOf(media.dataUrl),
              },
            ],
          },
        ],
        generationConfig: { maxOutputTokens: MAX_TOKENS },
      },
      params.timeoutMs,
    );
  }

  private async generate(
    model: string,
    body: Record<string, unknown>,
    timeout = 60000,
  ): Promise<AiProviderResponse> {
    try {
      const { data } = await axios.post<GeminiResponse>(
        `${this.config.get<string>('ai.gemini.baseUrl')}/models/${model}:generateContent`,
        body,
        {
          headers: {
            // No cabeçalho, e não no endereço, que vai para log de erro
            'x-goog-api-key': this.keys.get('gemini'),
          },
          timeout,
        },
      );
      return this.read(model, data);
    } catch (error) {
      throw providerErrorOf(error);
    }
  }

  private read(model: string, data: GeminiResponse): AiProviderResponse {
    const candidate = data?.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    const usage = data?.usageMetadata ?? {};
    const cacheRead = usage.cachedContentTokenCount ?? 0;
    const base = {
      model,
      provider: this.name,
      usage: usageOf(model, {
        input: (usage.promptTokenCount ?? 0) - cacheRead,
        cacheRead,
        output:
          (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
      }),
    };
    if (
      data?.promptFeedback?.blockReason ||
      REFUSED.includes(candidate?.finishReason)
    ) {
      return {
        ...base,
        content: REFUSAL_MESSAGE,
        toolCalls: [],
        refused: true,
      };
    }

    const text = parts
      .filter((part) => part.text && !part.thought)
      .map((part) => part.text)
      .join('')
      .trim();
    const finished = candidate?.finishReason === 'STOP';
    if (!finished && !text) {
      throw new AiProviderError(
        `Resposta interrompida (${candidate?.finishReason ?? 'sem resposta'}).`,
        'request',
      );
    }
    // Resposta cortada: a chamada pode ter vindo pela metade
    const toolCalls = finished
      ? parts
          .filter((part) => part.functionCall)
          .map(({ functionCall }) => ({
            id: functionCall.id ?? `${LOCAL_ID}${randomUUID()}`,
            type: 'function' as const,
            function: {
              name: functionCall.name,
              arguments: JSON.stringify(functionCall.args ?? {}),
            },
          }))
      : [];
    return {
      ...base,
      content: text,
      toolCalls,
      ...(toolCalls.length
        ? { native: { provider: this.name, content: candidate.content } }
        : {}),
    };
  }
}

/** Sem parâmetros, a declaração vai sem o campo: a API recusa objeto vazio. */
function declarationsOf(tools: AiToolDefinition[]) {
  return tools.map(({ function: tool }) => {
    const properties = (tool.parameters as { properties?: object })?.properties;
    return {
      name: tool.name,
      description: tool.description,
      ...(properties && Object.keys(properties).length
        ? { parameters: tool.parameters }
        : {}),
    };
  });
}

/** A conversa no formato do Gemini; os resultados do passo vão juntos. */
function contentsOf(messages: AiMessage[]): GeminiContent[] {
  const nameOf = new Map(
    messages.flatMap((message) =>
      (message.tool_calls ?? []).map((call): [string, string] => [
        call.id,
        call.function.name,
      ]),
    ),
  );
  const result: GeminiContent[] = [];
  const push = (content: GeminiContent) => {
    if (!content.parts?.length) return;
    const last = result[result.length - 1];
    if (last && last.role === content.role) last.parts.push(...content.parts);
    else result.push({ role: content.role, parts: [...content.parts] });
  };
  const textPart = (text: string): GeminiPart[] =>
    text?.trim() ? [{ text }] : [];

  for (const message of messages) {
    if (message.role === 'user') {
      push({ role: 'user', parts: textPart(message.content) });
    }
    if (message.role === 'tool') {
      push({
        role: 'user',
        parts: [
          {
            functionResponse: {
              ...idOf(message.tool_call_id),
              name: nameOf.get(message.tool_call_id),
              response: { result: jsonOf(message.content) },
            },
          },
        ],
      });
    }
    if (message.role === 'assistant') {
      push(
        message.native?.provider === 'gemini'
          ? {
              role: 'model',
              parts: (message.native.content as GeminiContent).parts,
            }
          : {
              role: 'model',
              parts: [
                ...textPart(message.content),
                ...(message.tool_calls ?? []).map((call, index) => ({
                  functionCall: {
                    ...idOf(call.id),
                    name: call.function.name,
                    args: (jsonOf(call.function.arguments) ?? {}) as Record<
                      string,
                      unknown
                    >,
                  },
                  ...(index === 0
                    ? { thoughtSignature: FOREIGN_SIGNATURE }
                    : {}),
                })),
              ],
            },
      );
    }
  }
  return result;
}

const idOf = (id: string | undefined) =>
  id && !id.startsWith(LOCAL_ID) ? { id } : {};

function jsonOf(raw: string): unknown {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return raw;
  }
}
