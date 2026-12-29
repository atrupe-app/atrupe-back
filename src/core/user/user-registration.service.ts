import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from 'nestjs-prisma';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/library';
import {
  CreateMailVerificationDto,
  CreateUserByEmployeeDto,
  CreateUserDto,
} from './dto/create.dto';
import * as argon2 from 'argon2';
import { CacheService } from 'src/svc/cache/cache.service';
import { PlugService } from 'src/svc/plug/plug.service';
import { randomBytes, randomInt, randomUUID } from 'crypto';
import { MailerService } from '@nestjs-modules/mailer';
import { CompanyService } from '../company/company.service';
import { CreateCompanyDto } from '../company/dto/create-company.dto';
import { EmployeeHistoryService } from '../employee/history/history.service';
import { isDeclaredTestEnv } from 'src/shared/utils/app-env';
import { BetaChannelService } from '../auth/beta-channel.service';
import {
  mailOriginData,
  originFromLegacyParams,
  originOfVerification,
  sanitizeOriginPair,
  saveCompanyOrigin,
} from './signup-origin';
import { SignupProtectionService } from '../signup-protection/signup-protection.service';
import {
  AccountReviewService,
  RequestMeta,
} from '../signup-protection/account-review.service';

/** A conta do provedor que abre o cadastro, já conferida. */
export interface ProviderSignupIdentity {
  provider: 'GOOGLE' | 'MICROSOFT';
  subject: string;
  email: string;
}

@Injectable()
export class UserRegistrationService {
  private readonly logger = new Logger(UserRegistrationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
    private readonly plug: PlugService,
    private readonly companyService: CompanyService,
    private readonly mailerService: MailerService,
    private readonly employeeHistoryService: EmployeeHistoryService,
    private readonly protection: SignupProtectionService,
    private readonly accountReview: AccountReviewService,
    private readonly betaChannel: BetaChannelService,
  ) {}

  async sendEmailValidation(
    email: string,
    name?: string,
    companyName?: string,
    phone?: string,
    origin?: unknown,
  ) {
    // Normalizar email para evitar problemas de case e espaços
    email = email.toLowerCase().trim();
    // A origem do cadastro (cookies do site), já conferida. Sem origem
    // aproveitável, nada é gravado e o que já estava guardado continua.
    const originPair = sanitizeOriginPair(origin);
    const originData = originPair ? mailOriginData(originPair) : {};
    // O teste gratuito pede o e-mail da empresa. Conferido aqui, e não só no
    // primeiro passo: o reenvio do código também abre a verificação.
    await this.protection.assertEmailAllowed(email);
    await this.protection.assertNotBlacklisted(email, phone);
    const existToken = await this.prisma.mailVerification.findFirst({
      where: {
        email,
        expiresAt: {
          gte: new Date(),
        },
      },
    });
    if (existToken) {
      if (originPair) {
        await this.prisma.mailVerification
          .update({ where: { id: existToken.id }, data: originData })
          .catch((error) =>
            this.logger.warn(`Origem do cadastro não gravada: ${error}`),
          );
      }
      const now = new Date();
      const timeUntilExpiry = Math.ceil(
        (existToken.expiresAt.getTime() - now.getTime()) / 1000,
      );
      const response: Record<string, any> = {
        message: 'Email já possui um token de validação.',
        canResendIn: timeUntilExpiry,
      };
      // Só em ambiente de teste declarado. Antes também em produção para
      // todo e-mail @atrupe-test.com: quem cadastrasse um desses pulava a
      // verificação do e-mail
      if (isDeclaredTestEnv()) {
        response.devToken = existToken.token;
      }
      return response;
    }
    let token: string;
    let isUnique: any;
    do {
      // randomInt(min, max) é exclusivo no limite superior, então 10000 para incluir 9999
      token = randomInt(1000, 10000).toString();
      // Verificar unicidade apenas entre tokens ativos (não expirados) para evitar loop infinito
      isUnique = await this.prisma.mailVerification.findFirst({
        where: {
          token,
          expiresAt: { gte: new Date() },
        },
      });
    } while (isUnique);

    const resetPasswordExpires = new Date();
    resetPasswordExpires.setMinutes(resetPasswordExpires.getMinutes() + 10);

    await this.prisma.mailVerification.upsert({
      where: { email },
      create: {
        email,
        token,
        expiresAt: resetPasswordExpires,
        verified: false,
        name,
        companyName,
        phone,
        ...originData,
      },
      update: {
        token,
        expiresAt: resetPasswordExpires,
        verified: false,
        name,
        companyName,
        phone,
        ...originData,
      },
    });

    await this.mailerService
      .sendMail({
        to: email,
        subject: 'Validação de E-mail',
        template: 'email-validation',
        context: { token },
      })
      .catch((err) => {
        this.logger.error('Falha ao enviar email de validação:', err);
      });

    const response: Record<string, any> = {
      message: 'Email de validação enviado com sucesso.',
    };

    if (isDeclaredTestEnv()) {
      response.devToken = token;
    }

    return response;
  }

