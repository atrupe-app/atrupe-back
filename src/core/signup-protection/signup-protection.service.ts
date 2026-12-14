import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'src/config/prisma/prisma.service';
import { classifyEmail, domainIn, emailDomain } from './email-domains';
import { phoneDigits } from './automation';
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
   * O e-mail do cadastro: o pessoal (Gmail, Hotmail, Outlook...) abre o teste
   * normalmente; a caixa temporária, não, enquanto a regra estiver ligada
   * (decisão de 12/12/2026: muita empresa pequena só tem o e-mail pessoal). O
   * endereço liberado pelo suporte e os domínios isentos sempre passam.
   */
  async assertEmailAllowed(email: string): Promise<void> {
    const settings = await this.settings();
    if (this.isAllowedEmail(email, settings)) return;
    if (this.isExempt(email, settings)) return;

    const kind = classifyEmail(email);
    if (kind === 'INVALID') {
      throw new BadRequestException({
        code: 'EMAIL_INVALID',
        message: 'Informe um e-mail válido.',
      });
    }
    // A chave do Super Admin (corporateEmailRequired, o nome antigo) passa a
    // barrar só os e-mails temporários
    if (kind === 'DISPOSABLE' && settings.corporateEmailRequired) {
      throw new BadRequestException({
        code: 'EMAIL_DISPOSABLE',
        message:
          'E-mails temporários não abrem o teste gratuito. Use um e-mail que você acesse sempre.',
      });
    }
  }

  /**
   * Lista negra (seguranca.md, SEG-4, 14/12/2026): o e-mail ou o celular de
   * uma empresa que o Super Admin pôs na lista não abre outro teste. Compara
   * com o cadastro daquela empresa e com os usuários dela. A mensagem não diz
   * o motivo: quem está na lista não precisa saber o que o denunciou.
   */
  async assertNotBlacklisted(
    email: string,
    phone?: string | null,
  ): Promise<void> {
    const listed = await this.prisma.accessBlacklist.findMany({
      where: { removedAt: null },
      select: { companyId: true },
    });
    if (!listed.length) return;
    const companyIds = Array.from(new Set(listed.map((row) => row.companyId)));
    const address = email.trim().toLowerCase();
    const digits = phoneDigits(phone);

    const [signup, employee] = await Promise.all([
      this.prisma.trialSignup.findFirst({
        where: {
          companyId: { in: companyIds },
          OR: [
            { email: address },
            ...(digits ? [{ phoneDigits: digits }] : []),
          ],
        },
        select: { id: true },
      }),
      this.prisma.employee.findFirst({
        where: {
          companyId: { in: companyIds },
          user: { email: { equals: address, mode: 'insensitive' } },
        },
        select: { id: true },
      }),
    ]);
    if (signup || employee) {
      throw new BadRequestException({
        code: 'SIGNUP_REFUSED',
        message:
          'Não foi possível abrir o teste com estes dados. Fale com o suporte do Atrupe.',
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
