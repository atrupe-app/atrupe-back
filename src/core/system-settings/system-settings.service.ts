import {
  BadRequestException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/config/prisma/prisma.service';
import { asaasConfig } from 'src/config/configuration';
import * as argon2 from 'argon2';
import { LOGIN_PANEL_KEY, LoginPanel, loginPanelOf } from './login-panel';
import { UpdateLoginPanelDto } from './dto/update-login-panel.dto';
import {
  AI_ACCESS_MODES,
  AiAccessMode,
  UpdateAiAccessConfigDto,
} from './dto/update-ai-access-config.dto';
import { BETA_SETTING_KEY } from '../auth/beta-channel.service';

export interface AsaasConfigState {
  environment: 'sandbox' | 'production';
  sandbox: { url: string; token: string };
  production: { url: string; token: string };
}

export interface AiAccessConfigState {
  /** Ligado para todas as contas. */
  enabled: boolean;
  /** Desligado, só para as contas escolhidas, ou para todas. */
  mode: AiAccessMode;
  /** As contas do modo "selected"; ficam guardadas nos outros modos. */
  companyIds: string[];
  /** A quem o interruptor desta API vale: só ao beta, ou a todos os de sempre. */
  scope?: 'beta' | 'all';
}

/** Uma conta para o Super Admin escolher. */
export interface AiAccessCompany {
  id: string;
  name: string;
  document: string | null;
  plan: string | null;
}

/**
 * O interruptor do Assistente IA. O beta e a API de sempre leem o mesmo banco,
 * mas o assistente de cada um é outro: o de sempre é o antigo, sem cota nem
 * plano. Com uma chave só, ligar para o beta ligaria também o antigo para quem
 * está fora dele.
 *
 * Cada interruptor tem três posições (30/12/2026): desligado, só para as
 * contas escolhidas e para todas. `enabled` só é verdadeiro na última: a API
 * que ainda lê apenas esse campo não liga para todas quando a escolha é de
 * uma conta.
 */
const AI_ACCESS_KEY = 'ai_access_enabled';
const AI_ACCESS_BETA_KEY = 'ai_access_enabled_beta';

/** Esta API é a do beta? O mesmo critério do BetaChannelService. */
const isBetaApi = () => process.env.BETA_CHANNEL === 'true';

/** O que está gravado, inclusive no formato de antes ({ enabled }). */
function aiAccessOf(value: unknown): Omit<AiAccessConfigState, 'scope'> {
  const saved = (
    value && typeof value === 'object' ? value : {}
  ) as Partial<AiAccessConfigState>;
  const mode: AiAccessMode = AI_ACCESS_MODES.includes(saved.mode)
    ? saved.mode
    : saved.enabled === false
      ? 'off'
      : 'all';
  return {
    enabled: mode === 'all',
    mode,
    companyIds: Array.isArray(saved.companyIds)
      ? saved.companyIds.filter((id): id is string => typeof id === 'string')
      : [],
  };
}

@Injectable()
export class SystemSettingsService {
  private readonly logger = new Logger(SystemSettingsService.name);

  constructor(private prisma: PrismaService) {}

  async getAsaasConfig(): Promise<AsaasConfigState> {
    const setting = await this.prisma.systemSetting.findUnique({
      where: { key: 'asaas_config' },
    });

    if (setting && setting.value) {
      return setting.value as unknown as AsaasConfigState;
    }

    // Default or Fallback from .env
    const isProdToken = (asaasConfig.token || '').includes('_prod_');
    const defaultEnv = isProdToken ? 'production' : 'sandbox';

    return {
      environment: defaultEnv,
      sandbox: {
        url: isProdToken
          ? 'https://api-sandbox.asaas.com/v3'
          : asaasConfig.apiUrl || 'https://api-sandbox.asaas.com/v3',
        token: isProdToken ? '' : asaasConfig.token || '',
      },
      production: {
        url: isProdToken
          ? asaasConfig.apiUrl || 'https://api.asaas.com/v3'
          : 'https://api.asaas.com/v3',
        token: isProdToken ? asaasConfig.token || '' : '',
      },
    };
  }

  async getActiveAsaasConfig(): Promise<{ url: string; token: string }> {
    const config = await this.getAsaasConfig();
    return config[config.environment];
  }

  async getAiAccessConfig(): Promise<AiAccessConfigState> {
    const beta = isBetaApi();
    const read = (key: string) =>
      this.prisma.systemSetting.findUnique({ where: { key } });
    // Até alguém mexer no do beta, vale o geral
    const setting =
      (beta ? await read(AI_ACCESS_BETA_KEY) : null) ??
      (await read(AI_ACCESS_KEY));
    const scope = beta ? 'beta' : 'all';
    return { ...aiAccessOf(setting?.value), scope };
  }

  /** O assistente está ligado para esta conta? */
  async isAiAccessEnabled(companyId?: string | null): Promise<boolean> {
    const { mode, companyIds } = await this.getAiAccessConfig();
    if (mode === 'selected')
      return !!companyId && companyIds.includes(companyId);
    return mode === 'all';
  }

  async updateAiAccessConfig(
    dto: UpdateAiAccessConfigDto,
  ): Promise<AiAccessConfigState> {
    const beta = isBetaApi();
    const key = beta ? AI_ACCESS_BETA_KEY : AI_ACCESS_KEY;
    const mode: AiAccessMode = dto.mode ?? (dto.enabled ? 'all' : 'off');
    const companyIds = dto.companyIds
      ? await this.existingCompanies(dto.companyIds)
      : (await this.getAiAccessConfig()).companyIds;
    if (mode === 'selected' && !companyIds.length) {
      throw new BadRequestException(
        'Escolha ao menos uma conta para ligar o assistente.',
      );
    }

    const value = { enabled: mode === 'all', mode, companyIds };
    await this.prisma.systemSetting.upsert({
      where: { key },
      update: { value },
      create: { key, value },
    });

    const audience =
      mode === 'selected' ? `ligado para ${companyIds.length} conta(s)` : mode;
    this.logger.log(
      `Acesso ${beta ? 'do beta' : 'global'} ao Assistente IA: ${audience}.`,
    );
    return { ...value, scope: beta ? 'beta' : 'all' };
  }

  /**
   * As contas para o Super Admin escolher: as já escolhidas (`ids`) ou as que
   * batem com a busca. Na API do beta, só as que estão no beta: as outras são
   * recusadas nela, e escolher uma delas não ligaria nada.
   */
  async listAiAccessCompanies(filter: {
    search?: string;
    ids?: string[];
  }): Promise<AiAccessCompany[]> {
    const search = filter.search?.trim();
    const digits = search?.replace(/[^0-9]/g, '');
    const where: Prisma.CompanyWhereInput = filter.ids
      ? { id: { in: filter.ids } }
      : {
          principalCompanyId: null,
          ...(isBetaApi() ? { id: { in: await this.betaCompanyIds() } } : {}),
          ...(search
            ? {
                OR: [
                  { name: { contains: search, mode: 'insensitive' } },
                  { legalName: { contains: search, mode: 'insensitive' } },
                  // O CNPJ está gravado com e sem a pontuação
                  ...(digits && digits.length >= 4
                    ? [
                        { cnpj: { contains: digits } },
                        { cnpj: { contains: search } },
                      ]
                    : []),
                ],
              }
            : {}),
        };
    const companies = await this.prisma.company.findMany({
      where,
      orderBy: { name: 'asc' },
      take: filter.ids ? undefined : 30,
      select: {
        id: true,
        name: true,
        cnpj: true,
        Subscription: {
          where: { status: 'ACTIVE' },
          take: 1,
          select: { plan: { select: { name: true } } },
        },
      },
    });
    return companies.map((company) => ({
      id: company.id,
      name: company.name,
      document: company.cnpj,
      plan: company.Subscription[0]?.plan?.name ?? null,
    }));
  }

  private async existingCompanies(ids: string[]): Promise<string[]> {
    if (!ids.length) return [];
    const found = await this.prisma.company.findMany({
      where: { id: { in: ids } },
      select: { id: true },
    });
    const known = new Set(found.map(({ id }) => id));
    return [...new Set(ids)].filter((id) => known.has(id));
  }

  private async betaCompanyIds(): Promise<string[]> {
    const setting = await this.prisma.systemSetting.findUnique({
      where: { key: BETA_SETTING_KEY },
    });
    const value = setting?.value as { companies?: object } | null | undefined;
    return Object.keys(value?.companies ?? {});
  }

  /** A imagem e os avisos ao lado do login (login-panel.ts). */
  async getLoginPanel(): Promise<LoginPanel> {
    const setting = await this.prisma.systemSetting.findUnique({
      where: { key: LOGIN_PANEL_KEY },
    });
    return loginPanelOf(setting?.value);
  }

  async updateLoginPanel(dto: UpdateLoginPanelDto): Promise<LoginPanel> {
    const late = dto.notices.find((notice) => notice.from > notice.until);
    if (late) {
      throw new BadRequestException(
        `O aviso "${late.title}" termina antes de começar.`,
      );
    }
    const panel = loginPanelOf(dto);
    const value = panel as unknown as object;
    await this.prisma.systemSetting.upsert({
      where: { key: LOGIN_PANEL_KEY },
      update: { value },
      create: { key: LOGIN_PANEL_KEY, value },
    });
    this.logger.log(
      `Tela de entrada: ${panel.image ? 'imagem própria' : 'imagem padrão'}, ${panel.notices.length} aviso(s).`,
    );
    return panel;
  }

  /** A senha de quem está mudando uma chave; errada, para aqui. */
  async assertAdminPassword(userId?: string, password?: string) {
    if (!password || !userId) {
      throw new UnauthorizedException('Senha do administrador é obrigatória.');
    }

    const adminUser = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!adminUser) {
      throw new UnauthorizedException('Usuário administrador não encontrado.');
    }

    const isPasswordValid =
      !!adminUser.password &&
      (await argon2.verify(adminUser.password, password));

    if (!isPasswordValid) {
      throw new UnauthorizedException('Senha do administrador incorreta.');
    }
  }

  async updateAsaasConfig(
    data: AsaasConfigState,
    password?: string,
    userId?: string,
  ) {
    await this.assertAdminPassword(userId, password);

    const existing = await this.getAsaasConfig();

    if (data.sandbox.token === '********') {
      data.sandbox.token = existing.sandbox.token;
    }
    if (data.production.token === '********') {
      data.production.token = existing.production.token;
    }

    const setting = await this.prisma.systemSetting.upsert({
      where: { key: 'asaas_config' },
      update: { value: data as any },
      create: {
        key: 'asaas_config',
        value: data as any,
      },
    });
    return setting.value;
  }
}