  async verifyEmail(body: { email: string; token: string }) {
    // Normalizar email para evitar falhas por diferença de case ou espaços
    const normalizedEmail = body.email.toLowerCase().trim();
    const user = await this.prisma.mailVerification.findFirst({
      where: {
        email: normalizedEmail,
        token: body.token,
        expiresAt: {
          gte: new Date(),
        },
      },
    });

    if (!user) {
      throw new BadRequestException('Token inválido ou expirado.');
    }

    await this.prisma.mailVerification.update({
      where: { email: user.email },
      data: {
        verified: true,
        token: null,
        expiresAt: null,
      },
    });

    return { message: 'Email verificado com sucesso.' };
  }

  /** O fim do cadastro por e-mail: o código já foi conferido, e vem a senha. */
  async createPassword(createUserDto: CreateUserDto, meta: RequestMeta = {}) {
    return this.openAccount(createUserDto, meta);
  }

  /**
   * O cadastro pelo Google ou pela Microsoft (17/12/2026): a mesma conta do
   * cadastro por e-mail, sem o código e sem a senha. O e-mail já foi conferido
   * pelo provedor (quem chama conferiu o comprovante), e a conta nasce com
   * uma senha aleatória que ninguém conhece, até a pessoa criar a dela pelo
   * "Esqueci minha senha".
   */
  async createFromProvider(
    data: Omit<CreateUserDto, 'password'> & { origin?: unknown },
    identity: ProviderSignupIdentity,
    meta: RequestMeta = {},
  ) {
    const { origin, ...account } = data;
    return this.openAccount(
      { ...account, email: identity.email, password: '' },
      meta,
      identity,
      origin,
    );
  }

