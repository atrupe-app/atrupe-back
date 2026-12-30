import { AiMessage, AiProviderResponse, AiToolDefinition } from '../ai.types';

/** "auto" ou a ferramenta que o modelo tem de chamar. */
export type AiToolChoice =
  | 'auto'
  | { type: 'function'; function: { name: string } };

/** O áudio (base64 e formato) ou a imagem (data URL) que o modelo lê. */
export type AiMediaInput =
  | { kind: 'audio'; data: string; format: string }
  | { kind: 'image'; dataUrl: string };

export interface AiProvider {
  complete(params: {
    conversationId: string;
    messages: AiMessage[];
    tools: AiToolDefinition[];
    toolChoice?: AiToolChoice;
  }): Promise<AiProviderResponse>;

  /** Uma chamada sem ferramentas, com um áudio ou uma imagem junto. */
  completeMedia(params: {
    conversationId: string;
    instructions: string;
    media: AiMediaInput;
  }): Promise<AiProviderResponse>;
}

export const AI_PROVIDER = Symbol('AI_PROVIDER');
