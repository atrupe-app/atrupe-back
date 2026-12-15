import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from 'nestjs-prisma';
import { AbacService } from '../auth/abac/abac.service';
import {
  AiFiscalCheckDeniedError,
  AiFiscalCheckService,
} from './ai-fiscal-check.service';
import { AiLiteQueryService } from './ai-lite-query.service';
import { AiPlanFeatures } from './ai-plan';
import { AiProposalDeniedError } from './ai-quotation-draft.service';
import { AiRequestUser } from './ai.types';

/**
 * Um aviso do resumo do dia: quantos, onde ver e a pergunta pronta para o
 * assistente ("Perguntar").
 */
export interface AiDailyItem {
  key: string;
  /** "attention" pede ação hoje; "info" é para acompanhar. */
  tone: 'attention' | 'info';
  count: number;
  title: string;
  detail?: string;
  href: string;
  ask?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Só o atraso recente: o legado migrado tem parcela aberta de anos atrás. */
const OVERDUE_WINDOW_DAYS = 30;
const REJECTION_WINDOW_DAYS = 7;

const TODAY_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
});

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

const shortDate = (iso: string) =>
  iso.split('-').reverse().slice(0, 2).join('/');

/**
 * O resumo do dia do assistente (15/12/2026): o assistente vai até a pessoa,
 * em vez de esperar a pergunta. São consultas fixas, sem o modelo e sem
 * gastar a cota. Cada aviso confere o recurso do plano e a permissão de quem
 * vê, como a consulta do chat; o que a pessoa não pode ver simplesmente não
 * aparece.
 */
@Injectable()
export class AiDailySummaryService {
  private readonly logger = new Logger(AiDailySummaryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly abacService: AbacService,
    private readonly lite: AiLiteQueryService,
    private readonly fiscal: AiFiscalCheckService,
  ) {}

  async summary(
    user: AiRequestUser,
    features: AiPlanFeatures,
    now = new Date(),
  ) {
    const parts: [string, boolean, () => Promise<AiDailyItem[]>][] = [
      ['follow-up', features.has('sales_follow_up'), () => this.followUp(user)],
      [
        'receivables',
        features.has('accounts_receivable'),
        () => this.installments(user, 'receivables', now),
      ],
      [
        'payables',
        features.has('accounts_payable'),
        () => this.installments(user, 'payables', now),
      ],
      ['cash', features.has('cash_control'), () => this.cash(user)],
      [
        'fiscal',
        features.has('nota_fiscal'),
        () => this.fiscalItems(user, now),
      ],
      ['setup', true, () => this.setup(user)],
    ];
    const results = await Promise.all(
      parts
        .filter(([, enabled]) => enabled)
        .map(([name, , run]) =>
          run().catch((error) => {
            // Sem permissão o aviso só não aparece; o resto vai ao log
            if (!isDenied(error)) {
              this.logger.warn(
                `Resumo do dia sem "${name}": ${error?.message ?? error}`,
              );
            }
            return [] as AiDailyItem[];
          }),
        ),
    );
    const items = results.flat();
    return {
      date: TODAY_FORMAT.format(now),
      items,
      attention: items.filter((item) => item.tone === 'attention').length,
    };
  }

  private async followUp(user: AiRequestUser): Promise<AiDailyItem[]> {
    const { due, expiring } = await this.lite.followUpToday(user);
    const items: AiDailyItem[] = [];
    if (due.count) {
      items.push({
        key: 'follow_up_due',
        tone: 'attention',
        count: due.count,
        title: plural(
          due.count,
          'orçamento para retomar hoje',
          'orçamentos para retomar hoje',
        ),
        detail: 'Próximo contato marcado para hoje ou já passado.',
        href: '/vendas/orcamentos?orderBy=nextContactAt',
        ask: 'Quem devo retomar hoje?',
      });
    }
    if (expiring.count) {
      items.push({
        key: 'quotations_expiring',
        tone: 'info',
        count: expiring.count,
        title: plural(
          expiring.count,
          'proposta vence em até 2 dias',
          'propostas vencem em até 2 dias',
        ),
        href: '/vendas/orcamentos',
        ask: 'Quais propostas vencem nos próximos dias?',
      });
    }
    return items;
  }