  private async openAccount(
    createUserDto: CreateUserDto,
    meta: RequestMeta,
    identity?: ProviderSignupIdentity,
    providerOrigin?: unknown,
  ) {
    // Normalizar email
    createUserDto.email = createUserDto.email.toLowerCase().trim();
    // Sem o aceite dos Termos de Uso do teste (a versão vigente) e sem o
    // e-mail da empresa, a conta não é criada.
    const terms = this.protection.assertTermsAccepted(
      createUserDto.termsAccepted,
      createUserDto.termsVersion,
    );
    await this.protection.assertEmailAllowed(createUserDto.email);
    await this.protection.assertNotBlacklisted(
      createUserDto.email,
      createUserDto.mobile,
    );
    // Pelo provedor não há cadastro incompleto: o e-mail já vem conferido e a
    // origem chega junto com os dados da empresa.
    const isVerified = identity
      ? null
      : await this.prisma.mailVerification.findFirst({
          where: { email: createUserDto.email, verified: true },
        });
    if (!identity && !isVerified) {
      throw new BadRequestException('Email não verificado.');
    }

    let createdCompanyId: string | null = null;
    let createdUserId: string | null = null;
    let createdCustomerId: string | null = null;

    // Identificador único da conversão de cadastro (§5.2). Gerado no backend,
    // gravado contra o usuário e retornado ao frontend para uso no OpenAI Pixel
    // e reutilização futura pela Conversions API (dedup navegador/servidor).
    const signupEventId = randomUUID();

    try {
      const hashedPassword = await argon2.hash(
        identity
          ? randomBytes(32).toString('base64url')
          : createUserDto.password,
      );

      const { user, customer } = await this.prisma.$transaction(async (tx) => {
        const newUser = await tx.user.create({
          data: {
            name: createUserDto.name,
            email: createUserDto.email,
            password: hashedPassword,
            phone: createUserDto.mobile,
            signupEventId,
            signupOppref: createUserDto.oppref ?? null,
            signupUtm: createUserDto.utm ?? Prisma.JsonNull,
            signupGclid: createUserDto.gclid ?? null,
            ...(identity
              ? {
                  passwordSetAt: null,
                  identities: {
                    create: {
                      provider: identity.provider,
                      subject: identity.subject,
                      email: identity.email,
                      lastLoginAt: new Date(),
                    },
                  },
                }
              : {}),
          },
        });

        const trialPlan = await tx.plan.findFirst({
          where: { planType: 'TRIAL' },
          include: {
            planLimits: {
              include: { limit: true },
            },
          },
        });

        let newCustomer = null;

        if (trialPlan) {
          const trialDaysLimit = trialPlan.planLimits.find(
            (pl) => pl.limit.key === 'trial_days',
          );
          const trialDays = trialDaysLimit?.value || 7;

          newCustomer = await tx.customer.create({
            data: {
              name: createUserDto.name,
              email: createUserDto.email,
              document: `temp_${newUser.id}`,
              asaasCustomerId: `trial_${newUser.id}`,
              companyId: null,
            },
          });

          await tx.user.update({
            where: { id: newUser.id },
            data: { customerId: newCustomer.id },
          });

          const trialEndDate = new Date();
          trialEndDate.setDate(trialEndDate.getDate() + trialDays);

          await tx.subscription.create({
            data: {
              customerId: newCustomer.id,
              planId: trialPlan.id,
              companyId: null,
              asaasSubscriptionId: `trial_sub_${newUser.id}`,
              nextDueDate: trialEndDate,
              value: 0,
            },
          });

          this.logger.log(
            `Plano TRIAL criado para usuário ${newUser.email} - válido até ${trialEndDate.toISOString()} (${trialDays} dias)`,
          );
        } else {
          this.logger.warn(
            'Plano TRIAL não encontrado - subscription não criada',
          );
        }

        return { user: newUser, customer: newCustomer };
      });
      createdUserId = user.id;
      createdCustomerId = customer?.id ?? null;

      const createCompany: CreateCompanyDto = {
        general: {
          phone: createUserDto.mobile,
          name: createUserDto.company,
          legalName: createUserDto.company,
          cnpj: '',
          email: createUserDto.email,
          siteUrl: '',
          municipalRegistration: '',
          mobile: createUserDto.mobile,
        },
        address: {
          street: '',
          number: '',
          neighborhood: '',
          city: '',
          state: '',
          zipcode: '',
        },
      };

      const company = await this.companyService.createMainCompany(
        createUserDto.email,
        createCompany,
      );
      createdCompanyId = company.id;
      this.logger.log('Company created successfully');

      // A origem do cadastro passa do cadastro incompleto para a conta. Sem
      // ela (tela antiga), valem os parâmetros do próprio link do cadastro.
      await saveCompanyOrigin(
        this.prisma,
        company.id,
        originOfVerification(isVerified) ??
          sanitizeOriginPair(providerOrigin) ??
          originFromLegacyParams(createUserDto),
      ).catch((error) =>
        this.logger.warn(`Origem do cadastro não gravada: ${error}`),
      );

      if (customer) {
        await this.prisma.customer.update({
          where: { id: customer.id },
          data: { companyId: company.id },
        });
        await this.prisma.subscription.updateMany({
          where: { customerId: customer.id, companyId: null },
          data: { companyId: company.id },
        });
      }

      // O CPF não é pedido no cadastro: vem na contratação, do representante
      // legal ou do próprio contratante pessoa física.
      await this.companyService.createFirstAccess(
        createUserDto.email,
        company.id,
      );
      this.logger.log('First access configured successfully');

      // O aceite dos Termos de Uso do teste e os sinais do cadastro. Na
      // suspeita, a conta já nasce bloqueada e a tela leva ao suporte.
      const review = await this.accountReview.recordSignup({
        userId: user.id,
        companyId: company.id,
        email: createUserDto.email,
        phone: createUserDto.mobile,
        ip: meta.ip,
        userAgent: meta.userAgent,
        automation:
          meta.automation === true || createUserDto.automation === true,
        termsVersion: terms.version,
        termsSha256: terms.sha256,
      });

      await this.prisma.mailVerification.deleteMany({
        where: { email: createUserDto.email },
      });

      // A conta nova começa no beta (09/12/2026), e o aceite dos Termos do
      // teste, conferido acima, cobre a entrada. Fica de fora a conta que
      // nasceu em análise, e nada entra enquanto o beta não estiver aberto.
      // É o último passo, porque uma falha depois disto apagaria a empresa e
      // deixaria a entrada dela na lista.
      const beta =
        !review.underReview && this.betaChannel.isBetaOpen()
          ? await this.enterBeta(company.id, user.id)
          : false;

      return {
        message: 'Usuário criado com sucesso com plano TRIAL.',
        userId: user.id,
        eventId: signupEventId,
        underReview: review.underReview,
        beta,
      };
    } catch (error) {
      this.logger.error('Erro ao criar usuário:', error);

      // Desfaz tudo o que o cadastro criou, não só a empresa: um usuário que
      // sobra sem empresa trava o e-mail — a próxima tentativa cai em "E-mail
      // já cadastrado" e a pessoa só consegue seguir com outro endereço.
      if (createdCompanyId) {
        await this.prisma.company
          .delete({ where: { id: createdCompanyId } })
          .catch(() => {});
      }
      if (createdUserId) {
        await this.discardSignup(createdUserId, createdCustomerId);
      }

      if (error instanceof PrismaClientKnownRequestError) {
        if (error.code === 'P2002') {
          throw new ConflictException('E-mail já cadastrado.');
        }
      }
      throw error;
    }
  }

