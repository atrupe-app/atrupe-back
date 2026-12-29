import {
  Injectable,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { SECTORS_WITH_BASE_PRODUCTS } from 'src/seeds/company-base-products';
import { CreateCompanyDto } from './dto/create-company.dto';
import { UpdateCompanyDto } from './dto/update-company.dto';
import { companyThemeData } from './company-theme';
import { BusinessLinesDto } from './dto/business-lines.dto';
import { PlugService } from '../../svc/plug/plug.service';
import {
  ClientKind,
  PaymentConditionCostType,
  Prisma,
  ReasonType,
  RecurringType,
  SectorNature,
} from '@prisma/client';
import { PrismaService } from 'src/config/prisma/prisma.service';
import { BaseFilterDTO } from 'src/shared/dto/filter.dto';
import { BASE_ROLES } from 'src/seeds/roles-base';
import { BASE_PAYMENT_CONDITIONS } from 'src/seeds/payment-conditions-base';
import { BASE_NATURES } from 'src/seeds/natures-base';
import { BASE_SCHEDULED_EXPENSES } from 'src/seeds/scheduled-expenses-base';
import {
  BASE_REASONS,
  BASE_QUOTATION_TAGS,
} from 'src/seeds/reasons-status-base';
import { BASE_SECTORS } from 'src/seeds/sectors-base';
import { BASE_CFOPS } from 'src/seeds/cfop-base';
import { BASE_OPERATION_NATURES } from 'src/seeds/operation-nature-base';
import { CreatePayrollSetupDto } from '../financial/salaries/dto/create-payroll-setup.dto';
import { Logger } from '@nestjs/common';
import { CompanySeedsService } from './company-seeds.service';
import { CompanyHistoryService } from './company-history.service';
import { parsePfxCertificate } from '../fiscal/utils/certificate-parser';
import { EncryptionService } from '../../shared/services/encryption.service';
import { FiscalRolloutPolicyService } from '../fiscal/shared/fiscal-rollout-policy.service';
import { FiscalCredentialResolverService } from '../fiscal/shared/fiscal-credential-resolver.service';
import { FiscalAuditService } from '../fiscal/shared/fiscal-audit.service';
import { InvoicyCompanyRegistrationService } from '../fiscal/invoicy/invoicy-company-registration.service';
import {
  ActorType,
  FiscalConfigAction,
  FiscalEnvironment,
} from '@prisma/client';
import * as crypto from 'crypto';
import { setupFromTemplate } from '../financial/salaries/payroll-math';

export type CompanyWithFiscalRelations = Prisma.CompanyGetPayload<{
  include: {
    environmentCredentials: true;
    DigitalCertificate: true;
    address?: true;
  };
}>;

const BUSINESS_LINES_SELECT = {
  worksWithQuickPrint: true,
  worksWithOffset: true,
  worksWithRental: true,
  printBleedMm: true,
  printSetupSheets: true,
} as const;

@Injectable()
export class CompanyService {
  private readonly logger = new Logger(CompanyService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly plugService: PlugService,
    private readonly companySeedsService: CompanySeedsService,
    private readonly companyHistoryService: CompanyHistoryService,
    private readonly encryptionService: EncryptionService,
    private readonly fiscalRolloutPolicy: FiscalRolloutPolicyService,
    private readonly fiscalCredentialResolver: FiscalCredentialResolverService,
    private readonly fiscalAuditService: FiscalAuditService,
    private readonly invoicyCompanyRegistration: InvoicyCompanyRegistrationService,
  ) {}
  async createFirstAccess(email: string, companyId: string) {
    try {
      this.logger.log(`Starting createFirstAccess process for email: ${email}`);

      return await this.prisma.$transaction(
        async (tx) => {
          try {
            this.logger.log(`Finding user with email: ${email}`);
            const user = await tx.user.findFirst({
              where: {
                email: email,
              },
            });

            if (!user) {
              console.error(`User not found for email: ${email}`);
              throw new Error('User not found');
            }
            this.logger.log(`User found: ${user.id}`);

            // Quem cria a conta é o titular: responde por ela perante a
            // Atrupe, e só uma transferência de titularidade o muda.
            await tx.company.updateMany({
              where: { id: companyId, ownerUserId: null },
              data: { ownerUserId: user.id },
            });

            // O primeiro período de titularidade nasce com a conta: sem ele,
            // a primeira transferência não teria o que fechar, e o histórico
            // começaria pelo segundo titular.
            const openPeriod = await tx.ownershipPeriod.findFirst({
              where: { companyId, endedAt: null },
              select: { id: true },
            });
            if (!openPeriod) {
              const company = await tx.company.findUnique({
                where: { id: companyId },
                select: {
                  name: true,
                  legalName: true,
                  cnpj: true,
                  ownerUserId: true,
                },
              });
              if (company?.ownerUserId === user.id) {
                await tx.ownershipPeriod.create({
                  data: {
                    companyId,
                    userId: user.id,
                    holderName: company.legalName || company.name,
                    document: company.cnpj,
                    email: user.email,
                    startedAt: new Date(),
                  },
                });
              }
            }

            this.logger.log('Finding administration sector');
            const sector = await tx.companySector.findFirst({
              where: {
                name: 'Administração',
                companyId: companyId,
              },
            });

            if (!sector) {
              console.error(
                `Administration sector not found for company: ${companyId}`,
              );
              throw new Error('Sector not found');
            }
            this.logger.log(`Administration sector found: ${sector.id}`);

            this.logger.log('Creating administrator role');
            const role = await tx.role.create({
              data: {
                name: 'Admin',
                companyId: companyId,
                isAdmin: true,
                sectorId: sector.id,
              },
            });
            this.logger.log(`Administrator role created: ${role.id}`);

            this.logger.log('Creating seller profile for administrator...');
            const sellerProfile = await tx.sellerProfile.create({
              data: {
                name: 'Admin',
                companyId: companyId,
                commission: 0,
                maxDiscount: 100,
                minValue: 0,
                canApprovePreRegistration: true,
                canCancelSale: true,
              },
            });
            this.logger.log(
              `Administrator seller profile created: ${sellerProfile.id}`,
            );

            this.logger.log('Creating employee record...');
            const employee = await tx.employee.create({
              data: {
                name: user.name,
                companyId: companyId,
                roleId: role.id,
                userId: user.id,
                sectorId: sector.id,
                sellerProfileId: sellerProfile.id,
              },
            });
            this.logger.log('Employee record created successfully');

            // Aplicar templates de salário ao colaborador admin
            this.logger.log('Applying salary templates to admin employee...');
            const templates = await tx.payrollTemplate.findMany({
              where: { companyId: companyId },
            });

            if (templates.length > 0) {
              await Promise.all(
                templates.map(async (template) => {
                  await tx.payrollSetup.create({
                    data: {
                      ...setupFromTemplate(template),
                      company: {
                        connect: { id: companyId },
                      },
                      employee: {
                        connect: { id: employee.id },
                      },
                      payrollTemplate: {
                        connect: { id: template.id },
                      },
                    },
                  });
                }),
              );
              this.logger.log(
                `Applied ${templates.length} salary templates to admin employee`,
              );
            }

            this.logger.log('createFirstAccess process completed successfully');
            return 'success';
          } catch (error) {
            console.error('Error in transaction:', error);
            throw error;
          }
        },
        {
          timeout: 30000,
        },
      );
    } catch (error) {
      console.error('Error in createFirstAccess:', error);
      throw error;
    }
  }

  async createMainCompany(email: string, createCompanyDto: CreateCompanyDto) {
    try {
      const { general, address, personalization, socialNetworks, fiscal } =
        createCompanyDto;

      const company = await this.prisma.$transaction(async (tx) => {
        const company = await tx.company.create({
          data: {
            name: general.name,
            legalName: general.legalName,
            cnpj: general.cnpj.replace(/\D/g, ''),
            email: general.email,
            phone: general.phone,
            mobile: general.mobile,
            municipalRegistration: general.municipalRegistration,
            stateRegistration: general.stateRegistration,
            siteUrl: general.siteUrl,
            // Personalization fields
            logoUrl: personalization?.logoUrl,
            favIconUrl: personalization?.favIconUrl,
            logoDarkUrl: personalization?.logoDarkUrl,
            headerImageUrl: personalization?.headerImageUrl,
            theme: companyThemeData(personalization?.theme),
            textBeforeItems: 'Segue abaixo conforme sua solicitação:',
            textAfterItems:
              '1) Crédito e condição de pagamento sujeito à aprovação;\n2) Impressos c/ alta exigência colorimétrica exige-se prova de cor;\n3) Não nos responsabilizamos por características e especificações dos projetos gráficos fornecidos pelo cliente;\n4) Prazo de entrega são previsões que poderão se alterar e modificar de acordo com o andamento do processo produtivo;\n5) Não aceitamos cancelamentos de pedidos após iniciado o processo de produção;',
            // Social networks fields
            instagram: socialNetworks?.instagram,
            facebook: socialNetworks?.facebook,
            linkedin: socialNetworks?.linkedin,
            // Fiscal fields
            cnae: fiscal?.cnae,
            partnerKey: fiscal?.partnerKey,
            accessKey: this.fiscalRolloutPolicy.shouldWriteToLegacy()
              ? fiscal?.accessKey
              : null,
            // Create related address
            address: address
              ? {
                  create: {
                    street: address.street,
                    number: address.number,
                    complement: address.complement,
                    neighborhood: address.neighborhood,
                    city: address.city,
                    state: address.state,
                    zipcode: address.zipcode,
                    ownerType: 'COMPANY',
                  },
                }
              : undefined,
          },
          include: {
            address: true,
            DigitalCertificate: true,
            environmentCredentials: true,
          },
        });
        return company;
      });

      await this.postCreateUpdateFiscalSecrets(company.id, fiscal);
      await this.createDefaultItems(email, company.id);
      this.logger.log('Default items created successfully');

      const finalCompany = await this.prisma.company.findUnique({
        where: { id: company.id },
        include: {
          address: true,
          DigitalCertificate: true,
          environmentCredentials: true,
        },
      });

      return this.formatCompany(finalCompany!);
    } catch (e) {
      console.error(e);
      throw e;
    }
  }

  private defaultItemsConfig = [
    // 1. Setores (base para categorias e produtos)
    {
      name: 'sectors',
      logMessage: 'Creating Default sectors...',
      createMethod: (companyId: string) => this.createDefaultSectors(companyId),
      checkMethod: async (companyId: string) => {
        const existing = await this.prisma.companySector.findMany({
          where: { companyId },
        });
        return existing.length > 0;
      },
    },
    // 2. Unidades de medida (independente)
    {
      name: 'units',
      logMessage: 'Creating Units of measure...',
      createMethod: (companyId: string) => this.createDefaultUnits(companyId),
      checkMethod: async (companyId: string) => {
        const company = await this.prisma.company.findUnique({
          where: { id: companyId },
        });
        return company?.unitDefaults !== null;
      },
    },
    // 3. Séries de venda (independente)
    {
      name: 'sale-series',
      logMessage: 'Creating Sale series...',
      createMethod: (companyId: string) =>
        this.createDefaultSaleSeries(companyId),
      checkMethod: async (companyId: string) => {
        const existing = await this.prisma.saleSeries.findMany({
          where: { companyId },
        });
        return existing.length > 0;
      },
    },
    // 4. Condições de pagamento (depende de métodos de pagamento)
    {
      name: 'payment-conditions',
      logMessage: 'Creating Payment conditions...',
      createMethod: (companyId: string) =>
        this.applyBasePaymentConditionsToCompany(companyId),
      checkMethod: async (companyId: string) => {
        const existing = await this.prisma.paymentCondition.findMany({
          where: { companyId },
        });
        return existing.length > 0;
      },
    },
    // 5. Caixa (depende de condições de pagamento)
    {
      name: 'cashbox',
      logMessage: 'Creating Cashbox...',
      createMethod: (companyId: string) =>
        this.applyBaseCashboxToCompany(companyId),
      checkMethod: async (companyId: string) => {
        const existing = await this.prisma.bankAccount.findFirst({
          where: { companyId, name: 'Caixa Empresa' },
        });
        return existing !== null;
      },
    },
    // 6. Naturezas (independente)
    {
      name: 'natures',
      logMessage: 'Creating Base natures...',
      createMethod: (companyId: string) =>
        this.applyBaseNaturesToCompany(companyId),
      checkMethod: async (companyId: string) => {
        const existing = await this.prisma.nature.findMany({
          where: { companyId },
        });
        return existing.length > 0;
      },
    },
    // 7. Roles/Cargos (depende de setores)
    {
      name: 'roles',
      logMessage: 'Creating Base roles...',
      createMethod: (companyId: string) =>
        this.applyBaseRolesToCompany(companyId),
      checkMethod: async (companyId: string) => {
        const existing = await this.prisma.role.findMany({
          where: { companyId, name: { not: 'Admin' } },
        });
        return existing.length > 0;
      },
    },
    // 10. Categorias de cliente/fornecedor (independente)
    {
      name: 'client-categories',
      logMessage: 'Creating Client categories...',
      createMethod: (companyId: string) =>
        this.createDefaultClientCategories(companyId),
      checkMethod: async (companyId: string) => {
        const existing = await this.prisma.category.findMany({
          where: { companyId, kind: { in: ['CLIENT', 'SUPPLIER'] } },
        });
        return existing.length > 0;
      },
    },
    // 11. Cliente (depende de categorias de cliente)
    {
      name: 'client',
      logMessage: 'Creating Client...',
      createMethod: (companyId: string) => this.createDefaultClient(companyId),
      checkMethod: async (companyId: string) => {
        const clients = await this.prisma.client.findMany({
          where: { companyId },
        });
        return clients.length > 0;
      },
    },
    // 12. Despesas programadas (independente, mas pode depender de naturezas)
    {
      name: 'scheduled-expenses',
      logMessage: 'Creating Scheduled expenses...',
      createMethod: (companyId: string) =>
        this.applyBaseScheduledExpensesToCompany(companyId),
      checkMethod: async (companyId: string) => {
        const existing = await this.prisma.scheduledExpense.findMany({
          where: { companyId },
        });
        return existing.length > 0;
      },
    },
    // 13. Motivos e status (independente)
    {
      name: 'reasons-status',
      logMessage: 'Creating Reasons and status...',
      createMethod: (companyId: string) =>
        this.applyReasonsAndStatusQuotationToCompany(companyId),
      checkMethod: async (companyId: string) => {
        const existing = await this.prisma.reasons.findMany({
          where: { companyId },
        });
        return existing.length > 0;
      },
    },
    // 14. Template base de salário
    {
      name: 'base-salary-template',
      logMessage: 'Creating base salary template...',
      createMethod: (companyId: string) =>
        this.createBaseSalaryTemplate(companyId),
      checkMethod: async (companyId: string) => {
        const existing = await this.prisma.payrollTemplate.findFirst({
          where: {
            companyId,
            name: 'Salário',
            type: 'INCREASE',
          },
        });
        return existing !== null;
      },
    },
    // 15. CFOPs Base (fiscal)
    {
      name: 'cfops',
      logMessage: 'Creating Base CFOPs...',
      createMethod: (companyId: string) =>
        this.applyBaseCfopsToCompany(companyId),
      checkMethod: async (companyId: string) => {
        const existing = await this.prisma.cfopConfig.findMany({
          where: { companyId },
        });
        return existing.length > 0;
      },
    },
    // 16. Naturezas de Operação Base (fiscal) - depende de CFOPs
    {
      name: 'operation-natures',
      logMessage: 'Creating Base Operation Natures...',
      createMethod: (companyId: string) =>
        this.applyBaseOperationNaturesToCompany(companyId),
      checkMethod: async (companyId: string) => {
        const existing = await this.prisma.operationNature.findMany({
          where: { companyId },
        });
        return existing.length > 0;
      },
    },
  ];

  async createDefaultItems(email: string, companyId: string) {
    this.logger.log(`creating default items for company ${companyId}...`);

    for (const item of this.defaultItemsConfig) {
      const exists = await item.checkMethod(companyId);
      if (!exists) {
        this.logger.log(item.logMessage);
        await item.createMethod(companyId);
      } else {
        this.logger.log(
          `${item.name} already exists for company ${companyId}, skipping...`,
        );
      }
    }
  }

  private async createSalariesSheets(
    createPayrollSetupDto: CreatePayrollSetupDto,
  ) {
    try {
      // Buscar todos os funcionários ativos da empresa
      const employees = await this.prisma.employee.findMany({
        where: {
          companyId: createPayrollSetupDto.companyId,
        },
        select: {
          id: true,
          name: true,
        },
      });

      if (employees.length === 0) {
        return 'no employees';
      }

      // Criar payroll setups para todos os funcionários
      await Promise.all(
        employees.map(async (employee) => {
          return await this.prisma.payrollSetup.create({
            data: {
              name: createPayrollSetupDto.name,
              amount: createPayrollSetupDto.amount,
              type: createPayrollSetupDto.type,
              isSet: createPayrollSetupDto.isSet ?? true,
              company: {
                connect: { id: createPayrollSetupDto.companyId },
              },
              employee: {
                connect: { id: employee.id },
              },
            },
            include: {
              employee: {
                select: {
                  id: true,
                  name: true,
                  sector: {
                    select: {
                      id: true,
                      name: true,
                    },
                  },
                },
              },
            },
          });
        }),
      );

      return;
    } catch (error) {
      console.error(error);
      return;
    }
  }

  async create(createCompanyDto: CreateCompanyDto, parentCompanyId: string) {
    try {
      const company = await this.prisma.company.findUnique({
        where: { id: parentCompanyId },
      });

      if (!company) {
        throw new Error('Company not found');
      }

      const { general, address, personalization, socialNetworks, fiscal } =
        createCompanyDto;

      const createdCompany = await this.prisma.company.create({
        data: {
          name: general.name,
          legalName: general.legalName,
          cnpj: general.cnpj.replace(/\D/g, ''),
          email: general.email,
          phone: general.phone,
          mobile: general.mobile,
          municipalRegistration: general.municipalRegistration,
          stateRegistration: general.stateRegistration,
          siteUrl: general.siteUrl,
          principalCompanyId: parentCompanyId,
          // Personalization fields
          logoUrl: personalization?.logoUrl,
          favIconUrl: personalization?.favIconUrl,
          logoDarkUrl: personalization?.logoDarkUrl,
          headerImageUrl: personalization?.headerImageUrl,
          theme: companyThemeData(personalization?.theme),
          textBeforeItems:
            personalization?.textsBeforeItems ||
            'Segue abaixo conforme sua solicitação:',
          textAfterItems:
            personalization?.textsAfterItems ||
            '1) Crédito e condição de pagamento sujeito à aprovação;\n2) Impressos c/ alta exigência colorimétrica exige-se prova de cor;\n3) Não nos responsabilizamos por características e especificações dos projetos gráficos fornecidos pelo cliente;\n4) Prazo de entrega são previsões que poderão se alterar e modificar de acordo com o andamento do processo produtivo;\n5) Não aceitamos cancelamentos de pedidos após iniciado o processo de produção;',
          // Social networks fields
          instagram: socialNetworks?.instagram,
          facebook: socialNetworks?.facebook,
          linkedin: socialNetworks?.linkedin,
          // Fiscal fields
          cnae: fiscal?.cnae,
          partnerKey: fiscal?.partnerKey,
          accessKey: this.fiscalRolloutPolicy.shouldWriteToLegacy()
            ? fiscal?.accessKey
            : null,
          // Certificate relation
          DigitalCertificate:
            fiscal?.certificateType || fiscal?.certificate
              ? {
                  create: {
                    type: fiscal.certificateType || 'A1',
                    description: fiscal.certificateDescription,
                    password: this.fiscalRolloutPolicy.shouldWriteToLegacy()
                      ? fiscal.certificatePassword
                      : null,
                    certificate: this.fiscalRolloutPolicy.shouldWriteToLegacy()
                      ? fiscal.certificate
                      : null,
                    name: fiscal.certificateName,
                  },
                }
              : undefined,

          // Create related address
          address: address
            ? {
                create: {
                  street: address.street,
                  number: address.number,
                  complement: address.complement,
                  neighborhood: address.neighborhood,
                  city: address.city,
                  state: address.state,
                  zipcode: address.zipcode,
                  ownerType: 'COMPANY',
                },
              }
            : undefined,
        },
        include: {
          address: true,
          DigitalCertificate: true,
          environmentCredentials: true,
        },
      });

      await this.postCreateUpdateFiscalSecrets(createdCompany.id, fiscal);

      const finalCompany = await this.prisma.company.findUnique({
        where: { id: createdCompany.id },
        include: {
          address: true,
          DigitalCertificate: true,
          environmentCredentials: true,
        },
      });

      return this.formatCompany(finalCompany as any);
    } catch (e) {
      console.error(e);
      throw e;
    }
  }

  private async postCreateUpdateFiscalSecrets(companyId: string, fiscal: any) {
    if (!fiscal) return;

    const environment = FiscalEnvironment.HOMOLOGACAO;

    if (fiscal.accessKey) {
      const credential = await this.prisma.companyEnvironmentCredential.upsert({
        where: {
          companyId_environment: {
            companyId,
            environment,
          },
        },
        update: {},
        create: {
          companyId,
          environment,
        },
      });

      const providerAccessKeyEncrypted = this.encryptionService.encrypt(
        fiscal.accessKey,
        {
          table: 'company_environment_credentials',
          recordId: credential.id,
          companyId,
          field: 'providerAccessKeyEncrypted',
          scope: environment,
        },
      );

      await this.prisma.companyEnvironmentCredential.update({
        where: { id: credential.id },
        data: { providerAccessKeyEncrypted },
      });

      if (!this.fiscalRolloutPolicy.shouldWriteToLegacy()) {
        await this.prisma.company.update({
          where: { id: companyId },
          data: { accessKey: null },
        });
      }
    }

    if (fiscal.certificate || fiscal.certificatePassword) {
      const existingCert = await this.prisma.digitalCertificate.findUnique({
        where: { companyId },
      });

      const certId = existingCert?.id || crypto.randomUUID();

      let passwordEncrypted: string | null = null;
      if (fiscal.certificatePassword) {
        passwordEncrypted = this.encryptionService.encrypt(
          fiscal.certificatePassword,
          {
            table: 'digital_certificates',
            recordId: certId,
            companyId,
            field: 'passwordEncrypted',
            scope: 'GLOBAL',
          },
        );
      }

      let certificateEncrypted: string | null = null;
      if (fiscal.certificate) {
        certificateEncrypted = this.encryptionService.encrypt(
          fiscal.certificate,
          {
            table: 'digital_certificates',
            recordId: certId,
            companyId,
            field: 'certificateEncrypted',
            scope: 'GLOBAL',
          },
        );
      }

      const updateData: any = {
        passwordEncrypted,
        certificateEncrypted,
      };

      if (!this.fiscalRolloutPolicy.shouldWriteToLegacy()) {
        updateData.password = null;
        updateData.certificate = null;
      }

      await this.prisma.digitalCertificate.upsert({
        where: { companyId },
        update: updateData,
        create: {
          id: certId,
          companyId,
          type: fiscal.certificateType || 'A1',
          description: fiscal.certificateDescription,
          name: fiscal.certificateName,
          ...updateData,
        },
      });
    }
  }

  async check(cnpj: string) {
    try {
      return await this.plugService.company(cnpj);
    } catch (e) {
      console.error(e);
      throw e;
    }
  }

  async findAll(filter: BaseFilterDTO) {
    const { page = 1, limit = 10, companyId } = filter;
    const [total, companies] = await Promise.all([
      this.prisma.company.count({
        where: {
          OR: [{ id: companyId }, { principalCompanyId: companyId }],
        },
      }),
      this.prisma.company.findMany({
        where: {
          OR: [{ id: companyId }, { principalCompanyId: companyId }],
        },
        include: {
          address: true,
          DigitalCertificate: true,
          environmentCredentials: true,
        },
        orderBy: {
          principalCompanyId: 'desc',
        },
        skip: (Number(page) - 1) * Number(limit),
        take: Number(limit),
      }),
    ]);

    const sortedCompanies = companies.sort((a, b) => {
      if (a.id === companyId) return -1;
      if (b.id === companyId) return 1;
      return 0;
    });

    const formattedCompanies = sortedCompanies.map((company, index) =>
      this.formatCompany(company as any, index === 0),
    );

    return {
      total,
      lastPage: Math.ceil(total / Number(limit)),
      data: formattedCompanies,
    };
  }

  async findOne(id: string) {
    const company = await this.prisma.company.findFirst({
      where: { id: id },
      include: {
        address: true,
        DigitalCertificate: true,
        environmentCredentials: true,
      },
    });
    if (!company) return null;
    return this.formatCompany(company as any);
  }

  /**
   * As empresas da conta: a da sessão e as filiais dela (as que `GET /company`
   * lista). Outra empresa responde 404, como um id que não existe; o
   * superadmin passa, como no TenantGuard.
   */
  async assertInAccount(
    id: string,
    user: { companyId: string; isSystemAdmin?: boolean },
  ): Promise<void> {
    if (user.isSystemAdmin) return;
    const found = await this.prisma.company.count({
      where: {
        id,
        OR: [{ id: user.companyId }, { principalCompanyId: user.companyId }],
      },
    });
    if (!found) {
      throw new NotFoundException('Empresa não encontrada.');
    }
  }

  async update(
    id: string,
    updateCompanyDto: UpdateCompanyDto,
    actor?: { isSystemAdmin?: boolean },
  ) {
    const { general, address, personalization, socialNetworks, fiscal } =
      updateCompanyDto;
    const data = {
      name: general?.name,
      legalName: general?.legalName,
      cnpj: general?.cnpj ? general.cnpj.replace(/\D/g, '') : undefined,
      email: general?.email,
      phone: general?.phone,
      mobile: general?.mobile,
      municipalRegistration: general?.municipalRegistration,
      stateRegistration: general?.stateRegistration,
      siteUrl: general?.siteUrl,
      // Personalization fields
      logoUrl: personalization?.logoUrl,
      favIconUrl: personalization?.favIconUrl,
      logoDarkUrl: personalization?.logoDarkUrl,
      headerImageUrl: personalization?.headerImageUrl,
      theme: companyThemeData(personalization?.theme),
      textBeforeItems: personalization?.textsBeforeItems,
      textAfterItems: personalization?.textsAfterItems,
      // Social networks fields
      instagram: socialNetworks?.instagram,
      facebook: socialNetworks?.facebook,
      linkedin: socialNetworks?.linkedin,
      // Fiscal fields
      cnae: fiscal?.cnae,
      partnerKey: fiscal?.partnerKey,
      accessKey: this.fiscalRolloutPolicy.shouldWriteToLegacy()
        ? fiscal?.accessKey
        : undefined,
    };

    if (updateCompanyDto.isActive !== undefined) {
      data['isActive'] = updateCompanyDto.isActive;
    }

    // Snapshot fiscal-relevante antes do update, para detectar mudanças que
    // exigem rebaixar os ambientes fiscais (CNPJ/IE/endereço alteram o XML emitido).
    const fiscalSnapshot = await this.prisma.company.findUnique({
      where: { id },
      select: {
        cnpj: true,
        stateRegistration: true,
        legalName: true,
        name: true,
        municipalRegistration: true,
      },
    });

    // Trocar o CNPJ de empresa com nota ativada é da equipe Atrupe: o
    // cadastro no provedor é do CNPJ antigo e a ativação precisa ser
    // refeita com o certificado do novo (decisão do PO, 14/10)
    const cnpjChanging =
      data.cnpj !== undefined && data.cnpj !== fiscalSnapshot?.cnpj;
    if (cnpjChanging && !actor?.isSystemAdmin) {
      const activated = await this.prisma.companyEnvironmentCredential.count({
        where: { companyId: id, providerAccessKeyEncrypted: { not: null } },
      });
      if (activated) {
        throw new ForbiddenException(
          'Esta empresa já tem a nota fiscal ativada: a troca de CNPJ é feita pela equipe Atrupe.',
        );
      }
    }

    try {
      // Update company basic data
      const updatedCompany = await this.prisma.company.update({
        where: { id },
        data: data,
        include: {
          address: true,
          DigitalCertificate: true,
          environmentCredentials: true,
        },
      });

      // Handle digital certificate
      if (fiscal) {
        await this.handleCertificateUpdate(
          id,
          fiscal,
          updatedCompany.DigitalCertificate,
        );
      }

      // Handle accessKey encryption
      if (fiscal?.accessKey) {
        let config = await this.prisma.invoicyConfig.findFirst({
          where: { companyId: id, isDefault: true },
        });
        if (!config) {
          config = await this.prisma.invoicyConfig.findFirst({
            where: { companyId: id },
          });
        }

        const env = config
          ? config.activeEnvironment ||
            (config.environment === 'PRODUCAO' || config.ambiente === 1
              ? FiscalEnvironment.PRODUCAO
              : FiscalEnvironment.HOMOLOGACAO)
          : FiscalEnvironment.HOMOLOGACAO;

        const credential =
          await this.prisma.companyEnvironmentCredential.upsert({
            where: {
              companyId_environment: {
                companyId: id,
                environment: env,
              },
            },
            update: {},
            create: {
              companyId: id,
              environment: env,
            },
          });

        const providerAccessKeyEncrypted = this.encryptionService.encrypt(
          fiscal.accessKey,
          {
            table: 'company_environment_credentials',
            recordId: credential.id,
            companyId: id,
            field: 'providerAccessKeyEncrypted',
            scope: env,
          },
        );

        await this.prisma.companyEnvironmentCredential.update({
          where: { id: credential.id },
          data: { providerAccessKeyEncrypted },
        });

        if (!this.fiscalRolloutPolicy.shouldWriteToLegacy()) {
          await this.prisma.company.update({
            where: { id },
            data: { accessKey: null },
          });
        }
      }

      // Handle address
      if (address) {
        await this.handleAddressUpdate(id, address, updatedCompany.address);
      }

      // Rebaixar TODOS os ambientes fiscais para DRAFT quando CNPJ, IE ou endereço
      // mudarem — esses campos compõem o XML emitido, então qualquer READY anterior
      // deixa de ser válido e exige nova ativação/validação.
      const cnpjChanged =
        data.cnpj !== undefined && data.cnpj !== fiscalSnapshot?.cnpj;
      const ieChanged =
        data.stateRegistration !== undefined &&
        data.stateRegistration !== fiscalSnapshot?.stateRegistration;

      /**
       * Endereço: comparar campo a campo, e não a presença do bloco no corpo
       * da requisição.
       *
       * A condição era `!!address`, e o formulário da empresa envia o endereço
       * inteiro em todo "Salvar". Qualquer gravação da empresa — trocar o
       * telefone, o logo, um texto — rebaixava para DRAFT os ambientes de
       * TODOS os emissores: a ativação de produção se perdia e o usuário tinha
       * de refazer o assistente sem ter mexido em endereço nenhum. Um cliente
       * acumulou 13 reativações de produção em três semanas por isso, e o
       * rebaixamento não deixa registro no histórico fiscal, então nada
       * apontava para cá.
       *
       * `updatedCompany.address` ainda é a lista anterior: o update da empresa
       * não toca as linhas de endereço, que só mudam no handleAddressUpdate
       * mais acima. A comparação cobre exatamente os campos que ele grava.
       */
      const enderecosAnteriores = (
        (updatedCompany.address as any[] | undefined) ?? []
      ).filter((a) => a.ownerType === 'COMPANY');
      const mesmoTexto = (a: unknown, b: unknown) =>
        String(a ?? '').trim() === String(b ?? '').trim();
      const camposDoEnderecoFiscal = [
        'street',
        'number',
        'complement',
        'neighborhood',
        'city',
        'state',
        'zipcode',
      ] as const;
      const addressChanged =
        !!address &&
        (enderecosAnteriores.length === 0 ||
          enderecosAnteriores.some((anterior) =>
            camposDoEnderecoFiscal.some(
              (campo) => !mesmoTexto((address as any)[campo], anterior[campo]),
            ),
          ));

      if (cnpjChanged || ieChanged || addressChanged) {
        const motivo = cnpjChanged
          ? 'CNPJ alterado'
          : ieChanged
            ? 'Inscrição estadual alterada'
            : 'Endereço alterado';

        /**
         * O rebaixamento apagava um READY sem deixar rastro. Quem perdia a
         * ativação de produção não tinha como descobrir o motivo, e a causa só
         * apareceu depois de uma investigação longa. O registro é o que torna
         * o próximo caso diagnosticável em segundos.
         */
        await this.fiscalAuditService.commitWithOutcome(
          {
            companyId: id,
            emissorName: 'Todos os emissores da empresa',
            action: FiscalConfigAction.ENVIRONMENT_DEMOTED,
            actorType: ActorType.SYSTEM,
            createdByName: 'Gravação da empresa',
            description:
              `${motivo} no cadastro da empresa: os ambientes fiscais de ` +
              'todos os emissores voltaram para rascunho e exigem nova ativação.',
            result: 'SUCCESS',
          },
          (tx) =>
            tx.invoicyEnvironmentConfig.updateMany({
              where: { invoicyConfig: { companyId: id } },
              data: {
                status: 'DRAFT',
                lastValidationAt: null,
                lastValidationError: null,
              },
            }),
        );
      }

      // CNPJ novo: as credenciais do provedor são do CNPJ antigo e saem. A
      // ativação é refeita com o certificado do novo; nada é reenviado ao
      // provedor sob o CNPJ novo, que pode ser o cadastro de outra empresa
      if (cnpjChanged) {
        await this.prisma.companyEnvironmentCredential.updateMany({
          where: { companyId: id },
          data: { providerAccessKeyEncrypted: null },
        });
        await this.prisma.company.update({
          where: { id },
          data: { accessKey: null },
        });
      }

      // O cadastro no Invoicy so' recebe esses dados na criacao. Sem reenviar
      // aqui, o provedor fica com o valor antigo para sempre e os documentos que
      // ele monta a partir do cadastro (DACCE) saem com campos defasados.
      const registrationChanged =
        !cnpjChanged &&
        (ieChanged ||
          addressChanged ||
          (data.legalName !== undefined &&
            data.legalName !== fiscalSnapshot?.legalName) ||
          (data.name !== undefined && data.name !== fiscalSnapshot?.name) ||
          (data.municipalRegistration !== undefined &&
            data.municipalRegistration !==
              fiscalSnapshot?.municipalRegistration));

      if (registrationChanged) {
        try {
          const environments =
            await this.invoicyCompanyRegistration.syncRegistrationData(id);
          if (environments.length) {
            this.logger.log(
              `Cadastro da empresa ${id} sincronizado no Invoicy (${environments.join(', ')})`,
            );
          }
        } catch (error) {
          // O provedor nao pode derrubar o save: o dado local e' a fonte da
          // verdade e a sincronizacao pode ser refeita pelo script.
          this.logger.error(
            `Falha ao sincronizar cadastro da empresa ${id} no Invoicy: ${error.message}`,
          );
        }
      }

      // Return updated company with address and certificate
      const finalCompany = await this.prisma.company.findUnique({
        where: { id },
        include: {
          address: true,
          DigitalCertificate: true,
          environmentCredentials: true,
        },
      });

      return this.formatCompany(finalCompany as any);
    } catch (e) {
      this.logger.error(`Error updating company ${id}:`, e);
      throw e;
    }
  }

  private async handleCertificateUpdate(
    companyId: string,
    fiscal: UpdateCompanyDto['fiscal'],
    existingCert: any,
  ) {
    if (fiscal.certificateType || fiscal.certificate) {
      const isFileChanged =
        fiscal.certificate &&
        (!existingCert || existingCert.certificate !== fiscal.certificate);

      const certId = existingCert?.id || crypto.randomUUID();

      let passwordEncrypted: string | null = null;
      if (fiscal.certificatePassword) {
        passwordEncrypted = this.encryptionService.encrypt(
          fiscal.certificatePassword,
          {
            table: 'digital_certificates',
            recordId: certId,
            companyId,
            field: 'passwordEncrypted',
            scope: 'GLOBAL',
          },
        );
      } else if (existingCert?.passwordEncrypted) {
        passwordEncrypted = existingCert.passwordEncrypted;
      }

      let certificateEncrypted: string | null = null;
      if (fiscal.certificate) {
        certificateEncrypted = this.encryptionService.encrypt(
          fiscal.certificate,
          {
            table: 'digital_certificates',
            recordId: certId,
            companyId,
            field: 'certificateEncrypted',
            scope: 'GLOBAL',
          },
        );
      } else if (existingCert?.certificateEncrypted) {
        certificateEncrypted = existingCert.certificateEncrypted;
      }

      const updateData: any = {
        type: fiscal.certificateType as any,
        description: fiscal.certificateDescription,
        name: fiscal.certificateName,
        passwordEncrypted,
        certificateEncrypted,
      };

      if (this.fiscalRolloutPolicy.shouldWriteToLegacy()) {
        updateData.password = fiscal.certificatePassword;
        updateData.certificate = fiscal.certificate;
      } else {
        updateData.password = null;
        updateData.certificate = null;
      }

      if (isFileChanged) {
        updateData['lastUpload'] = new Date();

        let certPlaintext = fiscal.certificate;
        let passwordPlaintext = fiscal.certificatePassword;

        if (!certPlaintext && existingCert?.certificateEncrypted) {
          certPlaintext = this.encryptionService.decrypt(
            existingCert.certificateEncrypted,
            {
              table: 'digital_certificates',
              recordId: certId,
              companyId,
              field: 'certificateEncrypted',
              scope: 'GLOBAL',
            },
          );
        }
        if (!passwordPlaintext && existingCert?.passwordEncrypted) {
          passwordPlaintext = this.encryptionService.decrypt(
            existingCert.passwordEncrypted,
            {
              table: 'digital_certificates',
              recordId: certId,
              companyId,
              field: 'passwordEncrypted',
              scope: 'GLOBAL',
            },
          );
        }

        if (certPlaintext && passwordPlaintext) {
          const certInfo = parsePfxCertificate(
            certPlaintext,
            passwordPlaintext,
          );
          if (certInfo) {
            updateData['expiresAt'] = certInfo.expiresAt;
            updateData['issuer'] = certInfo.issuer;
            updateData['serialNumber'] = certInfo.serialNumber;
            this.logger.log(
              `Certificate parsed: expires ${certInfo.expiresAt?.toISOString()}, issuer: ${certInfo.issuer}`,
            );
          } else {
            this.logger.warn(
              'Failed to parse PFX certificate — metadata not extracted',
            );
          }
        }
      }

      await this.prisma.digitalCertificate.upsert({
        where: { companyId },
        update: updateData,
        create: {
          id: certId,
          companyId,
          ...updateData,
          lastUpload: isFileChanged ? new Date() : undefined,
        },
      });
    } else if (
      (fiscal.certificateType === null ||
        (fiscal.certificateType as any) === '') &&
      (fiscal.certificate === null || fiscal.certificate === '')
    ) {
    }
  }

  /**
   * Handles address update or creation during company update.
   */
  private async handleAddressUpdate(
    companyId: string,
    address: UpdateCompanyDto['address'],
    existingAddresses: any[],
  ) {
    const addressData = {
      street: address.street,
      number: address.number,
      complement: address.complement,
      neighborhood: address.neighborhood,
      city: address.city,
      state: address.state,
      zipcode: address.zipcode,
    };

    try {
      if (existingAddresses?.length > 0) {
        // Update existing address
        await this.prisma.address.updateMany({
          where: {
            companyId,
            ownerType: 'COMPANY',
          },
          data: addressData,
        });
      } else {
        // Create new address
        await this.prisma.address.create({
          data: {
            ...addressData,
            ownerType: 'COMPANY',
            companyId,
          },
        });
      }
    } catch (error) {
      this.logger.error(
        `Error handling address for company ${companyId}:`,
        error,
      );
    }
  }

  remove(id: string) {
    return this.prisma.company.update({
      where: { id: id },
      data: {
        isActive: false,
      },
    });
  }

  async createMissingDefaultItems(companyId: string) {
    this.logger.log(
      `Creating missing default items for company ${companyId}...`,
    );

    try {
      // Verificar se a empresa existe
      const company = await this.prisma.company.findUnique({
        where: { id: companyId },
      });

      if (!company) {
        throw new Error('Company not found');
      }

      const createdItems = [];

      // Usar a mesma configuração de createDefaultItems, mas com verificações
      for (const item of this.defaultItemsConfig) {
        const exists = await item.checkMethod(companyId);
        if (!exists) {
          this.logger.log(
            `Creating missing ${item.name} for company ${companyId}...`,
          );
          await item.createMethod(companyId);
          createdItems.push(item.name);
        }
      }

      this.logger.log(
        `Missing default items creation completed for company ${companyId}`,
      );
      return {
        message: 'Missing default items created successfully',
        companyId: companyId,
        createdItems: createdItems,
      };
    } catch (error) {
      this.logger.error(`Error creating missing default items: ${error}`);
      throw error;
    }
  }

  private async applyBaseRolesToCompany(companyId: string) {
    for (const roleData of BASE_ROLES) {
      const sector = await this.prisma.companySector.findFirst({
        where: {
          companyId,
          name: roleData.sectorName,
        },
        select: { id: true },
      });

      if (!sector) {
        console.warn(
          `Setor '${roleData.sectorName}' não encontrado na empresa ${companyId}. Ignorando role ${roleData.name}`,
        );
        continue;
      }

      await this.prisma.role.create({
        data: {
          name: roleData.name,
          permissions: roleData.permissions,
          companyId,
          sectorId: sector.id,
        },
      });
    }
  }

  private async applyBaseCfopsToCompany(companyId: string) {
    for (const cfop of BASE_CFOPS) {
      await this.prisma.cfopConfig.upsert({
        where: {
          companyId_code: {
            companyId,
            code: cfop.code,
          },
        },
        update: {},
        create: {
          companyId,
          code: cfop.code,
          description: cfop.description,
          type: cfop.type,
          nature: cfop.nature,
          info: cfop.info,
        },
      });
    }
  }

  private async applyBaseOperationNaturesToCompany(companyId: string) {
    for (const nature of BASE_OPERATION_NATURES) {
      // Buscar CFOPs relacionados
      // O seed define códigos de CFOP, precisamos achar os IDs inseridos no banco
      const cfopInternal = await this.prisma.cfopConfig.findUnique({
        where: {
          companyId_code: {
            companyId,
            code: nature.cfopInternalCode,
          },
        },
      });

      const cfopExternal = await this.prisma.cfopConfig.findUnique({
        where: {
          companyId_code: {
            companyId,
            code: nature.cfopExternalCode,
          },
        },
      });

      if (!cfopInternal || !cfopExternal) {
        this.logger.warn(
          `CFOPs não encontrados para natureza '${nature.description}' na empresa ${companyId}. Internal: ${nature.cfopInternalCode}, External: ${nature.cfopExternalCode}`,
        );
        continue;
      }

      // Evitar duplicidade checando description + companyId
      const existing = await this.prisma.operationNature.findFirst({
        where: {
          companyId,
          description: nature.description,
        },
      });

      if (!existing) {
        await this.prisma.operationNature.create({
          data: {
            companyId,
            description: nature.description,
            type: nature.type,
            finality: nature.finality,
            consumerPresence: nature.consumerPresence,
            info: nature.info,
            cfopInternalId: cfopInternal.id,
            cfopExternalId: cfopExternal.id,
          },
        });
      }
    }
  }

  async applyBaseCashboxToCompany(companyId: string) {
    const bank = await this.prisma.bank.findFirst({
      where: { code: '000' },
    });
    if (!bank) throw new Error("Banco com código '000' não encontrado");

    const bankAccount = await this.prisma.bankAccount.create({
      data: {
        name: 'Caixa Empresa',
        description: 'Caixa Empresa',
        // Empresa nova começa com o controle de caixa desligado (CX-1)
        cashControl: false,
        // O caixa físico da empresa (CX-3): a gaveta se conta
        kind: 'CASH',
        bankId: bank.id,
        companyId,
      },
    });

    const paymentConditions = await this.prisma.paymentCondition.findMany({
      where: { companyId },
    });

    for (const condition of paymentConditions) {
      await this.prisma.bankAccountCashControl.create({
        data: {
          bankAccountId: bankAccount.id,
          cashRegisterId: null,
          paymentConditionId: condition.id,
          acceptPayments: true,
          acceptIncomes: true,
          acceptMultipleCashRegisters: false,
          paymentType: 'PAYSOFF',
          incomeType: 'PAYSOFF',
          // A única conta da empresa nova é a padrão de toda forma (CX-2)
          isDefault: true,
        },
      });
    }
  }

  async applyBasePaymentConditionsToCompany(companyId: string) {
    const paymentMethods = await this.prisma.paymentMethod.findMany({
      where: { isActive: true },
    });

    const createdConditions = [];

    for (const conditionSeed of BASE_PAYMENT_CONDITIONS) {
      const paymentMethod = paymentMethods.find(
        (pm) => pm.code === conditionSeed.paymentMethodCode,
      );

      if (!paymentMethod) {
        console.warn(
          `Método de pagamento com código '${conditionSeed.paymentMethodCode}' não encontrado no sistema`,
        );
        continue;
      }

      const paymentCondition = await this.prisma.paymentCondition.create({
        data: {
          name: conditionSeed.name,
          acceptInstallments: conditionSeed.acceptInstallments,
          costType: conditionSeed.costType as PaymentConditionCostType,
          maxInstallments: conditionSeed.maxInstallments,
          minInstallments: conditionSeed.minInstallments,
          dayInterval: conditionSeed.dayInterval,
          receivingType: conditionSeed.receivingType,
          paymentMethodId: paymentMethod.id,
          companyId,
        },
      });

      createdConditions.push(paymentCondition);
    }

    // Criar os dois limites padrões
    const creditLimitPerson = await this.prisma.creditLimitDefault.create({
      data: {
        companyId,
        type: 'PERSON',
        minValue: 2000,
        maxValue: 200000,
      },
    });

    const creditLimitCompany = await this.prisma.creditLimitDefault.create({
      data: {
        companyId,
        type: 'COMPANY',
        minValue: 5000,
        maxValue: 500000,
      },
    });

    // Associar todas as condições de pagamento aos dois limites
    const creditLimits = [creditLimitPerson, creditLimitCompany];

    for (const creditLimit of creditLimits) {
      for (const condition of createdConditions) {
        await this.prisma.creditLimitPaymentCondition.create({
          data: {
            creditLimitDefaultId: creditLimit.id,
            paymentConditionId: condition.id,
            isActive: false,
          },
        });
      }
    }

    this.logger.log(
      `Condições de pagamento e limites de crédito aplicados com sucesso para empresa: ${companyId}`,
    );
  }

  async applyBaseNaturesToCompany(companyId: string) {
    for (const natureSeed of BASE_NATURES) {
      const newNature = await this.prisma.nature.create({
        data: {
          description: natureSeed.description,
          level1: natureSeed.level1,
          level2: natureSeed.level2,
          code: natureSeed.code,
          companyId,
        },
      });

      for (const subCategorySeed of natureSeed.subCategories) {
        await this.prisma.subCategory.create({
          data: {
            description: subCategorySeed.description,
            code: subCategorySeed.code,
            companyId,
            natureId: newNature.id,
          },
        });
      }
    }
  }

  private async applyBaseScheduledExpensesToCompany(companyId: string) {
    for (const seed of BASE_SCHEDULED_EXPENSES) {
      // Buscar ou criar o fornecedor
      let supplierId: string | null = null;
      if (seed.supplierName) {
        const existingSupplier = await this.prisma.supplier.findFirst({
          where: {
            companyId,
            name: seed.supplierName,
          },
        });

        // Buscar categoria do fornecedor baseada no supplierCategory do seed
        let categoryId: string | undefined;
        if (seed.supplierCategory) {
          const category = await this.prisma.category.findFirst({
            where: {
              companyId,
              name: seed.supplierCategory,
              kind: 'SUPPLIER',
            },
          });
          categoryId = category?.id;
        }

        const supplier =
          existingSupplier ??
          (await this.prisma.supplier.create({
            data: {
              name: seed.supplierName,
              email: seed.supplierEmail || '',
              cnpj: seed.supplierCnpj || '',
              corporateName: seed.supplierCorporateName || seed.supplierName,
              phone: seed.supplierPhone || '',
              type: (seed.supplierType as ClientKind) || 'COMPANY',
              blockClient: false,
              notes: '',
              activity: '',
              categoryId: categoryId || '',
              companyId,
            },
          }));

        supplierId = supplier.id;
      }

      // Buscar natureza por código
      const nature = await this.prisma.nature.findFirst({
        where: {
          companyId,
          level1: seed.natureLevel1,
          level2: seed.natureLevel2,
          code: seed.natureCode,
        },
      });

      // Buscar subcategoria por código e natureza
      const subCategory = nature?.id
        ? await this.prisma.subCategory.findFirst({
            where: {
              companyId,
              code: seed.subCategoryCode,
              natureId: nature.id,
            },
          })
        : null;

      // Criar despesa fixa
      await this.prisma.scheduledExpense.create({
        data: {
          description: seed.description,
          amount: seed.amount || 0,
          dueDay: seed.dueDay,
          recurringType: seed.recurringType as RecurringType,
          companyId,
          supplierId,
          categoryId: nature?.id,
          subCategoryId: subCategory?.id,
        },
      });
    }
  }
  private async applyReasonsAndStatusQuotationToCompany(companyId: string) {
    // Criar motivos
    for (const reason of BASE_REASONS) {
      await this.prisma.reasons.create({
        data: {
          reason: reason.reason,
          type: reason.type as ReasonType,
          companyId,
        },
      });
    }

    // Criar tags de orçamentos
    for (const status of BASE_QUOTATION_TAGS) {
      await this.prisma.quotationTag.create({
        data: {
          title: status.title,
          color: status.color,
          companyId,
        },
      });
    }

    this.logger.log(
      `Motivos de rejeição e tags de orçamento criados para empresa ${companyId}`,
    );
  }

  private async createDefaultSectors(companyId: string) {
    const companySectors = BASE_SECTORS.map((sector) => ({
      name: sector.name,
      icon: sector.icon,
      kind: sector.kind as any,
      // A natureza na base de custos segue o tipo: sem ela, Administração e
      // Comercial nasciam produtivos e entravam na Distribuição
      nature:
        sector.kind === 'ADMINISTRATIVE'
          ? SectorNature.ADMINISTRATIVE
          : SectorNature.PRODUCTIVE,
      isProductionStage: sector.isProductionStage,
      isSystem: sector.isSystem,
      companyId: companyId,
      // O setor que tem produtos de fábrica nasce inativo e sem produtos: na
      // primeira ativação a empresa escolhe o que vende (Maicol, 27/11/2026)
      baseName: sector.name,
      isActive: !SECTORS_WITH_BASE_PRODUCTS.has(sector.name),
    }));

    await this.prisma.companySector.createMany({ data: companySectors });
    this.logger.log(
      `${BASE_SECTORS.length} setores padrão criados para a empresa`,
    );
  }

  private async createDefaultUnits(companyId: string) {
    // Apenas definir padrões da empresa
    const unitDefaults = {
      LENGTH: 'MT', // Metros (padrão de exibição)
      WEIGHT: 'KG', // Quilogramas (padrão de exibição)
      CAPACITY: 'LT', // Litros (padrão de exibição)
      DISTANCE: 'KM', // Quilômetros (padrão de exibição)
      DURATION: 'HH', // Horas (padrão de exibição)
      UNITY: 'UN', // Unidades (padrão de exibição)
      AREA: 'M2', // Metros quadrados (padrão de exibição)
    };

    await this.prisma.company.update({
      where: { id: companyId },
      data: {
        unitDefaults: unitDefaults,
      },
    });
  }

  private async createDefaultSaleSeries(companyId: string) {
    const deafultSeries: Prisma.SaleSeriesCreateManyInput[] = [
      {
        code: 'T1',
        title: 'Orçamento',
        description: 'Treinamento',
        isTraining: true,
        companyId: companyId,
        proposalValidity: 30,
        deliveryDeadline: 30,
        billing: 'ON_ORDER',
        sendToProduction: 'DIRECT',
        productionStatus: 'PRODUCTION_COMPLETED',
        isDefault: true,
      },
      {
        code: 'V1',
        title: 'Orçamento',
        description: 'Vendas Diversas',
        companyId: companyId,
        proposalValidity: 30,
        deliveryDeadline: 30,
        billing: 'ON_ORDER',
        sendToProduction: 'DIRECT',
        productionStatus: 'PRODUCTION_COMPLETED',
        isDefault: false,
      },
      {
        code: 'SL',
        title: 'Orçamento',
        description: 'Cortesia/Retrabalho',
        companyId: companyId,
        proposalValidity: 30,
        deliveryDeadline: 30,
        billing: 'NO_INVOICE',
        sendToProduction: 'DIRECT',
        productionStatus: 'PRODUCTION_COMPLETED',
        isDefault: false,
      },
    ];

    try {
      await this.prisma.saleSeries.createMany({
        data: deafultSeries,
      });
    } catch (error) {
      console.error(error);
      throw error;
    }
  }

  /** O que a empresa faz: gráfica e locação, fora dos setores (27/11/2026). */
  async businessLines(companyId: string) {
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: BUSINESS_LINES_SELECT,
    });
    if (!company) throw new NotFoundException('Empresa não encontrada');
    return company;
  }

  async saveBusinessLines(companyId: string, dto: BusinessLinesDto) {
    return this.prisma.company.update({
      where: { id: companyId },
      data: {
        worksWithQuickPrint: dto.worksWithQuickPrint,
        worksWithOffset: dto.worksWithOffset,
        worksWithRental: dto.worksWithRental,
        printBleedMm: dto.printBleedMm,
        printSetupSheets: dto.printSetupSheets,
      },
      select: BUSINESS_LINES_SELECT,
    });
  }

  private async createDefaultClient(companyId: string) {
    // Buscar a primeira categoria de cliente
    const clientCategory = await this.prisma.category.findFirst({
      where: {
        companyId: companyId,
        kind: 'CLIENT',
      },
    });

    // Criar cliente padrão
    this.logger.log('Creating default client...');
    await this.prisma.client.create({
      data: {
        type: 'PERSON',
        name: 'Cliente Exemplo',
        email: 'cliente.exemplo@email.com',
        phone: '(11) 3333-4444',
        mobile: '(11) 98888-7777',
        cpf: '012.345.678-90',
        rg: '12.345.678-9',
        categoryId: clientCategory?.id || '',
        notes:
          'Este é um cliente de exemplo criado automaticamente para demonstração. Você pode editá-lo ou inativá-lo conforme necessário.',
        companyId: companyId,
        minValue: 0,
        // O limite padrão de pessoa física da conta nova (R$ 2.000,00). Era
        // 1000, que são R$ 10,00: do LITE em diante o limite vale, e a
        // primeira venda para o cliente de exemplo já era barrada
        maxValue: 200000,
        blockClient: false,
        status: 'ACTIVE',
      },
    });
  }

  private async createBaseSalaryTemplate(companyId: string) {
    await this.prisma.payrollTemplate.create({
      data: {
        name: 'Salário',
        type: 'INCREASE',
        defaultAmount: 0,
        // O salário base: o valor é o do cadastro do colaborador
        behavior: 'ONLY_INCREASE',
        defaultIncrease: 0,
        defaultDiscount: 0,
        isBase: true,
        systemKey: 'BASE_SALARY',
        companyId,
      },
    });
    this.logger.log(
      'Base salary template "Salário" created for company',
      companyId,
    );
  }

  private async createDefaultClientCategories(companyId: string) {
    const clientCategories: Prisma.CategoryCreateManyInput[] = [
      {
        name: 'Comércio',
        kind: 'CLIENT',
        companyId: companyId,
      },
      {
        name: 'Indústria',
        kind: 'CLIENT',
        companyId: companyId,
      },
      {
        name: 'Serviços',
        kind: 'CLIENT',
        companyId: companyId,
      },
      {
        name: 'Agências de Publicidade e Marketing',
        kind: 'CLIENT',
        companyId: companyId,
      },
      {
        name: 'Estúdios de Fotografia',
        kind: 'CLIENT',
        companyId: companyId,
      },
      {
        name: 'Arquiteto/Decorador',
        kind: 'CLIENT',
        companyId: companyId,
      },
      {
        name: 'Saúde',
        kind: 'CLIENT',
        companyId: companyId,
      },
      {
        name: 'Terceirizados',
        kind: 'CLIENT',
        companyId: companyId,
      },
    ];
    await this.prisma.category.createMany({
      data: clientCategories,
    });

    const supplierCategories: Prisma.CategoryCreateManyInput[] = [
      {
        name: 'Serviços Administrativos/Gerais',
        kind: 'SUPPLIER',
        companyId: companyId,
      },
      {
        name: 'Suprimentos Gerais',
        kind: 'SUPPLIER',
        companyId: companyId,
      },
      {
        name: 'Equipamentos e Manutenção',
        kind: 'SUPPLIER',
        companyId: companyId,
      },
      {
        name: 'Serviços Terceirizados',
        kind: 'SUPPLIER',
        companyId: companyId,
      },
      {
        name: 'Logística e Transporte',
        kind: 'SUPPLIER',
        companyId: companyId,
      },
    ];
    await this.prisma.category.createMany({
      data: supplierCategories,
    });
  }

  // Métodos de histórico
  async createHistory(
    companyId: string,
    action: string,
    description: string,
    changes?: { before?: any; after?: any },
    metadata?: Record<string, any>,
    userId?: string,
    userName?: string,
  ) {
    return await this.prisma.companyHistory.create({
      data: {
        companyId,
        action,
        description,
        changes: changes || undefined,
        metadata: metadata || undefined,
        createdBy: userId || null,
        createdByName: userName || null,
      },
    });
  }

  async listHistory(companyId: string, page: number = 1, limit: number = 10) {
    const skip = (page - 1) * limit;

    const [history, total] = await Promise.all([
      this.prisma.companyHistory.findMany({
        where: {
          companyId,
        },
        include: {
          user: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },
        },
        orderBy: {
          createdAt: 'desc',
        },
        skip,
        take: limit,
      }),
      this.prisma.companyHistory.count({
        where: {
          companyId,
        },
      }),
    ]);

    const totalPages = Math.ceil(total / limit);

    return {
      data: history,
      meta: {
        total,
        page,
        limit,
        totalPages,
      },
    };
  }

  private formatCompany(
    company: CompanyWithFiscalRelations,
    isPrincipal?: boolean,
  ) {
    if (
      !('environmentCredentials' in company) ||
      !('DigitalCertificate' in company)
    ) {
      throw new InternalServerErrorException(
        'Query Hardening Error: Relações fiscais obrigatórias não foram carregadas',
      );
    }

    return {
      id: company.id,
      principal: isPrincipal ?? false,
      isActive: company.isActive,
      general: {
        name: company.name,
        legalName: company.legalName,
        municipalRegistration: company.municipalRegistration,
        stateRegistration: company.stateRegistration,
        cnpj: company.cnpj,
        email: company.email,
        siteUrl: company.siteUrl,
        phone: company.phone,
        mobile: company.mobile,
      },
      address: company.address?.length
        ? {
            zipcode: company.address[0].zipcode,
            state: company.address[0].state,
            city: company.address[0].city,
            neighborhood: company.address[0].neighborhood,
            street: company.address[0].street,
            number: company.address[0].number,
            complement: company.address[0].complement,
          }
        : company.address && !Array.isArray(company.address)
          ? company.address
          : null,
      personalization: {
        logoUrl: company.logoUrl,
        favIconUrl: company.favIconUrl,
        logoDarkUrl: company.logoDarkUrl,
        headerImageUrl: company.headerImageUrl,
        theme: company.theme ?? null,
        textsBeforeItems: company.textBeforeItems,
        textsAfterItems: company.textAfterItems,
      },
      socialNetworks: {
        instagram: company.instagram,
        facebook: company.facebook,
        linkedin: company.linkedin,
      },
      fiscal: {
        cnae: company.cnae,
        providerConfigured: !!(
          company.accessKey ||
          company.environmentCredentials.some(
            (c) => c.providerAccessKeyEncrypted,
          )
        ),
        hasCertificate: !!(
          company.DigitalCertificate?.certificate ||
          company.DigitalCertificate?.certificateEncrypted
        ),
        certificateType: company.DigitalCertificate?.type,
        certificateDescription: company.DigitalCertificate?.description,
        certificateName: company.DigitalCertificate?.name,
        certificateExpiresAt: company.DigitalCertificate?.expiresAt,
        certificateSerialNumber: company.DigitalCertificate?.serialNumber,
        certificateLastUpload: company.DigitalCertificate?.lastUpload,
        certificateUpdatedAt: company.DigitalCertificate?.updatedAt,
      },
    };
  }
}
