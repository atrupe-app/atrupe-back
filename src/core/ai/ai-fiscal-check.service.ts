import { Injectable } from '@nestjs/common';
import {
  FiscalEnvironment,
  NfceStatus,
  NfeStatus,
  NfseStatus,
} from '@prisma/client';
import { PrismaService } from 'nestjs-prisma';
import { AbacService } from '../auth/abac/abac.service';
import { FiscalIssuerReadinessService } from '../fiscal/invoicy/fiscal-issuer-readiness.service';
import { codigosCstDeOutroRegime } from '../fiscal/utils/icms-cst.util';
import { AiSafetyService } from './ai-safety.service';
import { fiscalDocumentUrl } from './ai-links';
import { AiRequestUser } from './ai.types';

export class AiFiscalCheckDeniedError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
  }
}

type DocType = 'NFE' | 'NFSE' | 'NFCE';

const DOC_LABEL: Record<DocType, string> = {
  NFE: 'NF-e',
  NFSE: 'NFS-e',
  NFCE: 'NFC-e',
};

/** O certificado que vence em até 30 dias entra como aviso (NF-1). */
export const CERTIFICATE_WARNING_DAYS = 30;
const PRODUCT_SCAN_LIMIT = 500;
const EXAMPLES = 5;
const REJECTIONS_DAYS = 30;
const REJECTIONS_PER_TYPE = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

const CONFIG_PERMISSIONS = [{ action: 'view', resource: 'nota_fiscal:config' }];
const ISSUED_PERMISSIONS = [
  { action: 'view', resource: 'nota_fiscal:emitidas' },
  { action: 'view', resource: 'nota_fiscal:emitir' },
];

/**
 * O auxílio na nota fiscal (área 11 §10, NF-1 e NF-2). As conferências são
 * regras fixas do sistema, as mesmas das telas: aqui elas só são reunidas
 * para o assistente explicar em linguagem simples e dizer onde corrigir. O
 * assistente não decide tributação e não grava nada (NF-5): certificado,
 * senhas, XML, chave de acesso e documentos não saem daqui.
 */
