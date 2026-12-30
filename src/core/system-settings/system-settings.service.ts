import {
  BadRequestException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from 'src/config/prisma/prisma.service';
import { asaasConfig } from 'src/config/configuration';
import * as argon2 from 'argon2';
import { LOGIN_PANEL_KEY, LoginPanel, loginPanelOf } from './login-panel';
import { UpdateLoginPanelDto } from './dto/update-login-panel.dto';

export interface AsaasConfigState {
  environment: 'sandbox' | 'production';
  sandbox: { url: string; token: string };
  production: { url: string; token: string };
}

export interface AiAccessConfigState {
  enabled: boolean;
  /** A quem o interruptor desta API vale: só ao beta, ou a todos os de sempre. */
  scope?: 'beta' | 'all';
}

/**
 * O interruptor do Assistente IA. O beta e a API de sempre leem o mesmo banco,
 * mas o assistente de cada um é outro: o de sempre é o antigo, sem cota nem
 * plano. Com uma chave só, ligar para o beta ligaria também o antigo para quem
 * está fora dele.
 */
const AI_ACCESS_KEY = 'ai_access_enabled';
const AI_ACCESS_BETA_KEY = 'ai_access_enabled_beta';

/** Esta API é a do beta? O mesmo critério do BetaChannelService. */
const isBetaApi = () => process.env.BETA_CHANNEL === 'true';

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

    if (!setting?.value || typeof setting.value !== 'object') {
      return { enabled: true, scope };
    }

    const value = setting.value as unknown as Partial<AiAccessConfigState>;
    return { enabled: value.enabled !== false, scope };
  }

  async isAiAccessEnabled() {
    const config = await this.getAiAccessConfig();
    return config.enabled;
  }

  async updateAiAccessConfig(enabled: boolean) {
    const beta = isBetaApi();
    const key = beta ? AI_ACCESS_BETA_KEY : AI_ACCESS_KEY;
    await this.prisma.systemSetting.upsert({
      where: { key },
      update: { value: { enabled } },
      create: { key, value: { enabled } },
    });

    this.logger.log(
      `Acesso ${beta ? 'do beta' : 'global'} ao Assistente IA ${enabled ? 'ativado' : 'desativado'}.`,
    );
    return { enabled, scope: beta ? 'beta' : 'all' };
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

  async updateAsaasConfig(
    data: AsaasConfigState,
    password?: string,
    userId?: string,
  ) {
    if (!password || !userId) {
      throw new UnauthorizedException('Senha do administrador é obrigatória.');
    }

    const adminUser = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!adminUser) {
      throw new UnauthorizedException('Usuário administrador não encontrado.');
    }

    const isPasswordValid = await argon2.verify(adminUser.password, password);

    if (!isPasswordValid) {
      throw new UnauthorizedException('Senha do administrador incorreta.');
    }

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