  /**
   * Parcelas em aberto vencidas nos últimos 30 dias e as que vencem hoje.
   * As permissões são as da consulta financeira do chat (fluxo e valores).
   */
  private async installments(
    user: AiRequestUser,
    entity: 'receivables' | 'payables',
    now: Date,
  ): Promise<AiDailyItem[]> {
    const [flow, values] = await Promise.all([
      this.abacService.hasPermission(user, 'view', 'financial:flow'),
      this.abacService.hasPermission(user, 'view', 'values:values'),
    ]);
    if (!flow || !values) return [];

    // O dia de São Paulo, à meia-noite UTC: a mesma conta do "vencido" do
    // chat (getFinancialInstallmentStatus)
    const today = new Date(`${TODAY_FORMAT.format(now)}T00:00:00.000Z`);
    const tomorrow = new Date(today.getTime() + DAY_MS);
    const windowStart = new Date(
      today.getTime() - OVERDUE_WINDOW_DAYS * DAY_MS,
    );
    const parentKey = entity === 'receivables' ? 'receivable' : 'payable';
    const open = {
      [parentKey]: {
        companyId: user.companyId,
        status: { not: 'CANCELED' },
      },
      status: { notIn: ['PAID', 'CANCELED', 'PROVISIONED'] },
      paidDate: null,
      provisionDate: null,
    };
    const model: any =
      entity === 'receivables'
        ? this.prisma.receivableInstallment
        : this.prisma.payableInstallment;
    const [overdue, dueToday] = await Promise.all([
      model.count({
        where: { ...open, dueDate: { gte: windowStart, lt: today } },
      }) as Promise<number>,
      model.count({
        where: { ...open, dueDate: { gte: today, lt: tomorrow } },
      }) as Promise<number>,
    ]);

    const receivable = entity === 'receivables';
    const href = receivable ? '/financeiro/a-receber' : '/financeiro/a-pagar';
    const items: AiDailyItem[] = [];
    if (overdue) {
      items.push({
        key: `${entity}_overdue`,
        tone: 'attention',
        count: overdue,
        title: receivable
          ? plural(overdue, 'recebimento atrasado', 'recebimentos atrasados')
          : plural(
              overdue,
              'conta a pagar atrasada',
              'contas a pagar atrasadas',
            ),
        detail: `Vencidos nos últimos ${OVERDUE_WINDOW_DAYS} dias.`,
        href,
        ask: receivable
          ? 'Quais recebimentos estão atrasados?'
          : 'Quais contas a pagar estão atrasadas?',
      });
    }
    if (dueToday) {
      items.push({
        key: `${entity}_due_today`,
        // O que a empresa paga hoje pede ação; o que recebe, acompanhamento
        tone: receivable ? 'info' : 'attention',
        count: dueToday,
        title: receivable
          ? plural(
              dueToday,
              'recebimento vence hoje',
              'recebimentos vencem hoje',
            )
          : plural(
              dueToday,
              'conta a pagar vence hoje',
              'contas a pagar vencem hoje',
            ),
        href,
        ask: receivable
          ? 'Quais recebimentos vencem hoje?'
          : 'Quais contas a pagar vencem hoje?',
      });
    }
    return items;
  }

  /**
   * Os primeiros passos da conta nova (o teste guiado): sem produto, sem
   * cliente ou sem orçamento, o resumo mostra o passo, para quem pode dá-lo.
   * A conta que já tem os cadastros não vê nada daqui.
   */
  private async setup(user: AiRequestUser): Promise<AiDailyItem[]> {
    const companyId = user.companyId;
    const [canProduct, canClient, canQuotation] = await Promise.all([
      this.abacService.hasPermission(
        user,
        'create',
        'product_settings:products',
      ),
      this.abacService.hasPermission(user, 'create', 'register:client'),
      this.abacService.hasPermission(user, 'create', 'sale:quotation'),
    ]);
    const [products, clients, quotations] = await Promise.all([
      canProduct || canQuotation
        ? this.prisma.product.count({ where: { companyId } })
        : -1,
      canClient ? this.prisma.client.count({ where: { companyId } }) : -1,
      canQuotation ? this.prisma.quotation.count({ where: { companyId } }) : -1,
    ]);

    const items: AiDailyItem[] = [];
    if (canProduct && products === 0) {
      items.push({
        key: 'setup_products',
        tone: 'info',
        count: 1,
        title: 'Cadastre os seus produtos',
        detail:
          'Com os produtos no cadastro, o assistente monta o orçamento a partir do pedido do cliente.',
        href: '/configuracoes/produtos',
        ask: 'Como cadastro um produto vendido por m²?',
      });
    }
    if (canClient && clients === 0) {
      items.push({
        key: 'setup_clients',
        tone: 'info',
        count: 1,
        title: 'Cadastre os seus clientes',
        href: '/cadastros/clientes',
        ask: 'Como cadastro um cliente?',
      });
    }
    // O primeiro orçamento só depois do primeiro produto
    if (canQuotation && quotations === 0 && products > 0) {
      items.push({
        key: 'setup_first_quotation',
        tone: 'info',
        count: 1,
        title: 'Monte o primeiro orçamento',
        detail:
          'Use o "Montar com IA" na tela de orçamentos: cole, grave ou fotografe o pedido do cliente.',
        href: '/vendas/orcamentos',
      });
    }
    return items;
  }