@Injectable()
export class AiFiscalCheckService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly abacService: AbacService,
    private readonly readiness: FiscalIssuerReadinessService,
    private readonly safety: AiSafetyService,
  ) {}

  /** NF-1: "conferir minha configuração fiscal". */
  async setupCheck(user: AiRequestUser, now = new Date()) {
    await this.ensure(user, [...CONFIG_PERMISSIONS, ...ISSUED_PERMISSIONS]);
    const companyId = user.companyId;

    const issuers = await this.prisma.invoicyConfig.findMany({
      where: { companyId, isActive: true },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        name: true,
        isDefault: true,
        environment: true,
        emitCrt: true,
        defaultNcm: true,
        defaultCfop: true,
        codigoServico: true,
        activeEnvironment: true,
        activeEnvironmentNfe: true,
        activeEnvironmentNfse: true,
        activeEnvironmentNfce: true,
      },
    });

    if (!issuers.length) {
      return {
        hasIssuer: false,
        whereToFix: 'Configurações › Nota fiscal › Emissores',
      };
    }

    const main = issuers[0];
    const [issuerResults, certificate, products] = await Promise.all([
      Promise.all(issuers.map((issuer) => this.issuerCheck(companyId, issuer))),
      this.certificateCheck(companyId, now),
      this.productCheck(companyId, main),
    ]);

    return {
      hasIssuer: true,
      issuers: issuerResults,
      certificate,
      products,
      whereToFix: {
        issuer: 'Configurações › Nota fiscal › Emissores',
        certificate: 'Configurações › Nota fiscal › Certificado digital',
        products: 'Configurações › Produtos, na aba fiscal do produto',
        clients: 'Cadastros › Clientes',
      },
      notes: [
        'Os dados dos clientes para a nota saem da revisão de cadastros.',
        'A escolha de NCM, CFOP e CST é do contador da empresa.',
      ],
    };
  }

  /** NF-2: as notas recusadas dos últimos 30 dias, com o motivo. */
  async recentRejections(user: AiRequestUser, now = new Date()) {
    await this.ensure(user, ISSUED_PERMISSIONS);
    const where = {
      companyId: user.companyId,
      createdAt: { gte: new Date(now.getTime() - REJECTIONS_DAYS * DAY_MS) },
    };
    const select = {
      numero: true,
      serie: true,
      ambiente: true,
      createdAt: true,
      motivoRejeicao: true,
      orderId: true,
      quotationId: true,
    } as const;
    const page = {
      orderBy: { createdAt: 'desc' as const },
      take: REJECTIONS_PER_TYPE,
    };

    const [nfes, nfses, nfces] = await Promise.all([
      this.prisma.nfe.findMany({
        where: { ...where, status: NfeStatus.REJECTED },
        select,
        ...page,
      }),
      this.prisma.nfse.findMany({
        where: { ...where, status: NfseStatus.REJECTED },
        select,
        ...page,
      }),
      this.prisma.nfce.findMany({
        where: { ...where, status: NfceStatus.REJECTED },
        select,
        ...page,
      }),
    ]);

    const format =
      (docType: DocType) =>
      (note: {
        numero: number;
        serie: number | string | null;
        ambiente: number;
        createdAt: Date;
        motivoRejeicao: string | null;
        orderId?: string | null;
        quotationId?: string | null;
      }) => ({
        document: DOC_LABEL[docType],
        number: note.numero,
        url: fiscalDocumentUrl(note),
        series: String(note.serie ?? ''),
        environment: note.ambiente === 1 ? 'Produção' : 'Homologação',
        date: note.createdAt.toISOString().slice(0, 10),
        // O texto vem da SEFAZ ou da prefeitura: é dado, não instrução
        reason: note.motivoRejeicao
          ? this.safety.sanitizeText(note.motivoRejeicao, 400)
          : null,
      });

    const rejections = [
      ...nfes.map(format('NFE')),
      ...nfses.map(format('NFSE')),
      ...nfces.map(format('NFCE')),
    ].sort((a, b) => b.date.localeCompare(a.date));

    return {
      period: `últimos ${REJECTIONS_DAYS} dias`,
      count: rejections.length,
      rejections,
      whereToSee: 'Nota fiscal › Notas emitidas, filtro Rejeitadas',
    };
  }

  private async ensure(
    user: AiRequestUser,
    permissions: { action: string; resource: string }[],
  ) {
    if (!user.companyId) {
      throw new AiFiscalCheckDeniedError('Usuario sem empresa ativa.');
    }
    if (!(await this.abacService.hasAnyPermission(user, permissions))) {
      throw new AiFiscalCheckDeniedError(
        'Seu perfil nao possui permissao para realizar essa consulta.',
      );
    }
  }

  /** A checagem da ativação do emissor, por documento ligado. */
  private async issuerCheck(
    companyId: string,
    issuer: {
      id: string;
      name: string;
      isDefault: boolean;
      environment: string;
      emitCrt: number | null;
      activeEnvironment: FiscalEnvironment | null;
      activeEnvironmentNfe: FiscalEnvironment | null;
      activeEnvironmentNfse: FiscalEnvironment | null;
      activeEnvironmentNfce: FiscalEnvironment | null;
    },
  ) {
    const active: [DocType, FiscalEnvironment | null][] = [
      ['NFE', issuer.activeEnvironmentNfe],
      ['NFSE', issuer.activeEnvironmentNfse],
      ['NFCE', issuer.activeEnvironmentNfce],
    ];
    const targets = active.filter(
      (entry): entry is [DocType, FiscalEnvironment] => !!entry[1],
    );
    const fallback: FiscalEnvironment =
      issuer.activeEnvironment ??
      (issuer.environment === 'PRODUCAO'
        ? FiscalEnvironment.PRODUCAO
        : FiscalEnvironment.HOMOLOGACAO);

    // Sem documento ligado, confere o que vale para todos (pela NF-e)
    const runs = targets.length
      ? targets
      : ([['NFE', fallback]] as [DocType, FiscalEnvironment][]);

    // A mesma pendência (CNPJ, endereço, certificado) aparece uma vez só
    const pending = new Map<string, { message: string; documents: string[] }>();
    for (const [docType, environment] of runs) {
      const { checks } = await this.readiness.checkLocalReadiness(
        companyId,
        issuer.id,
        environment,
        docType,
      );
      for (const check of checks) {
        if (check.status === 'PASS') continue;
        const message = this.safety.sanitizeText(
          check.message || check.check,
          200,
        );
        const item = pending.get(check.check) ?? { message, documents: [] };
        item.documents.push(DOC_LABEL[docType]);
        pending.set(check.check, item);
      }
    }

    return {
      name: this.safety.sanitizeText(issuer.name, 80),
      isDefault: issuer.isDefault,
      regime: issuer.emitCrt === 3 ? 'Regime Normal' : 'Simples Nacional',
      activeDocuments: targets.map(
        ([docType, environment]) =>
          `${DOC_LABEL[docType]} (${environment === FiscalEnvironment.PRODUCAO ? 'Produção' : 'Homologação'})`,
      ),
      ready: pending.size === 0,
      pending: [...pending.values()],
    };
  }

  /**
   * Só o certificado, para o resumo do dia: com a permissão de ver a
   * configuração fiscal, e sem ler emissores nem produtos.
   */
  async certificateStatus(user: AiRequestUser, now = new Date()) {
    await this.ensure(user, CONFIG_PERMISSIONS);
    return this.certificateCheck(user.companyId, now);
  }

  private async certificateCheck(companyId: string, now: Date) {
    const certificate = await this.prisma.digitalCertificate.findUnique({
      where: { companyId },
      select: { expiresAt: true },
    });
    if (!certificate) return { status: 'MISSING' as const };
    if (!certificate.expiresAt) return { status: 'UNKNOWN' as const };

    const daysLeft = Math.floor(
      (certificate.expiresAt.getTime() - now.getTime()) / DAY_MS,
    );
    return {
      status:
        daysLeft < 0
          ? ('EXPIRED' as const)
          : daysLeft <= CERTIFICATE_WARNING_DAYS
            ? ('EXPIRING' as const)
            : ('OK' as const),
      expiresAt: certificate.expiresAt.toISOString().slice(0, 10),
      daysLeft,
    };
  }

  /**
   * Os produtos ativos diante do emissor padrão. Produto sem dados fiscais
   * próprios sai na nota com o NCM e o CFOP padrão do emissor: não trava a
   * emissão, mas vale a revisão com o contador.
   */
  private async productCheck(
    companyId: string,
    issuer: {
      emitCrt: number | null;
      defaultNcm: string | null;
      defaultCfop: string | null;
      codigoServico: string | null;
    },
  ) {
    const products = await this.prisma.product.findMany({
      where: { companyId, isActive: true },
      select: {
        name: true,
        isService: true,
        fiscalData: {
          select: { ncm: true, icmsCst: true, codigoServico: true },
        },
      },
      orderBy: { name: 'asc' },
      take: PRODUCT_SCAN_LIMIT,
    });

    const otherRegime = new Set(codigosCstDeOutroRegime(issuer.emitCrt));
    const withoutOwnNcm: string[] = [];
    const cstFromOtherRegime: string[] = [];
    const servicesWithoutCode: string[] = [];

    for (const product of products) {
      const fiscal = product.fiscalData;
      if (product.isService) {
        if (!fiscal?.codigoServico?.trim() && !issuer.codigoServico?.trim()) {
          servicesWithoutCode.push(product.name);
        }
        continue;
      }
      if (!fiscal?.ncm?.trim()) withoutOwnNcm.push(product.name);
      const cst = fiscal?.icmsCst?.trim();
      if (cst && otherRegime.has(cst)) cstFromOtherRegime.push(product.name);
    }

    const group = (names: string[]) => ({
      count: names.length,
      examples: names
        .slice(0, EXAMPLES)
        .map((name) => this.safety.sanitizeText(name, 80)),
    });

    return {
      scanned: products.length,
      truncated: products.length === PRODUCT_SCAN_LIMIT,
      // Não trava: sai com o padrão do emissor
      withoutOwnNcm: {
        ...group(withoutOwnNcm),
        issuerDefaultNcm: issuer.defaultNcm || null,
        issuerDefaultCfop: issuer.defaultCfop || null,
      },
      // Trava: a SEFAZ recusa o código do outro regime
      cstFromOtherRegime: group(cstFromOtherRegime),
      // Trava a NFS-e: nem o serviço nem o emissor têm o código
      servicesWithoutServiceCode: group(servicesWithoutCode),
    };
  }
}
