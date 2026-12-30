import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from 'src/config/prisma/prisma.service';
import { EncryptionService } from '../../../shared/services/encryption.service';

/** Os provedores cuja chave o Super Admin guarda pelo painel. */
export const AI_KEY_PROVIDERS = ['anthropic', 'openai', 'gemini'] as const;
export type AiKeyProvider = (typeof AI_KEY_PROVIDERS)[number];

/** De onde vem a chave: do painel, do ambiente do servidor ou de lugar nenhum. */
export type AiKeySource = 'panel' | 'env' | null;

const SETTING_KEY = 'ai_provider_keys';
/** O beta e a produção leem o mesmo banco: a chave trocada em um chega ao outro. */
const TTL_MS = 30 * 1000;

type SavedKeys = Partial<Record<AiKeyProvider, { key: string }>>;

const isKeyProvider = (name: string): name is AiKeyProvider =>
  (AI_KEY_PROVIDERS as readonly string[]).includes(name);

/**
 * As chaves dos provedores do assistente (30/12/2026). A do painel, gravada
 * cifrada, vale antes da do ambiente e sem publicar de novo. Quem lê é `get`,
 * na memória; `refresh` traz do banco no máximo a cada 30 segundos.
 */
@Injectable()
export class AiProviderKeys {
  private readonly logger = new Logger(AiProviderKeys.name);
  private keys: Partial<Record<AiKeyProvider, string>> = {};
  private readAt = 0;
  private reading?: Promise<void>;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
  ) {}

  get(name: AiKeyProvider): string | undefined {
    return this.keys[name] || this.config.get<string>(`ai.${name}.apiKey`);
  }

  source(name: string): AiKeySource {
    if (!isKeyProvider(name)) return null;
    if (this.keys[name]) return 'panel';
    return this.get(name) ? 'env' : null;
  }

  /** Sem o banco, segue com o que já tinha: o assistente não para por isto. */
  refresh(): Promise<void> {
    if (Date.now() - this.readAt < TTL_MS) return Promise.resolve();
    this.reading ??= this.read()
      .catch((error) =>
        this.logger.error(
          `Chaves do assistente não lidas: ${(error as Error).message}`,
        ),
      )
      .finally(() => {
        this.readAt = Date.now();
        this.reading = undefined;
      });
    return this.reading;
  }

  /** Guarda a chave; `null` apaga a do painel, e volta a valer a do ambiente. */
  async save(name: AiKeyProvider, apiKey: string | null): Promise<void> {
    // Em transação com a linha travada, para duas trocas juntas não se perderem
    await this.prisma.$transaction(async (tx) => {
      await tx.systemSetting.upsert({
        where: { key: SETTING_KEY },
        update: {},
        create: { key: SETTING_KEY, value: {} },
      });
      await tx.$queryRaw`SELECT 1 FROM system_settings WHERE key = ${SETTING_KEY} FOR UPDATE`;
      const saved = savedOf(
        await tx.systemSetting.findUnique({ where: { key: SETTING_KEY } }),
      );
      if (apiKey === null) delete saved[name];
      else {
        saved[name] = { key: this.encryption.encrypt(apiKey, aadOf(name)) };
      }
      await tx.systemSetting.update({
        where: { key: SETTING_KEY },
        data: { value: saved },
      });
    });
    this.keys = { ...this.keys, [name]: apiKey ?? undefined };
    this.logger.log(
      `Chave do assistente (${name}) ${apiKey === null ? 'removida' : 'trocada'} pelo painel.`,
    );
  }

  private async read(): Promise<void> {
    const saved = savedOf(
      await this.prisma.systemSetting.findUnique({
        where: { key: SETTING_KEY },
      }),
    );
    const keys: typeof this.keys = {};
    for (const name of AI_KEY_PROVIDERS) {
      const envelope = saved[name]?.key;
      if (!envelope) continue;
      try {
        keys[name] = this.encryption.decrypt(envelope, aadOf(name));
      } catch (error) {
        // Um banco copiado de outro ambiente: fica a chave do ambiente
        this.logger.error(
          `Chave do assistente (${name}) não decifrada: ${(error as Error).message}`,
        );
      }
    }
    this.keys = keys;
  }
}

const savedOf = (setting: { value: unknown } | null): SavedKeys => ({
  ...((setting?.value as SavedKeys | null) ?? {}),
});

const aadOf = (name: AiKeyProvider) => ({
  table: 'system_settings',
  recordId: SETTING_KEY,
  companyId: 'global',
  field: name,
  scope: 'GLOBAL' as const,
});
