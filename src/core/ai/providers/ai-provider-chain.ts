import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiProviderResponse } from '../ai.types';
import { hasPrice } from './ai-price';
import { AnthropicAiProvider } from './anthropic-ai.provider';
import { AiFailureKind, providerErrorOf } from './ai-provider-error';
import {
  AI_PROVIDER_NAMES,
  AiCompleteParams,
  AiMediaParams,
  AiProvider,
  AiProviderName,
  AiVendor,
} from './ai-provider.interface';
import { GeminiAiProvider } from './gemini-ai.provider';
import { OpenAiProvider } from './openai-ai.provider';
import { OpenRouterAiProvider } from './openrouter-ai.provider';

/** Quanto a pessoa espera por uma resposta, somando todas as tentativas. */
const TOTAL_MS = 100 * 1000;
/** Quanto se espera por um provedor antes de passar ao próximo. */
const VENDOR_MS = 60 * 1000;
/** Menos que isto não dá para uma resposta: nem começa outra tentativa. */
const MIN_MS = 5 * 1000;

/**
 * Depois de falhar, por quanto tempo o provedor vai para o fim da fila. Chave
 * ou saldo não se resolve sozinho; o erro do pedido não é culpa do provedor.
 */
const REST_MS: Record<AiFailureKind, number> = {
  account: 5 * 60 * 1000,
  temporary: 60 * 1000,
  request: 0,
};

/** Os provedores e se cada um tem chave, para o Super Admin. */
export interface AiVendorStatus {
  name: AiProviderName;
  configured: boolean;
  model: string;
}

/**
 * A cadeia de provedores (30/12/2026): Anthropic, OpenAI, Gemini e, por
 * último, OpenRouter, na ordem de `AI_PROVIDER_ORDER`. Sem a chave, o
 * provedor fica de fora. Quando um falha, a mesma pergunta vai ao próximo.
 */
@Injectable()
export class AiProviderChain implements AiProvider {
  private readonly logger = new Logger(AiProviderChain.name);
  private readonly vendors: Record<AiProviderName, AiVendor>;
  private readonly restUntil = new Map<AiProviderName, number>();
  private readonly withoutPrice = new Set<string>();

  constructor(
    private readonly config: ConfigService,
    anthropic: AnthropicAiProvider,
    openai: OpenAiProvider,
    gemini: GeminiAiProvider,
    openrouter: OpenRouterAiProvider,
  ) {
    this.vendors = { anthropic, openai, gemini, openrouter };
  }

  isConfigured(): boolean {
    return this.order('ai.providerOrder').length > 0;
  }

  status(): AiVendorStatus[] {
    return this.named('ai.providerOrder').map((vendor) => ({
      name: vendor.name,
      configured: vendor.isConfigured(),
      model: vendor.chatModel(),
    }));
  }

  complete(params: AiCompleteParams): Promise<AiProviderResponse> {
    // No meio de uma pergunta com consulta, quem começou continua: só ele
    // aproveita o próprio raciocínio
    const current = [...params.messages]
      .reverse()
      .find((message) => message.native)?.native.provider;
    return this.run(
      this.order('ai.providerOrder', current),
      (vendor, timeoutMs) => vendor.complete({ ...params, timeoutMs }),
      'Assistente de IA indisponível no momento. Tente novamente em instantes.',
    );
  }

  completeMedia(params: AiMediaParams): Promise<AiProviderResponse> {
    const order =
      params.media.kind === 'audio'
        ? 'ai.audioProviderOrder'
        : 'ai.providerOrder';
    return this.run(
      this.order(order).filter((vendor) => vendor.accepts(params.media)),
      (vendor, timeoutMs) => vendor.completeMedia({ ...params, timeoutMs }),
      'Não consegui ler o arquivo agora. Tente de novo em instantes.',
    );
  }

  private async run(
    vendors: AiVendor[],
    call: (vendor: AiVendor, timeoutMs: number) => Promise<AiProviderResponse>,
    unavailable: string,
  ): Promise<AiProviderResponse> {
    const deadline = Date.now() + TOTAL_MS;
    const failures: AiProviderResponse['modelAttempts'] = [];

    for (const vendor of vendors) {
      const left = deadline - Date.now();
      if (left < MIN_MS) break;
      try {
        const response = await call(vendor, Math.min(left, VENDOR_MS));
        this.restUntil.delete(vendor.name);
        this.warnWithoutPrice(vendor, response);
        return {
          ...response,
          provider: vendor.name,
          modelAttempts: [
            ...failures,
            ...(response.modelAttempts ?? [
              { model: response.model, status: 'success' as const },
            ]),
          ],
        };
      } catch (error) {
        const failure = providerErrorOf(error);
        this.restUntil.set(vendor.name, Date.now() + REST_MS[failure.kind]);
        failures.push({
          model: vendor.chatModel(),
          status: 'error',
          reason: failure.message,
          statusCode: failure.statusCode,
        });
        // Chave ou saldo pede alguém da Atrupe; o resto costuma passar
        this.logger[failure.kind === 'account' ? 'error' : 'warn'](
          `Assistente de IA: ${vendor.name} não respondeu${
            failure.statusCode ? ` (HTTP ${failure.statusCode})` : ''
          }: ${failure.message}`,
        );
      }
    }

    this.logger.error(
      vendors.length
        ? 'Assistente de IA sem resposta de nenhum provedor.'
        : 'Assistente de IA sem provedor com chave para esta chamada.',
    );
    throw new ServiceUnavailableException(unavailable);
  }

  /** Quem tem chave, na ordem; quem falhou há pouco vai para o fim. */
  private order(key: string, first?: AiProviderName): AiVendor[] {
    const now = Date.now();
    const rank = (vendor: AiVendor) =>
      (this.restUntil.get(vendor.name) ?? 0) > now
        ? 2
        : vendor.name === first
          ? 0
          : 1;
    return this.named(key)
      .filter((vendor) => vendor.isConfigured())
      .sort((a, b) => rank(a) - rank(b));
  }

  private named(key: string): AiVendor[] {
    const names = this.config.get<string[]>(key) ?? [];
    return AI_PROVIDER_NAMES.filter((name) => names.includes(name))
      .sort((a, b) => names.indexOf(a) - names.indexOf(b))
      .map((name) => this.vendors[name]);
  }

  /** Modelo novo sem preço na tabela: o custo do mês sairia menor. */
  private warnWithoutPrice(vendor: AiVendor, response: AiProviderResponse) {
    const { model } = response;
    if (
      vendor.name === 'openrouter' ||
      !response.usage ||
      hasPrice(model) ||
      this.withoutPrice.has(model)
    ) {
      return;
    }
    this.withoutPrice.add(model);
    this.logger.warn(
      `O modelo ${model} não tem preço em ai-price.ts: o consumo do mês soma os tokens, e não o custo.`,
    );
  }
}