  private async cash(user: AiRequestUser): Promise<AiDailyItem[]> {
    const status = await this.lite.cashStatus(user);
    const forgotten = status.accounts.filter(
      (account) => account.forgottenOpenSince,
    );
    if (!forgotten.length) return [];
    const first = forgotten[0];
    return [
      {
        key: 'cash_forgotten_open',
        tone: 'attention',
        count: forgotten.length,
        title:
          forgotten.length === 1
            ? `Caixa ${first.name} aberto desde ${shortDate(String(first.forgottenOpenSince).slice(0, 10))}`
            : `${forgotten.length} caixas abertos de dias anteriores`,
        detail: 'Feche o caixa do dia anterior antes de abrir o de hoje.',
        href: '/financeiro/controle-de-caixa',
        ask: 'Como estão os caixas hoje?',
      },
    ];
  }

  private async fiscalItems(
    user: AiRequestUser,
    now: Date,
  ): Promise<AiDailyItem[]> {
    const [rejections, certificate] = await Promise.all([
      this.fiscal.recentRejections(user, now).catch(denied(null)),
      this.fiscal.certificateStatus(user, now).catch(denied(null)),
    ]);
    const items: AiDailyItem[] = [];

    const since = new Date(now.getTime() - REJECTION_WINDOW_DAYS * DAY_MS)
      .toISOString()
      .slice(0, 10);
    // As recusas da homologação são testes: não pedem ação
    const recent = (rejections?.rejections ?? []).filter(
      (note) => note.date >= since && note.environment === 'Produção',
    );
    if (recent.length) {
      items.push({
        key: 'invoice_rejections',
        tone: 'attention',
        count: recent.length,
        title: plural(
          recent.length,
          `nota recusada nos últimos ${REJECTION_WINDOW_DAYS} dias`,
          `notas recusadas nos últimos ${REJECTION_WINDOW_DAYS} dias`,
        ),
        href: '/nota-fiscal/emitir',
        ask: 'Por que minha última nota foi recusada?',
      });
    }

    // A conta que ainda não mandou o certificado: o primeiro passo da nota
    if (certificate?.status === 'MISSING') {
      items.push({
        key: 'setup_fiscal',
        tone: 'info',
        count: 1,
        title: 'Configure a nota fiscal',
        detail: 'Envie o certificado digital e confira os dados fiscais.',
        href: '/configuracoes/nota-fiscal',
        ask: 'A minha nota fiscal está configurada certo?',
      });
    }

    if (
      certificate?.status === 'EXPIRED' ||
      certificate?.status === 'EXPIRING'
    ) {
      const expired = certificate.status === 'EXPIRED';
      items.push({
        key: expired ? 'certificate_expired' : 'certificate_expiring',
        tone: 'attention',
        count: 1,
        title: expired
          ? `O certificado digital venceu em ${shortDate(certificate.expiresAt)}`
          : certificate.daysLeft === 0
            ? 'O certificado digital vence hoje'
            : `O certificado digital vence em ${plural(certificate.daysLeft, 'dia', 'dias')}`,
        detail: 'Sem o certificado em dia, a nota fiscal não é emitida.',
        href: '/configuracoes/nota-fiscal',
        ask: 'Como renovo o certificado digital?',
      });
    }
    return items;
  }
}

const isDenied = (error: unknown) =>
  error instanceof AiProposalDeniedError ||
  error instanceof AiFiscalCheckDeniedError;

/** A consulta sem permissão vira "nada a mostrar"; o resto segue o erro. */
const denied =
  <T>(fallback: T) =>
  (error: unknown): T => {
    if (isDenied(error)) return fallback;
    throw error;
  };