  /**
   * Põe a empresa recém-criada no beta. Uma falha aqui não desfaz o cadastro.
   * A conta fica no endereço de sempre e entra no beta pelo aceite da caixa da
   * novidade, que ela recebe por estar fora dele.
   */
  private async enterBeta(companyId: string, userId: string) {
    try {
      const status = await this.betaChannel.setCompany(companyId, true, userId);
      return status.enabled;
    } catch (error) {
      this.logger.warn(
        `RECONCILIAR: a conta nova ${companyId} não entrou no beta no cadastro e segue no endereço de sempre: ${error?.message}`,
      );
      return false;
    }
  }

  /**
   * Apaga o usuário, a assinatura de teste e o cliente de um cadastro que não
   * chegou ao fim. Nessa ordem: o usuário aponta para o cliente, e a
   * assinatura também.
   */
  private async discardSignup(userId: string, customerId: string | null) {
    try {
      await this.prisma.user.delete({ where: { id: userId } });
      if (customerId) {
        await this.prisma.subscription.deleteMany({ where: { customerId } });
        await this.prisma.customer.delete({ where: { id: customerId } });
      }
    } catch (error) {
      this.logger.error(
        `RECONCILIAR: cadastro incompleto do usuário ${userId} não foi desfeito; o e-mail fica preso até a limpeza manual: ${error?.message}`,
      );
    }
  }

  async create(createUserDto: CreateMailVerificationDto): Promise<any> {
    // Normalizar email para garantir consistência
    createUserDto.email = createUserDto.email.toLowerCase().trim();
    try {
      const user = await this.prisma.user.findFirst({
        where: { email: createUserDto.email },
      });
      if (user) {
        throw new ConflictException('E-mail já cadastrado.');
      }

      const customer = await this.prisma.customer.findFirst({
        where: { email: createUserDto.email },
      });
      if (customer) {
        throw new ConflictException('E-mail já cadastrado.');
      }

      return await this.sendEmailValidation(
        createUserDto.email,
        createUserDto.name,
        createUserDto.companyName,
        createUserDto.phone,
        createUserDto.origin,
      );
    } catch (error) {
      console.error(error);
      if (error instanceof PrismaClientKnownRequestError) {
        if (error.code === 'P2002') {
          throw new ConflictException('E-mail já cadastrado.');
        }
      }
      throw error;
    }
  }

  async createUserForEmployee(
    createUserDto: CreateUserByEmployeeDto,
    createdByUserId?: string,
    createdByUserName?: string,
  ): Promise<any> {
    try {
      const hashedPassword = await argon2.hash(createUserDto.password);
      const data: Prisma.UserCreateInput = {
        name: createUserDto.name,
        email: createUserDto.email,
        password: hashedPassword,
      };

      if (createUserDto.employeeId) {
        // O colaborador precisa ser da empresa de quem cria o acesso. Antes,
        // o id de um colaborador de outra empresa ligava o login novo a ele,
        // e o login entrava na outra empresa com o cargo dele.
        if (!createUserDto.company) {
          throw new BadRequestException('Empresa não informada.');
        }
        const employee = await this.prisma.employee.findFirst({
          where: {
            id: createUserDto.employeeId,
            companyId: createUserDto.company,
          },
          select: { id: true },
        });

        if (!employee) {
          throw new NotFoundException('Colaborador não encontrado.');
        }

        data.employee = {
          connect: { id: employee.id },
        };
      }

      const user = await this.prisma.user.create({
        data: data,
      });

      if (createUserDto.employeeId && createdByUserId) {
        await this.employeeHistoryService.createEmployeeHistory({
          employeeId: createUserDto.employeeId,
          action: 'CREATE_USER',
          description: `Usuário criado: ${user.email} (${user.name})`,
          metadata: {
            userId: user.id,
            userEmail: user.email,
            userName: user.name,
          },
          createdBy: createdByUserId,
          createdByName: createdByUserName,
        });
      }

      return user;
    } catch (error) {
      console.error(error);
      if (error instanceof PrismaClientKnownRequestError) {
        if (error.code === 'P2002') {
          throw new ConflictException(
            'O endereço de e-mail informado já está atribuído a outro usuário',
          );
        }
      }
      throw error;
    }
  }
}
