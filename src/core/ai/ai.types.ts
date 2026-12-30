import type { AiProviderName } from './providers/ai-provider.interface';

/**
 * A resposta com chamada de ferramenta como o provedor a mandou, com o
 * raciocínio dele. No passo seguinte ela volta igual, e só para ele.
 */
export interface AiNativeTurn {
  provider: AiProviderName;
  content: unknown;
}

export type AiMessageRole = 'system' | 'user' | 'assistant' | 'tool';

export interface AiMessage {
  role: AiMessageRole;
  content: string;
  tool_call_id?: string;
  tool_calls?: AiToolCall[];
  native?: AiNativeTurn;
}

export interface AiToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface AiToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/** O que o provedor informa do consumo de uma chamada. */
export interface AiProviderUsage {
  promptTokens?: number;
  completionTokens?: number;
  /** Em dólares, quando o provedor informa o custo. */
  costUsd?: number;
}

export interface AiProviderResponse {
  content: string;
  toolCalls: AiToolCall[];
  usage?: AiProviderUsage;
  provider?: AiProviderName;
  model?: string;
  native?: AiNativeTurn;
  /** O provedor recusou por segurança; `content` é o aviso à pessoa. */
  refused?: boolean;
  modelAttempts?: {
    model: string;
    status: 'success' | 'error';
    reason?: string;
    statusCode?: number;
  }[];
}

/** O período que a consulta usou (AAAA-MM-DD), para a tela dizer qual foi. */
export interface AiToolPeriod {
  startDate?: string;
  endDate?: string;
}

export interface AiToolExecutionResult {
  name: string;
  status: 'success' | 'denied' | 'error';
  content: unknown;
  /** A proposta criada pela ferramenta (propose_*) */
  action?: { id: string; type: string; summary: string };
  period?: AiToolPeriod;
}

export interface AiRequestUser {
  userId: string;
  username?: string;
  companyId: string;
  role?: string;
  isAdmin?: boolean;
  isSystemAdmin?: boolean;
  employeeId?: string;
}
