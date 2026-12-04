import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/config/prisma/prisma.service';

/** Chave em `system_settings` com as empresas que estão no beta. */
export const BETA_SETTING_KEY = 'beta';

/** Por quanto tempo a lista lida do banco dispensa nova consulta. */
const LIST_TTL_MS = 15_000;

/**
 * A empresa está na API errada. O front leva a pessoa ao outro endereço:
 * `WRONG_CHANNEL_BETA` para o do beta, `WRONG_CHANNEL_STABLE` para o de
 * sempre. O código diz o destino, e não o endereço, para o front não seguir
 * um endereço que venha da resposta.
 */
export type WrongChannelCode = 'WRONG_CHANNEL_BETA' | 'WRONG_CHANNEL_STABLE';

export interface BetaCompanyEntry {
  /** Quando a empresa passou para o beta (ISO). */
  since: string;
  /** Quem a passou (id do usuário do Super Admin). */
  by: string | null;
}

export interface BetaCompanyStatus {
  enabled: boolean;
  since: string | null;
  /** Esta API é a do beta. */
  betaApi: boolean;
  /** O beta está aberto (BETA_OPEN), e a chave pode ser ligada. */
  betaOpen: boolean;
}

interface BetaSettingValue {
  companies: Record<string, BetaCompanyEntry>;
}

/**
 * No beta, empresas escolhidas experimentam os novos recursos e melhorias
 * antes da publicação para todos, sobre o mesmo banco da produção (plano de
 * 02/12/2026). As duas APIs leem a mesma lista em `system_settings` e cada
 * uma recusa quem é da outra:
 *
 * - a API de sempre recusa a empresa que está no beta;
 * - a API do beta (`BETA_CHANNEL=true`) recusa a empresa que não está.
 *
 * Assim a mesma empresa nunca trabalha pelos dois endereços ao mesmo tempo, e
 * voltar uma empresa é tirá-la da lista: a recusa troca de lado na requisição
 * seguinte, passado o cache. O administrador do sistema não tem empresa no
 * token e entra nas duas.
 */
@Injectable()
export class BetaChannelService {
  private cached: { ids: Set<string>; at: number } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /** Esta API é a do beta? */
  isBetaApi(): boolean {
    return process.env.BETA_CHANNEL === 'true';
  }

  /**
   * O beta está aberto? Até a API de sempre ter `BETA_OPEN=true`, não se
   * põe empresa no beta: ela seria levada a um endereço que ainda não existe.
   * Tirar, sempre se pode.
   */
  isBetaOpen(): boolean {
    return this.isBetaApi() || process.env.BETA_OPEN === 'true';
  }

  /**
   * Recusa a empresa que não pertence a esta API. Sem empresa (administrador
   * do sistema, token sem empresa) não há o que conferir.
   */
  async assertChannel(companyId?: string | null): Promise<void> {
    if (!companyId) return;

    const inBeta = (await this.betaIds()).has(companyId);
    const betaApi = this.isBetaApi();
    if (inBeta === betaApi) return;

    const code: WrongChannelCode = inBeta
      ? 'WRONG_CHANNEL_BETA'
      : 'WRONG_CHANNEL_STABLE';
    throw new ConflictException({
      code,
      // "beta" vira "versão nova" para o cliente (Maicol, 04/12/2026)
      message: inBeta
        ? 'Sua empresa está na versão nova do Atrupe. Entre pelo endereço da versão nova.'
        : 'Sua empresa está na versão atual do Atrupe. Entre pelo endereço de sempre.',
    });
  }

  /** As empresas no beta, com nome, para o Super Admin. */
  async list(): Promise<{
    betaApi: boolean;
    betaOpen: boolean;
    companies: Array<BetaCompanyEntry & { companyId: string; name: string }>;
  }> {
    const value = await this.read();
    const ids = Object.keys(value.companies);
    const companies = ids.length
      ? await this.prisma.company.findMany({
          where: { id: { in: ids } },
          select: { id: true, name: true },
        })
      : [];
    const nameOf = new Map(companies.map((c) => [c.id, c.name]));

    return {
      betaApi: this.isBetaApi(),
      betaOpen: this.isBetaOpen(),
      companies: ids
        .map((companyId) => ({
          companyId,
          name: nameOf.get(companyId) ?? companyId,
          ...value.companies[companyId],
        }))
        .sort((a, b) => a.since.localeCompare(b.since)),
    };
  }

  /** Se a empresa está no beta, e desde quando. */
  async status(companyId: string): Promise<BetaCompanyStatus> {
    const entry = (await this.read()).companies[companyId];
    return {
      enabled: !!entry,
      since: entry?.since ?? null,
      betaApi: this.isBetaApi(),
      betaOpen: this.isBetaOpen(),
    };
  }

  /** Põe ou tira a empresa do beta. */
  async setCompany(
    companyId: string,
    enabled: boolean,
    byUserId: string | null,
  ): Promise<BetaCompanyStatus> {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { id: true },
    });
    if (!company) throw new NotFoundException('Empresa não encontrada.');
    if (enabled && !this.isBetaOpen()) {
      throw new ConflictException({
        code: 'BETA_NOT_OPEN',
        message:
          'A versão nova ainda não está aberta. A empresa só pode entrar nela depois da abertura (BETA_OPEN).',
      });
    }

    const value = await this.read();
    if (enabled && !value.companies[companyId]) {
      value.companies[companyId] = {
        since: new Date().toISOString(),
        by: byUserId,
      };
    } else if (!enabled) {
      delete value.companies[companyId];
    }

    await this.prisma.systemSetting.upsert({
      where: { key: BETA_SETTING_KEY },
      update: { value: value as any },
      create: { key: BETA_SETTING_KEY, value: value as any },
    });
    this.cached = null;

    return this.status(companyId);
  }

  private async betaIds(): Promise<Set<string>> {
    if (this.cached && Date.now() - this.cached.at < LIST_TTL_MS) {
      return this.cached.ids;
    }
    const ids = new Set(Object.keys((await this.read()).companies));
    this.cached = { ids, at: Date.now() };
    return ids;
  }

  private async read(): Promise<BetaSettingValue> {
    const row = await this.prisma.systemSetting.findUnique({
      where: { key: BETA_SETTING_KEY },
    });
    const raw = row?.value as Partial<BetaSettingValue> | null | undefined;
    const companies: Record<string, BetaCompanyEntry> = {};
    if (raw && typeof raw.companies === 'object' && raw.companies) {
      for (const [id, entry] of Object.entries(raw.companies)) {
        if (!id || !entry || typeof entry !== 'object') continue;
        companies[id] = {
          since: typeof entry.since === 'string' ? entry.since : '',
          by: typeof entry.by === 'string' ? entry.by : null,
        };
      }
    }
    return { companies };
  }
}
