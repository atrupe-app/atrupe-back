import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/config/prisma/prisma.service';
import { classifyEmail, domainIn, emailDomain } from './email-domains';
import {
  normalizeSettings,
  SIGNUP_PROTECTION_SETTING_KEY,
  SignupProtectionSettings,
} from './signup-protection.settings';
import {
  TRIAL_TERMS_HTML,
  TRIAL_TERMS_SHA256,
  TRIAL_TERMS_TITLE,
  TRIAL_TERMS_VERSION,
} from './trial-terms';

/** Por quanto tempo as regras lidas do banco dispensam nova consulta. */
const SETTINGS_TTL_MS = 15_000;

export interface TrialTerms {
  version: number;
  title: string;
  html: string;
  sha256: string;
}

/**
 * As regras do cadastro de teste: o e-mail que abre um teste, os Termos de
 * Uso que a pessoa aceita e os ajustes que o Super Admin muda sem deploy.
 */
@Injectable()
export class SignupProtectionService {
  private cached: { value: SignupProtectionSettings; at: number } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async settings(): Promise<SignupProtectionSettings> {
    if (this.cached && Date.now() - this.cached.at < SETTINGS_TTL_MS) {
      return this.cached.value;
    }
    const row = await this.prisma.systemSetting.findUnique({
      where: { key: SIGNUP_PROTECTION_SETTING_KEY },
    });
    const value = normalizeSettings(row?.value);
    this.cached = { value, at: Date.now() };
    return value;
  }

  async updateSettings(input: unknown): Promise<SignupProtectionSettings> {
    const value = normalizeSettings(input);
    await this.prisma.systemSetting.upsert({
      where: { key: SIGNUP_PROTECTION_SETTING_KEY },
      update: { value: value as unknown as Prisma.InputJsonValue },
      create: {
        key: SIGNUP_PROTECTION_SETTING_KEY,
        value: value as unknown as Prisma.InputJsonValue,
      },
    });
    this.cached = { value, at: Date.now() };
    return value;
  }

  /** O endereço é da Atrupe ou do teste automático: nunca é analisado. */
  isExempt(email: string, settings: SignupProtectionSettings): boolean {
    const domain = emailDomain(email);
    return !!domain && domainIn(domain, settings.exemptEmailDomains);
  }

  /** O suporte liberou este endereço (e-mail pessoal de uma empresa real). */
  isAllowedEmail(email: string, settings: SignupProtectionSettings): boolean {
    return settings.allowedEmails.includes(email.trim().toLowerCase());
  }

  /**
   * O teste gratuito pede o e-mail da empresa: recusa os provedores
   * gratuitos e as caixas temporárias, salvo o endereço liberado pelo suporte.
   */
  async assertEmailAllowed(email: string): Promise<void> {
    const settings = await this.settings();
    if (!settings.corporateEmailRequired) return;
    if (this.isAllowedEmail(email, settings)) return;
    if (this.isExempt(email, settings)) return;

    const kind = classifyEmail(email);
    if (kind === 'INVALID') {
      throw new BadRequestException({
        code: 'EMAIL_INVALID',
        message: 'Informe um e-mail válido.',
      });
    }
    if (kind === 'FREE' || kind === 'DISPOSABLE') {
      throw new BadRequestException({
        code: 'EMAIL_NOT_CORPORATE',
        message:
          kind === 'FREE'
            ? 'Use o e-mail da sua empresa, como nome@suaempresa.com.br. E-mails pessoais (Gmail, Hotmail, Outlook e parecidos) não abrem o teste gratuito. Se a sua empresa não tem e-mail próprio, fale com o suporte.'
            : 'E-mails temporários não abrem o teste gratuito. Use o e-mail da sua empresa.',
      });
    }
  }

  terms(): TrialTerms {
    return {
      version: TRIAL_TERMS_VERSION,
      title: TRIAL_TERMS_TITLE,
      html: TRIAL_TERMS_HTML,
      sha256: TRIAL_TERMS_SHA256,
    };
  }

  /** Sem o aceite da versão vigente, a conta não é criada. */
  assertTermsAccepted(accepted: unknown, version: unknown): TrialTerms {
    const terms = this.terms();
    if (accepted !== true) {
      throw new BadRequestException({
        code: 'TERMS_NOT_ACCEPTED',
        message: 'Para começar o teste, aceite os Termos de Uso.',
      });
    }
    if (Number(version) !== terms.version) {
      throw new ConflictException({
        code: 'TERMS_OUTDATED',
        message:
          'Os Termos de Uso mudaram. Recarregue a página, leia e aceite a versão nova.',
      });
    }
    return terms;
  }
}
