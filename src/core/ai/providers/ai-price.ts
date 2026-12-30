import { AiProviderUsage } from '../ai.types';

/** Dólares por milhão de tokens. Sem o preço do cache, vale o da entrada. */
interface ModelPrice {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/**
 * A tabela dos provedores diretos, conferida nas páginas deles em 30/12/2026.
 * A OpenRouter informa o custo na resposta; os outros, só os tokens, e o
 * painel "Consumo do assistente" precisa do valor. Modelo novo entra aqui.
 *
 * O gemini-3.8-flash já está com o preço que passa a valer em 01/01/2027.
 */
const PRICES: Record<string, ModelPrice> = {
  'claude-opus-5-6': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-sonnet-5-6': {
    input: 2,
    output: 10,
    cacheRead: 0.1,
    cacheWrite: 2.5,
  },
  'claude-sonnet-5-5': {
    input: 2,
    output: 10,
    cacheRead: 0.1,
    cacheWrite: 2.5,
  },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheWrite: 0.125 },
  'gpt-6.3-astra': { input: 8, output: 40 },
  'gpt-6.2-sol': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'gpt-6.1-terra': { input: 1, output: 5 },
  'gpt-6-luna': { input: 0.1, output: 0.5 },
  'gemini-4-neon': { input: 3, output: 15 },
  'gemini-4-hydrogen': { input: 1.5, output: 7.5 },
  'gemini-3.8-flash': { input: 1.5, output: 7.5 },
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5 },
  'gemini-3.1-flash-lite': { input: 0.25, output: 1.5 },
};

export interface TokenCount {
  /** A entrada fora do cache. */
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
}

export const hasPrice = (model: string) => model in PRICES;

/** Os tokens e o custo; sem o modelo na tabela, só os tokens. */
export function usageOf(model: string, tokens: TokenCount): AiProviderUsage {
  const input = tokens.input ?? 0;
  const cacheRead = tokens.cacheRead ?? 0;
  const cacheWrite = tokens.cacheWrite ?? 0;
  const output = tokens.output ?? 0;
  const price = PRICES[model];
  return {
    promptTokens: input + cacheRead + cacheWrite,
    completionTokens: output,
    ...(price
      ? {
          costUsd:
            (input * price.input +
              cacheRead * (price.cacheRead ?? price.input) +
              cacheWrite * (price.cacheWrite ?? price.input) +
              output * price.output) /
            1_000_000,
        }
      : {}),
  };
}
