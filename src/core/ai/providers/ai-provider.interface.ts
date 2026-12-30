import { AiMessage, AiProviderResponse, AiToolDefinition } from '../ai.types';

/** "auto" ou a ferramenta que o modelo tem de chamar. */
export type AiToolChoice =
  | 'auto'
  | { type: 'function'; function: { name: string } };

/** O áudio (base64 e formato) ou a imagem (data URL) que o modelo lê. */
export type AiMediaInput =
  | { kind: 'audio'; data: string; format: string }
  | { kind: 'image'; dataUrl: string };

export interface AiCompleteParams {
  conversationId: string;
  messages: AiMessage[];
  tools: AiToolDefinition[];
  toolChoice?: AiToolChoice;
  /** Quanto esta chamada pode esperar; quem decide é a cadeia. */
  timeoutMs?: number;
}

export interface AiMediaParams {
  conversationId: string;
  instructions: string;
  media: AiMediaInput;
  timeoutMs?: number;
}

/** O que o assistente usa: hoje, a cadeia de provedores. */
export interface AiProvider {
  complete(params: AiCompleteParams): Promise<AiProviderResponse>;

  /** Uma chamada sem ferramentas, com um áudio ou uma imagem junto. */
  completeMedia(params: AiMediaParams): Promise<AiProviderResponse>;

  /** Há ao menos uma chave configurada? */
  isConfigured(): boolean;
}

/**
 * Os provedores (decisão do usuário, 30/12/2026): Anthropic, OpenAI e Gemini
 * direto, com a chave de cada um; a OpenRouter só como última opção.
 */
export const AI_PROVIDER_NAMES = [
  'anthropic',
  'openai',
  'gemini',
  'openrouter',
] as const;
export type AiProviderName = (typeof AI_PROVIDER_NAMES)[number];

/** Um provedor da cadeia. */
export interface AiVendor extends AiProvider {
  readonly name: AiProviderName;
  /** O modelo do chat, para o Super Admin. */
  chatModel(): string;
  /** Lê este arquivo? Quem não lê fica fora da cadeia daquela chamada. */
  accepts(media: AiMediaInput): boolean;
  /** Confere uma chave antes de guardar; o erro diz por que não serve. */
  checkKey?(apiKey: string): Promise<void>;
}

export const AI_PROVIDER = Symbol('AI_PROVIDER');

/** O que a pessoa lê quando o provedor recusa o pedido por segurança. */
export const REFUSAL_MESSAGE =
  'Não posso ajudar com esse pedido. Posso ajudar com a operação, os relatórios e o uso do Atrupe.';

/** O pedido que acompanha o arquivo; as regras vão nas instruções. */
export const mediaRequest = (media: AiMediaInput) =>
  media.kind === 'audio'
    ? 'Transcreva este áudio.'
    : 'Transcreva o pedido desta imagem.';

/** O tipo e o base64 de uma data URL de imagem. */
export function imageOf(dataUrl: string): { mimeType: string; data: string } {
  const comma = dataUrl.indexOf(',');
  return {
    mimeType: dataUrl.slice('data:'.length, dataUrl.indexOf(';')),
    data: dataUrl.slice(comma + 1),
  };
}
