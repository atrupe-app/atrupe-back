export type AiMessageRole = 'system' | 'user' | 'assistant' | 'tool';

export interface AiMessage {
  role: AiMessageRole;
  content: string;
  tool_call_id?: string;
  tool_calls?: AiToolCall[];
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
  model?: string;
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
