import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { addMonths } from 'date-fns';
import { PrismaService } from 'nestjs-prisma';
import {
  CashActor,
  MissingCashDay,
  actorOfUser,
  brDay,
  dayRange,
  dayOf,
  findPostingRegister,
  postMovement,
  toReais,
  workdayEndOf,
} from '../cash-control/cash-ledger';
import {
  accountForMethod,
  cardInstallmentsOf,
  CashMethod,
  METHOD_LABEL,
  ReceiptPart,
  recordSaleReceipt,
  resolveParts,
  roundingOf,
} from '../cash-control/sale-receipt';
import { QuickSaleService } from '../../sale/quick-sale/quick-sale.service';
import { PlanControlService } from '../../plan/plan-control.service';
import { CashDayService } from '../cash-control/cash-day.service';
import { attachBreakageTitle } from '../cash-control/breakage-title';
import { NfceService } from '../../fiscal/nfce/nfce.service';
import { assertBelongsToCompany } from 'src/shared/tenant/company-scope';
import { accountCompaniesWhere } from '../utils/installment-list-filter';
import { buildSaleNfce, SaleNfceError } from './pdv-nfce';
import { QuotationFinancialService } from '../../sale/quotation/quotation-financial.service';
import { CreditCheckService } from '../../sale/quotation/credit-check.service';
import { saleReference } from '../../sale/quick-sale/quick-sale.rules';
import { cancelProjectOfQuotationInTx } from '../../production/production-follow';
import {
  BillSaleDto,
  CashSessionMovementDto,
  CloseCashSessionDto,
  CashFrontDto,
  OpenCashSessionDto,
  ReceiveSaleDto,
  RejectSaleDto,
} from './dto/pdv.dto';

type Tx = Prisma.TransactionClient;
type User = { userId: string; companyId: string; isAdmin?: boolean };

const bad = (message: string): never => {
  throw new BadRequestException(message);
};

const SALE_NOT_FOUND = 'Venda não encontrada';
const NO_SESSION = 'Nenhum caixa aberto';

const money = (cents: number) =>
  (cents / 100).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });

const partsOf = (value: unknown): ReceiptPart[] =>
  Array.isArray(value) ? (value as ReceiptPart[]) : [];

const sumParts = (parts: ReceiptPart[], method?: CashMethod) =>
  parts
    .filter((part) => !method || part.method === method)
    .reduce((total, part) => total + part.amount, 0);

/** O sinal do movimento da sessão no dinheiro da gaveta. */
const SIGN: Record<string, number> = {
  SALE: 1,
  SUPPLY: 1,
  WITHDRAWAL: -1,
  REVERSAL: -1,
};

const SESSION_INCLUDE = {
  cashFront: true,
  movements: { orderBy: { createdAt: 'asc' } },
} satisfies Prisma.CashSessionInclude;

type SessionRow = Prisma.CashSessionGetPayload<{
  include: typeof SESSION_INCLUDE;
}>;

const SALE_INCLUDE = {
  quotation: {
    select: {
      id: true,
      quotationNumber: true,
      clientId: true,
      series: { select: { code: true } },
      client: { select: { name: true, phone: true, mobile: true } },
      seller: { select: { name: true } },
    },
  },
} satisfies Prisma.PendingSaleInclude;

type SaleRow = Prisma.PendingSaleGetPayload<{ include: typeof SALE_INCLUDE }>;

/** O dinheiro que deve estar na gaveta: a abertura e as partes em dinheiro. */
const cashOnHand = (session: {
  openingBalance: number;
  movements: { kind: string; parts: unknown }[];
}) =>
  session.movements.reduce(
    (total, movement) =>
      total + sumParts(partsOf(movement.parts), 'CASH') * SIGN[movement.kind],
    session.openingBalance,
  );

/** O dia da sessão aberta num dia anterior (esquecida, FC-14), ou nulo. */
const staleDay = (session: { openedAt: Date }) => {
  const day = dayOf(session.openedAt);
  return day < dayOf(new Date()) ? day : null;
};

/**
 * A frente de caixa (FC-1 a FC-20): a sessão do operador, a sangria e o
 * suprimento, o fechamento que leva o recebido às contas e a fila das vendas
 * aprovadas. Valores em centavos; quem age é sempre o usuário da sessão.
 */
@Injectable()
export class PdvService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly quickSale: QuickSaleService,
    private readonly financial: QuotationFinancialService,
    private readonly credit: CreditCheckService,
    private readonly planControl: PlanControlService,
    private readonly cashDay?: CashDayService,
    private readonly nfce?: NfceService,
  ) {}

  /* ----------------------------------------------- NFC-e (20/11/2026) */

  /**
   * Se a NFC-e está ativa para a frente de caixa: o plano com nota fiscal e
   * o emissor pronto. Sem ela, o ícone fica apagado e diz o motivo.
   */
  async nfceStatus(user: User) {
    const { companyId } = user;
    const hasPlan = await this.planControl.hasFeature(companyId, 'nota_fiscal');
    if (!hasPlan || !this.nfce) {
      return {
        enabled: false,
        reason: 'A emissão de NFC-e faz parte dos planos com nota fiscal',
      };
    }
    try {
      // Pelo CNPJ da frente em que o operador está (LL-7)
      const session = await this.mySession(companyId, user.userId);
      await this.nfce.prepareStandalone(
        session?.cashFront.subCompanyId ?? companyId,
      );
      return { enabled: true, reason: null };
    } catch (error) {
      return {
        enabled: false,
        reason:
          error?.message ||
          'A NFC-e não está configurada: ative em Configurações › Nota fiscal',
      };
    }
  }

  /**
   * Emite a NFC-e da venda recebida inteira (sempre à mão, pelo CNPJ da
   * frente que recebeu a venda, LL-7; CPF opcional). Os itens levam o cadastro fiscal dos
   * produtos; os pagamentos, as formas recebidas no caixa.
   */
  async emitNfce(user: User, id: string, dto: { cpf?: string }) {
    if (!this.nfce) bad('A emissão de NFC-e não está disponível');
    const sale = await this.prisma.pendingSale.findFirst({
      where: { id, companyId: user.companyId, cancelled: false },
      select: {
        id: true,
        quotationId: true,
        total: true,
        paid: true,
        parts: true,
      },
    });
    if (!sale) throw new NotFoundException(SALE_NOT_FOUND);
    const emitter = await this.saleEmitter(user.companyId, sale.id);
    const existing = await this.prisma.nfce.findFirst({
      where: {
        companyId: { in: [...new Set([user.companyId, emitter])] },
        quotationId: sale.quotationId,
        status: {
          in: ['AUTHORIZED', 'PROCESSING', 'PENDING', 'CONTINGENCY', 'UNKNOWN'],
        },
      },
      select: { id: true },
    });
    if (existing) bad('Esta venda já tem NFC-e');
    const defaults = await this.nfce.prepareStandalone(emitter);
    const products = await this.prisma.quotationProduct.findMany({
      where: { quotationId: sale.quotationId },
      orderBy: { createdAt: 'asc' },
      select: {
        quantity: true,
        finalValue: true,
        description: true,
        productId: true,
        product: {
          select: { name: true, code: true, fiscalData: true },
        },
      },
    });
    const parts = partsOf(sale.parts);
    const conditions = await this.prisma.paymentCondition.findMany({
      where: {
        id: {
          in: parts
            .map((part) => part.paymentConditionId)
            .filter((value): value is string => !!value),
        },
      },
      select: { id: true, paymentMethod: { select: { code: true } } },
    });
    const methodOf = new Map(
      conditions.map((row) => [row.id, row.paymentMethod?.code ?? null]),
    );
    let body;
    try {
      body = buildSaleNfce({
        quotationId: sale.quotationId,
        saleTotal: sale.total,
        items: products.map((row) => {
          const fiscal = row.product?.fiscalData;
          return {
            productId: row.productId,
            name: row.description || row.product?.name || 'Item',
            code: row.product?.code ?? null,
            quantity: row.quantity,
            finalValue: Math.round(row.finalValue ?? 0),
            fiscal: fiscal ?? null,
          };
        }),
        parts: parts.map((part) => ({
          method: part.method,
          amount: part.amount,
          methodCode: part.paymentConditionId
            ? methodOf.get(part.paymentConditionId)
            : null,
        })),
        cpf: dto.cpf,
        naturezaOperacao: defaults.naturezaOperacao,
        informacoesComplementares: defaults.informacoesComplementares,
      });
    } catch (error) {
      if (error instanceof SaleNfceError) bad(error.message);
      throw error;
    }
    const nfce = await this.nfce.emit(emitter, body);
    return {
      id: nfce?.id,
      status: nfce?.status,
      numero: nfce?.numero ?? null,
    };
  }

  /**
   * A empresa (CNPJ) que emite a NFC-e da venda (LL-7): a da frente de caixa
   * que recebeu por último. Frente sem empresa, ou venda sem recebimento no
   * caixa: a principal.
   */
  private async saleEmitter(companyId: string, saleId: string) {
    const receipt = await this.prisma.cashSessionMovement.findFirst({
      where: { pendingSaleId: saleId, kind: 'SALE', session: { companyId } },
      orderBy: { createdAt: 'desc' },
      select: {
        session: { select: { cashFront: { select: { subCompanyId: true } } } },
      },
    });
    return receipt?.session.cashFront.subCompanyId ?? companyId;
  }

  /** As empresas (CNPJ) da conta: a NFC-e pode ter saído por qualquer uma. */
  private async accountCompanyIds(companyId: string) {
    const rows = await this.prisma.company.findMany({
      where: accountCompaniesWhere(companyId),
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  actorOf(user: { userId?: string; companyId: string }) {
    return actorOfUser(this.prisma, user);
  }

  /* -------------------------------------------------------- cadastro */

  /** A conta da gaveta: a do cadastro, ou a primeira conta Caixa ativa. */
  private async drawerAccount(
    companyId: string,
    drawerAccountId: string | null,
  ) {
    if (drawerAccountId) {
      const chosen = await this.prisma.bankAccount.findFirst({
        where: { id: drawerAccountId, companyId, isActive: true },
        select: { id: true, name: true, kind: true },
      });
      if (chosen) return chosen;
    }
    return this.prisma.bankAccount.findFirst({
      where: { companyId, isActive: true, kind: 'CASH' },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, kind: true },
    });
  }

  /**
   * As frentes da empresa. A primeira nasce sozinha ("Caixa 1", padrão,
   * conferência simples, sem tolerância, R$ 1,00 de arredondamento). O
   * cadastro muda pela rota da frente (FC-15).
   */
  private async fronts(companyId: string) {
    const fronts = await this.prisma.cashFront.findMany({
      where: { companyId, isActive: true },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    if (fronts.length) return fronts;
    const drawer = await this.drawerAccount(companyId, null);
    return [
      await this.prisma.cashFront.create({
        data: {
          companyId,
          name: 'Caixa 1',
          isDefault: true,
          drawerAccountId: drawer?.id ?? null,
        },
      }),
    ];
  }

  /**
   * Quem pode abrir e movimentar a frente (Lista Lite 19/11, item 2): a lista
   * vazia é de todos com a permissão; o administrador passa sempre.
   */
  private canOperate(front: { userIds?: string[] | null }, user: User) {
    return (
      !!user.isAdmin ||
      !front.userIds?.length ||
      front.userIds.includes(user.userId)
    );
  }

  /* ---------------------------------------------------------- leitura */

  private sessionView(
    session: SessionRow,
    accounts: Map<string, string>,
    // O orçamento de cada venda recebida, para reimprimir o comprovante
    // depois de recebida (Lista Lite 19/11, item 13)
    saleQuotations: Map<string, string> = new Map(),
  ) {
    return {
      id: session.id,
      number: session.number,
      cashFrontId: session.cashFrontId,
      name: session.cashFront.name,
      operator: session.operatorName,
      openedAt: session.openedAt.toISOString(),
      openingBalance: session.openingBalance,
      status: session.status,
      blindCount: session.cashFront.blindCount,
      shortageTolerance: session.cashFront.shortageTolerance,
      roundingType: session.cashFront.roundingType,
      roundingLimit: session.cashFront.roundingLimit,
      // Aberta num dia anterior: só fecha (FC-14)
      stale: session.status === 'OPEN' && !!staleDay(session),
      closedBy: session.closedByName ?? undefined,
      closingNote: session.closingNote ?? undefined,
      movements: session.movements.map((movement) => ({
        id: movement.id,
        kind: movement.kind,
        description: movement.description,
        createdAt: movement.createdAt.toISOString(),
        reason: movement.reason ?? undefined,
        responsible: movement.responsibleName ?? undefined,
        account: movement.bankAccountId
          ? accounts.get(movement.bankAccountId)
          : undefined,
        bankAccountId: movement.bankAccountId ?? undefined,
        discount: movement.discount || undefined,
        // A venda do recebimento: para a NFC-e (20/11/2026)
        saleId: movement.pendingSaleId ?? undefined,
        quotationId: movement.pendingSaleId
          ? (saleQuotations.get(movement.pendingSaleId) ?? undefined)
          : undefined,
        parts: partsOf(movement.parts).map((part) => ({
          method: part.method,
          paymentConditionId: part.paymentConditionId,
          bankAccountId: part.bankAccountId ?? null,
          amount: part.amount,
          // Cartão parcelado (02/01/2027): em quantas vezes, para a tela
          // mostrar "4x de R$ 250,00", e se ficou em parcelas no a receber
          // (fora do movimento do fechamento)
          ...(cardInstallmentsOf(part) > 1
            ? { installments: cardInstallmentsOf(part) }
            : {}),
          ...(part.provisioned ? { provisioned: true } : {}),
        })),
      })),
    };
  }

  private async accountNames(companyId: string) {
    const accounts = await this.prisma.bankAccount.findMany({
      where: { companyId },
      select: { id: true, name: true },
    });
    return new Map(accounts.map((account) => [account.id, account.name]));
  }

  /** Quem atende a venda: "Caixa 2 · Paulo Mendes", com a sessão aberta. */
  private async claimers(ids: (string | null)[]) {
    const wanted = [...new Set(ids.filter((id): id is string => !!id))];
    if (!wanted.length) return new Map<string, string>();
    const sessions = await this.prisma.cashSession.findMany({
      where: { id: { in: wanted }, status: 'OPEN' },
      select: {
        id: true,
        operatorName: true,
        cashFront: { select: { name: true } },
      },
    });
    return new Map(
      sessions.map((session) => [
        session.id,
        `${session.cashFront.name} · ${session.operatorName}`,
      ]),
    );
  }

  private saleView(
    sale: SaleRow,
    claimers: Map<string, string>,
    receivedHere?: Set<string>,
  ) {
    const client = sale.quotation.client;
    return {
      id: sale.id,
      quotationId: sale.quotationId,
      reference: saleReference(sale.quotation),
      client: client?.name ?? '',
      // Tudo o que entrou foi neste caixa aberto: quem opera cancela sem a
      // permissão "Cancelar venda paga" (D3)
      receivedHere: receivedHere?.has(sale.id) ?? false,
      // Para o "Faturar para o cliente" já vir com ele (Lista Lite 19/11, 11)
      clientId: sale.quotation.clientId ?? null,
      seller: sale.quotation.seller?.name ?? '',
      kind: sale.kind,
      total: sale.total,
      paid: sale.paid,
      delivered: sale.delivered,
      approvedAt: sale.approvedAt.toISOString(),
      goesToCash: sale.goesToCash,
      claimedBy: sale.claimedSessionId
        ? (claimers.get(sale.claimedSessionId) ?? null)
        : null,
      billing: sale.billing ?? null,
      ready: sale.ready,
      readyAt: sale.readyAt?.toISOString() ?? null,
      phone: client?.mobile || client?.phone || null,
    };
  }

  private async mySession(companyId: string, userId: string) {
    return this.prisma.cashSession.findFirst({
      where: { companyId, operatorId: userId, status: 'OPEN' },
      include: SESSION_INCLUDE,
    });
  }

  /**
   * As vendas com valor recebido só na sessão `sessionId` (a aberta do
   * operador): o cancelamento delas não pede "Cancelar venda paga" (D3).
   */
  private async receivedHereOf(
    sales: { id: string; paid: number }[],
    sessionId: string | null | undefined,
  ) {
    const paid = sales.filter((sale) => sale.paid > 0).map((sale) => sale.id);
    if (!sessionId || !paid.length) return new Set<string>();
    const movements = await this.prisma.cashSessionMovement.findMany({
      where: { pendingSaleId: { in: paid }, kind: 'SALE' },
      select: { pendingSaleId: true, sessionId: true },
    });
    const elsewhere = new Set(
      movements
        .filter((movement) => movement.sessionId !== sessionId)
        .map((movement) => movement.pendingSaleId),
    );
    return new Set(paid.filter((id) => !elsewhere.has(id)));
  }

  /**
   * O estado da frente de caixa: a sessão do operador (aberta, ou a última
   * fechada) e a fila. A fila tem as vendas a receber e as que aguardam
   * retirada; as faturadas para o cliente ficam como registro até o
   * fechamento do caixa que faturou (FC-4).
   */
  async state(user: User) {
    await this.fronts(user.companyId);
    const session =
      (await this.mySession(user.companyId, user.userId)) ??
      (await this.prisma.cashSession.findFirst({
        where: { companyId: user.companyId, operatorId: user.userId },
        orderBy: { openedAt: 'desc' },
        include: SESSION_INCLUDE,
      }));
    const open = await this.prisma.cashSession.findMany({
      where: { companyId: user.companyId, status: 'OPEN' },
      select: { id: true },
    });
    const sales = await this.prisma.pendingSale.findMany({
      where: {
        companyId: user.companyId,
        path: 'POS',
        cancelled: false,
        OR: [
          { goesToCash: true, delivered: false },
          {
            goesToCash: false,
            billedSessionId: { in: open.map((row) => row.id) },
          },
        ],
      },
      include: SALE_INCLUDE,
      orderBy: { approvedAt: 'asc' },
    });
    const claimers = await this.claimers(sales.map((s) => s.claimedSessionId));
    const receivedHere = await this.receivedHereOf(
      sales,
      session?.status === 'OPEN' ? session.id : null,
    );
    // Os caixas de outros operadores esquecidos abertos de um dia anterior:
    // quem tem a permissão de fechar fecha, com justificativa (FC-14)
    const forgotten = await this.prisma.cashSession.findMany({
      where: {
        companyId: user.companyId,
        status: 'OPEN',
        operatorId: { not: user.userId },
        openedAt: { lt: dayRange(dayOf(new Date())).gte },
      },
      include: SESSION_INCLUDE,
      orderBy: { openedAt: 'asc' },
    });
    const accounts = await this.accountNames(user.companyId);
    const saleIds = (session?.movements ?? [])
      .map((movement) => movement.pendingSaleId)
      .filter((id): id is string => !!id);
    const saleRows = saleIds.length
      ? await this.prisma.pendingSale.findMany({
          where: { id: { in: saleIds }, companyId: user.companyId },
          select: {
            id: true,
            quotationId: true,
            total: true,
            paid: true,
            quotation: { select: { clientId: true } },
          },
        })
      : [];
    const saleQuotations = new Map(
      saleRows.map((row) => [row.id, row.quotationId] as [string, string]),
    );
    // A NFC-e de cada venda recebida (20/11/2026): a última emitida, e se a
    // venda já foi recebida inteira (só então a nota sai)
    const nfces = saleRows.length
      ? await this.prisma.nfce.findMany({
          where: {
            companyId: { in: await this.accountCompanyIds(user.companyId) },
            quotationId: { in: saleRows.map((row) => row.quotationId) },
          },
          orderBy: { createdAt: 'desc' },
          select: { id: true, quotationId: true, status: true, numero: true },
        })
      : [];
    const saleNfce = new Map(
      saleRows.map((row) => {
        const nfce = nfces.find((item) => item.quotationId === row.quotationId);
        return [
          row.id,
          {
            paidInFull: row.paid >= row.total,
            // O cliente da venda, para a NFC-e já sair com o CPF dele (02/12)
            clientId: row.quotation?.clientId ?? null,
            nfce: nfce
              ? { id: nfce.id, status: nfce.status, numero: nfce.numero }
              : null,
          },
        ];
      }),
    );
    return {
      session: session
        ? (() => {
            const view = this.sessionView(session, accounts, saleQuotations);
            return {
              ...view,
              movements: view.movements.map((movement, index) => {
                const saleId = session.movements[index]?.pendingSaleId;
                return saleId && saleNfce.has(saleId)
                  ? { ...movement, ...saleNfce.get(saleId) }
                  : movement;
              }),
            };
          })()
        : null,
      sales: sales.map((sale) => this.saleView(sale, claimers, receivedHere)),
      openCashFronts: open.length,
      // O aviso antes do bloqueio do dia seguinte (FC-14)
      workdayEnd: await workdayEndOf(this.prisma, user.companyId),
      forgotten: forgotten.map((row) => this.sessionView(row, accounts)),
    };
  }

  /* ----------------------------------------------------------- sessão */

  /**
   * Abre a sessão do operador com o troco da gaveta. Uma sessão aberta por
   * frente e por operador; sem frente escolhida, a primeira livre, e com
   * todas ocupadas nasce a próxima ("Caixa 2"), com o cadastro da padrão.
   */
  async openSession(user: User, dto: OpenCashSessionDto, actor: CashActor) {
    const mine = await this.mySession(user.companyId, user.userId);
    if (mine) {
      const day = staleDay(mine);
      bad(
        day
          ? `Seu caixa de ${brDay(day)} ainda está aberto: feche-o antes de abrir outro`
          : 'Você já tem um caixa aberto: feche-o antes de abrir outro',
      );
    }
    const fronts = await this.fronts(user.companyId);
    const busy = await this.prisma.cashSession.findMany({
      where: { companyId: user.companyId, status: 'OPEN' },
      select: { cashFrontId: true, operatorName: true, openedAt: true },
    });
    // Só as frentes liberadas para quem abre (item 2)
    const allowed = fronts.filter((item) => this.canOperate(item, user));
    if (dto.cashFrontId) {
      const chosen = fronts.find((item) => item.id === dto.cashFrontId);
      if (!chosen) bad('Frente de caixa não encontrada');
      if (!this.canOperate(chosen, user)) {
        bad('Esta frente de caixa não está liberada para você');
      }
    } else if (!allowed.length) {
      bad(
        'Nenhuma frente de caixa está liberada para você: peça a quem configura a frente de caixa',
      );
    }
    let front = dto.cashFrontId
      ? allowed.find((item) => item.id === dto.cashFrontId)
      : allowed.find(
          (item) => !busy.some((row) => row.cashFrontId === item.id),
        );
    // Com frentes restritas, não cria outra: as liberadas estão ocupadas
    if (
      !front &&
      !dto.cashFrontId &&
      fronts.some((item) => item.userIds?.length)
    ) {
      bad('As frentes de caixa liberadas para você já estão abertas');
    }
    const occupied = busy.find((row) => row.cashFrontId === front?.id);
    // FC-14: a sessão de outro dia ainda aberta na frente também bloqueia
    if (occupied) {
      const day = staleDay(occupied);
      bad(
        day
          ? `Este caixa ficou aberto em ${brDay(day)} por ${occupied.operatorName}: quem tem a permissão fecha o caixa esquecido, com justificativa`
          : `Este caixa já está aberto por ${occupied.operatorName}`,
      );
    }
    if (!front) {
      const model = fronts[0];
      front = await this.prisma.cashFront.create({
        data: {
          companyId: user.companyId,
          name: `Caixa ${fronts.length + 1}`,
          blindCount: model.blindCount,
          shortageTolerance: model.shortageTolerance,
          roundingType: model.roundingType,
          roundingLimit: model.roundingLimit,
          drawerAccountId: model.drawerAccountId,
        },
      });
    }
    // Ligar a frente de caixa liga o controle de caixa na gaveta (CX-1)
    const controlEnabled = await this.enableDrawerControl(
      user.companyId,
      front.drawerAccountId,
    );
    const last = await this.prisma.cashSession.aggregate({
      where: { companyId: user.companyId },
      _max: { number: true },
    });
    const created = await this.prisma.cashSession.create({
      data: {
        companyId: user.companyId,
        cashFrontId: front.id,
        number: (last._max.number ?? 0) + 1,
        operatorId: actor.id,
        operatorName: actor.name,
        openingBalance: dto.openingBalance,
      },
      include: SESSION_INCLUDE,
    });
    return { ...this.sessionView(created, new Map()), controlEnabled };
  }

  /**
   * Liga o controle de caixa na conta da gaveta (CX-1): a frente de caixa
   * entrega o dinheiro nela, conferido no caixa do dia. Devolve o nome da
   * conta quando ligou, para a tela avisar.
   */
  private async enableDrawerControl(
    companyId: string,
    drawerAccountId: string | null,
  ) {
    const drawer = await this.drawerAccount(companyId, drawerAccountId);
    if (!drawer) return null;
    const account = await this.prisma.bankAccount.findUnique({
      where: { id: drawer.id },
      select: { cashControl: true },
    });
    if (account?.cashControl) return null;
    await this.prisma.bankAccount.update({
      where: { id: drawer.id },
      data: { cashControl: true },
    });
    return drawer.name;
  }

  /**
   * A sessão aberta do operador (ou qualquer uma, para o administrador). A
   * esquecida de outro dia, quem tem a permissão de fechar também fecha
   * (destravamento, FC-14).
   */
  private async ownSession(
    user: User,
    id: string,
    options: { forgotten?: boolean } = {},
  ) {
    const session = await this.prisma.cashSession.findFirst({
      where: { id, companyId: user.companyId },
      include: SESSION_INCLUDE,
    });
    if (!session) throw new NotFoundException('Caixa não encontrado');
    if (
      session.operatorId !== user.userId &&
      !user.isAdmin &&
      !(options.forgotten && staleDay(session))
    ) {
      throw new ForbiddenException('Este caixa é de outro operador');
    }
    if (session.status !== 'OPEN') bad(NO_SESSION);
    return session;
  }

  /**
   * Abre o caixa do dia da conta com controle que não tem nenhum aberto
   * (CX-0): é o sistema que lança, então não recusa. Se a abertura não for
   * possível (o dia já fechou), o lançamento entra direto na conta.
   */
  private async ensureCashDay(
    companyId: string,
    bankAccountId: string,
    date: Date,
  ) {
    const account = await this.prisma.bankAccount.findUnique({
      where: { id: bankAccountId },
      select: { cashControl: true, kind: true },
    });
    if (!account?.cashControl || account.kind === 'CARD' || !this.cashDay) {
      return;
    }
    if (await findPostingRegister(this.prisma, bankAccountId, date)) return;
    await this.cashDay
      .open(companyId, { bankAccountId }, { id: null, name: 'Sistema' })
      .catch(() => undefined);
  }

  /** FC-14: o caixa de um dia anterior ainda aberto não lança; fecha antes. */
  private assertCurrent(session: { openedAt: Date }) {
    const day = staleDay(session);
    if (day) {
      bad(
        `O caixa de ${brDay(day)} ainda está aberto: feche-o antes de lançar`,
      );
    }
  }

  private missingDay(error: unknown, what: string): never {
    if (error instanceof MissingCashDay) bad(`${error.message}: ${what}`);
    throw error;
  }

  /**
   * Sangria ou suprimento (FC-8): dinheiro mudando de lugar, com motivo e
   * responsável, fora do resultado (CX-5). A sangria chega à conta aguardando
   * a aprovação do caixa principal, como o dinheiro do fechamento (CX-4).
   */
  async movement(
    user: User,
    id: string,
    dto: CashSessionMovementDto,
    actor: CashActor,
  ) {
    const session = await this.ownSession(user, id);
    this.assertCurrent(session);
    // Transferência (PAD-1, decidida em 02/10/2026; 14/11): a antiga
    // sangria e o suprimento são dinheiro mudando de lugar entre a gaveta e
    // uma conta. O motivo é opcional; o responsável fica sempre
    if (!dto.amount || dto.amount <= 0) bad('Informe o valor');
    const account = dto.bankAccountId
      ? await this.prisma.bankAccount.findFirst({
          where: {
            id: dto.bankAccountId,
            companyId: user.companyId,
            isActive: true,
          },
          select: { id: true, name: true, kind: true },
        })
      : await this.drawerAccount(
          user.companyId,
          session.cashFront.drawerAccountId,
        );
    if (!account) bad('Escolha a conta de origem ou destino do dinheiro');
    if (account.kind === 'CARD') {
      bad('A conta da operadora de cartão não recebe nem entrega dinheiro');
    }
    const withdrawal = dto.kind === 'WITHDRAWAL';
    if (withdrawal && dto.amount > cashOnHand(session)) {
      bad('A transferência não pode passar do dinheiro em gaveta');
    }
    const reason = dto.reason?.trim() || null;
    try {
      await this.prisma.$transaction(async (tx) => {
        await postMovement(tx, {
          bankAccountId: account.id,
          type: withdrawal ? 'TRANSFER_INCOME' : 'TRANSFER_OUTCOME',
          amount: toReais(dto.amount),
          description: `Transferência ${withdrawal ? 'do' : 'para o'} caixa FC nº ${session.number}`,
          date: new Date(),
          reason,
          awaitingApproval: withdrawal && account.kind === 'CASH',
          responsible: actor,
        });
        await tx.cashSessionMovement.create({
          data: {
            sessionId: session.id,
            kind: dto.kind,
            description: withdrawal
              ? `Transferência → ${account.name}`
              : `Transferência ← ${account.name}`,
            parts: [{ method: 'CASH', amount: dto.amount }],
            reason,
            responsibleId: actor.id,
            responsibleName: actor.name,
            bankAccountId: account.id,
          },
        });
      });
    } catch (error) {
      this.missingDay(error, 'a transferência lança nele');
    }
    return this.sessionView(
      await this.ownSession(user, id),
      await this.accountNames(user.companyId),
    );
  }

  /**
   * Fecha a sessão (FC-7, 4.2): a diferença entre o esperado e o contado é
   * quebra no nome do operador, salvo dentro da tolerância. O recebido vai
   * às contas, um movimento por forma ("Fechamento FC nº N · forma"): o
   * dinheiro contado, menos o que fica na gaveta, na conta Caixa aguardando
   * aprovação; PIX no banco; cartão na operadora pelo valor cheio (FC-10).
   * O cartão parcelado que ficou em parcelas provisionadas no a receber
   * (02/01/2027) não entra nesse movimento: cada parcela entra na conta
   * quando é compensada.
   */
  async close(
    user: User,
    id: string,
    dto: CloseCashSessionDto,
    actor: CashActor,
  ) {
    const session = await this.ownSession(user, id, { forgotten: true });
    const keep = dto.keep ?? 0;
    if (keep < 0 || keep > dto.countedCash) {
      bad('O valor que fica na gaveta não pode passar do contado');
    }
    const note = dto.note?.trim() ?? '';
    const expected = cashOnHand(session);
    const difference = dto.countedCash - expected;
    const tolerance = session.cashFront.shortageTolerance;
    const posted =
      difference !== 0 &&
      (tolerance === null || Math.abs(difference) > tolerance);
    if (posted && !note) bad('A contagem não bate: explique a diferença');
    // Fechar o caixa esquecido de outro operador pede justificativa; a
    // diferença fica no nome de quem operava (FC-14)
    if (session.operatorId !== actor.id && !note) {
      bad('Informe a justificativa do fechamento do caixa de outro operador');
    }

    // PIX e cartão por conta: o recebido menos o estornado
    const byAccount = new Map<
      string,
      {
        method: CashMethod;
        bankAccountId: string;
        amount: number;
        net: number;
      }
    >();
    const received = session.movements
      .filter(
        (movement) => movement.kind === 'SALE' || movement.kind === 'REVERSAL',
      )
      .flatMap((movement) =>
        partsOf(movement.parts).map((part) => ({ part, kind: movement.kind })),
      );
    // A taxa da operadora de cada forma de cartão, na linha das parcelas da
    // venda (FC-10, 4.1.4); sem a linha, a de 1x. Só previsão: a taxa de
    // verdade é a da liquidação
    const cardParts = received
      .map(({ part }) => part)
      .filter((part) => part.method === 'CARD');
    const rates = new Map(
      (
        await this.prisma.installment.findMany({
          where: {
            paymentConditionId: {
              in: [
                ...new Set(cardParts.map((part) => part.paymentConditionId)),
              ],
            },
            installment: {
              in: [
                ...new Set([
                  1,
                  ...cardParts.map((part) => part.installments ?? 1),
                ]),
              ],
            },
          },
          select: {
            paymentConditionId: true,
            installment: true,
            operatorFeeRate: true,
          },
        })
      ).map((row) => [
        `${row.paymentConditionId}:${row.installment}`,
        row.operatorFeeRate,
      ]),
    );
    const rateOf = (part: ReceiptPart) =>
      rates.get(`${part.paymentConditionId}:${part.installments ?? 1}`) ??
      rates.get(`${part.paymentConditionId}:1`) ??
      0;
    // PIX e cartão gravados sem conta: a conta da forma, como no
    // recebimento (CX-2 revista, 4.1.2); sem nenhuma, o fechamento diz qual
    // forma falta, em vez de o valor sumir
    const fallbackAccount = new Map<string, string | null>();
    for (const { part } of received) {
      if (part.method === 'CASH' || part.bankAccountId) continue;
      const method = `${part.method}:${part.paymentConditionId}`;
      if (!fallbackAccount.has(method)) {
        fallbackAccount.set(
          method,
          await accountForMethod(
            this.prisma,
            user.companyId,
            part.paymentConditionId,
            part.method,
          ),
        );
      }
      if (!fallbackAccount.get(method)) {
        bad(
          `Nenhuma conta ativa recebe ${METHOD_LABEL[part.method]}: cadastre-a em Contas bancárias para fechar o caixa`,
        );
      }
    }
    // O cartão parcelado já está no a receber, em parcelas provisionadas:
    // fica fora do movimento do fechamento e aparece à parte no resumo
    const inInstallments = new Map<string, number>();
    for (const { part, kind } of received) {
      if (part.method === 'CASH') continue;
      const bankAccountId =
        part.bankAccountId ??
        (fallbackAccount.get(
          `${part.method}:${part.paymentConditionId}`,
        ) as string);
      if (part.provisioned) {
        inInstallments.set(
          bankAccountId,
          (inInstallments.get(bankAccountId) ?? 0) + part.amount * SIGN[kind],
        );
        continue;
      }
      const key = `${part.method}:${bankAccountId}`;
      const row = byAccount.get(key) ?? {
        method: part.method,
        bankAccountId,
        amount: 0,
        net: 0,
      };
      row.amount += part.amount * SIGN[kind];
      const rate = part.method === 'CARD' ? rateOf(part) : 0;
      row.net += Math.round(part.amount * (1 - rate / 100)) * SIGN[kind];
      byAccount.set(key, row);
    }
    const cashOut = dto.countedCash - keep;
    const cashTransfer = posted ? cashOut - difference : cashOut;
    const drawer = await this.drawerAccount(
      user.companyId,
      session.cashFront.drawerAccountId,
    );
    if (!drawer && (cashTransfer !== 0 || posted)) {
      bad(
        'Cadastre a conta Caixa (gaveta) em Contas bancárias para fechar a frente de caixa',
      );
    }
    const names = await this.accountNames(user.companyId);
    const transfers: {
      method: CashMethod;
      amount: number;
      bankAccountId: string;
      destination: string;
      pending?: boolean;
      // Cartão: o líquido previsto pela taxa da forma (FC-10)
      net?: number;
    }[] = [];
    const date = new Date();
    // O dinheiro a aprovar e a quebra do fechamento andam juntos (4.1.3): o
    // Controle de caixa mostra um pedido só, com a quebra como detalhe
    const closingLink = randomUUID();
    // O dia das contas que recebem o fechamento (CX-0, 4.1.1): o que o
    // sistema faz sozinho não trava ninguém. Sem caixa aberto, o sistema abre
    // o do dia; se nem isso der, o lançamento entra direto na conta
    const targets = new Set(
      [...byAccount.values()].map((row) => row.bankAccountId),
    );
    if (drawer && (cashTransfer !== 0 || posted)) targets.add(drawer.id);
    for (const bankAccountId of targets) {
      await this.ensureCashDay(user.companyId, bankAccountId, date);
    }
    try {
      await this.prisma.$transaction(
        async (tx) => {
          const post = (
            bankAccountId: string,
            amount: number,
            description: string,
            extra: Partial<Parameters<typeof postMovement>[1]> = {},
          ) =>
            postMovement(tx, {
              bankAccountId,
              type: amount > 0 ? 'TRANSFER_INCOME' : 'TRANSFER_OUTCOME',
              amount: toReais(Math.abs(amount)),
              description,
              date,
              responsible: actor,
              withoutRegisterFallback: true,
              ...extra,
            });
          if (drawer && cashTransfer !== 0) {
            await post(
              drawer.id,
              cashTransfer,
              `Fechamento FC nº ${session.number} · Dinheiro`,
              { awaitingApproval: cashTransfer > 0, linkedId: closingLink },
            );
            transfers.push({
              method: 'CASH',
              amount: cashTransfer,
              bankAccountId: drawer.id,
              destination: drawer.name,
              pending: cashTransfer > 0,
            });
          }
          if (drawer && posted) {
            // A quebra fica no nome de quem operava
            const operator = {
              id: session.operatorId,
              name: session.operatorName,
            };
            const breakage = await postMovement(tx, {
              bankAccountId: drawer.id,
              type: difference < 0 ? 'OUTCOME' : 'INCOME',
              kind: difference < 0 ? 'SHORTAGE' : 'OVERAGE',
              amount: toReais(Math.abs(difference)),
              description: `Diferença da contagem · FC nº ${session.number}`,
              date,
              reason: note,
              withoutRegisterFallback: true,
              linkedId: closingLink,
              responsible: operator,
            });
            // E vira conta paga em "Quebra de caixa": aparece no fluxo e nos
            // relatórios (01/01/2027)
            await attachBreakageTitle(tx, {
              companyId: user.companyId,
              transactionId: breakage.id,
              type: difference < 0 ? 'OUTCOME' : 'INCOME',
              amount: toReais(Math.abs(difference)),
              date,
              bankAccountId: drawer.id,
              source: `FC nº ${session.number}`,
              note,
              actor: operator,
              origin: 'Lançada pelo fechamento da frente de caixa',
            });
          }
          for (const row of byAccount.values()) {
            if (!row.amount) continue;
            await post(
              row.bankAccountId,
              row.amount,
              `Fechamento FC nº ${session.number} · ${METHOD_LABEL[row.method]}`,
            );
            transfers.push({
              method: row.method,
              amount: row.amount,
              bankAccountId: row.bankAccountId,
              destination: names.get(row.bankAccountId) ?? '',
              ...(row.method === 'CARD' ? { net: row.net } : {}),
            });
          }
          await tx.cashSession.update({
            where: { id: session.id },
            data: {
              status: 'CLOSED',
              closedAt: date,
              countedCash: dto.countedCash,
              keep,
              expected,
              difference,
              closingNote: note || null,
              closedById: actor.id,
              closedByName: actor.name,
            },
          });
          // A reserva das vendas que este caixa puxou e não recebeu se solta
          await tx.pendingSale.updateMany({
            where: { claimedSessionId: session.id, paid: 0 },
            data: { claimedSessionId: null },
          });
        },
        { timeout: 20000 },
      );
    } catch (error) {
      this.missingDay(error, 'o fechamento da frente de caixa lança nele');
    }
    const billed = await this.prisma.pendingSale.findMany({
      where: { billedSessionId: session.id, cancelled: false },
      include: SALE_INCLUDE,
    });
    return {
      note: note || undefined,
      countedCash: dto.countedCash,
      expected,
      difference,
      posted,
      keep,
      transfers,
      // O cartão parcelado deste caixa, por conta: está no Fluxo financeiro
      // em parcelas provisionadas, e não foi lançado na conta
      installmentCards: [...inInstallments.entries()]
        .filter(([, amount]) => amount !== 0)
        .map(([bankAccountId, amount]) => ({
          amount,
          bankAccountId,
          destination: names.get(bankAccountId) ?? '',
        })),
      billed: billed.map((sale) => ({
        reference: saleReference(sale.quotation),
        client: sale.quotation.client?.name ?? '',
        total: sale.total,
        billing: sale.billing ?? '',
      })),
    };
  }

  /* ------------------------------------------------------------- fila */

  private async sale(companyId: string, id: string) {
    const sale = await this.prisma.pendingSale.findFirst({
      where: { id, companyId, path: 'POS', cancelled: false },
      include: SALE_INCLUDE,
    });
    if (!sale) throw new NotFoundException(SALE_NOT_FOUND);
    return sale;
  }

  private async view(sale: SaleRow, user?: User) {
    const session = user
      ? await this.mySession(user.companyId, user.userId)
      : null;
    return this.saleView(
      sale,
      await this.claimers([sale.claimedSessionId]),
      await this.receivedHereOf([sale], session?.id),
    );
  }

  /** Quem atende a venda, quando é outro caixa aberto. */
  private async otherClaimer(sale: SaleRow, mine: string | null) {
    if (!sale.claimedSessionId || sale.claimedSessionId === mine) return null;
    const claimers = await this.claimers([sale.claimedSessionId]);
    return claimers.get(sale.claimedSessionId) ?? null;
  }

  /** Com mais de um caixa, o operador puxa a venda para si (FC-5). */
  async claim(user: User, id: string) {
    const sale = await this.sale(user.companyId, id);
    const session = await this.mySession(user.companyId, user.userId);
    if (!session) bad('Abra o caixa antes de atender');
    this.assertCurrent(session);
    const other = await this.otherClaimer(sale, session.id);
    if (other) bad(`Esta venda já está com o ${other}`);
    await this.prisma.pendingSale.update({
      where: { id: sale.id },
      data: { claimedSessionId: session.id },
    });
    return this.view(await this.sale(user.companyId, id), user);
  }

  /**
   * Devolve a venda à fila (FC-5): quem a puxou e ainda não recebeu nada
   * dela. O administrador devolve a de qualquer caixa.
   */
  async release(user: User, id: string) {
    const sale = await this.sale(user.companyId, id);
    if (!sale.claimedSessionId) return this.view(sale, user);
    const session = await this.mySession(user.companyId, user.userId);
    if (sale.claimedSessionId !== session?.id && !user.isAdmin) {
      bad('Só o caixa que puxou a venda a devolve à fila');
    }
    if (sale.paid > 0) {
      bad('A venda já tem valor recebido: ela fica com o caixa que recebeu');
    }
    await this.prisma.pendingSale.update({
      where: { id: sale.id },
      data: { claimedSessionId: null },
    });
    return this.view(await this.sale(user.companyId, id), user);
  }

  /**
   * Recebe a venda (FC-2, FC-9, FC-12, FC-17, FC-18): pagamento misto, com o
   * troco já descontado da parte em dinheiro, sinal mínimo, arredondamento
   * como desconto e a entrega à parte. Cada parte guarda a forma e a conta.
   */
  async receive(
    user: User,
    id: string,
    dto: ReceiveSaleDto,
    actor: CashActor,
    canWaive: boolean,
  ) {
    const sale = await this.sale(user.companyId, id);
    if (!sale.goesToCash) bad('Esta venda foi faturada para o cliente');
    const session = await this.mySession(user.companyId, user.userId);
    if (!session) bad('Abra o caixa antes de receber');
    this.assertCurrent(session);
    const other = await this.otherClaimer(sale, session.id);
    if (other) bad(`Esta venda está sendo atendida no ${other}`);
    const discount = dto.discount ?? 0;
    const limit = roundingOf(session.cashFront, sale.total);
    if (discount > limit) {
      bad(
        `O arredondamento no balcão vai até ${money(limit)}. Acima disso, vale o limite de desconto do perfil do vendedor`,
      );
    }
    const amount = sumParts(dto.parts);
    const total = sale.total - discount;
    const remaining = total - sale.paid;
    if (amount <= 0 && !(dto.deliver && remaining <= 0)) {
      bad('Informe o valor recebido');
    }
    if (amount > remaining) {
      bad(
        'O valor recebido passa do que falta: o troco sai da parte em dinheiro',
      );
    }
    if (dto.deliver && amount < remaining) {
      bad('Para entregar, receba o valor que falta');
    }
    // O sinal mínimo da venda rápida que o cliente paga agora e busca
    // depois (FC-6, FC-17); quem tem a permissão dispensa caso a caso
    const settings = await this.quickSale.settings(user.companyId);
    if (
      settings.downPaymentRequired &&
      sale.kind === 'QUICK' &&
      sale.paid === 0 &&
      !dto.deliver
    ) {
      const minimum = Math.ceil((total * settings.downPaymentPercent) / 100);
      if (amount < minimum) {
        if (!dto.waiveDownPayment) {
          bad(`O sinal mínimo desta venda é ${money(minimum)}`);
        }
        if (!canWaive) {
          throw new ForbiddenException(
            'Dispensar o sinal exige a permissão "Dispensar sinal"',
          );
        }
      }
    }
    const reference = saleReference(sale.quotation);
    const date = new Date();
    await this.prisma.$transaction(
      async (tx) => {
        const parts = await resolveParts(tx, user.companyId, dto.parts, {
          cashNeedsAccount: false,
          frontAccounts: {
            PIX: session.cashFront.pixAccountId,
            CARD: session.cashFront.cardAccountId,
          },
        });
        if (parts.length) {
          await tx.cashSessionMovement.create({
            data: {
              sessionId: session.id,
              kind: 'SALE',
              description: `${reference} · ${sale.quotation.client?.name ?? ''}`,
              parts,
              discount,
              change: dto.change ?? 0,
              responsibleId: actor.id,
              responsibleName: actor.name,
              pendingSaleId: sale.id,
            },
          });
          const categories = await this.financial.findSalesCategories(
            sale.companyId,
            tx,
          );
          await recordSaleReceipt(tx, {
            companyId: sale.companyId,
            quotationId: sale.quotationId,
            clientId: sale.quotation.clientId,
            reference,
            total,
            parts,
            mode: 'drawer',
            date,
            actor,
            ...categories,
          });
        }
        // A venda rápida é da empresa (CNPJ) da frente que a recebe (LL-7):
        // os títulos dela seguem a venda (LL-1)
        if (sale.kind === 'QUICK' && session.cashFront.subCompanyId) {
          await tx.quotation.update({
            where: { id: sale.quotationId },
            data: { subCompanyId: session.cashFront.subCompanyId },
          });
        }
        await tx.pendingSale.update({
          where: { id: sale.id },
          data: {
            total,
            paid: sale.paid + amount,
            discount: sale.discount + discount,
            change: dto.change ?? 0,
            delivered: sale.delivered || !!dto.deliver,
            claimedSessionId: session.id,
            parts: [...partsOf(sale.parts), ...parts],
          },
        });
      },
      { timeout: 20000 },
    );
    return this.view(await this.saleRow(sale.id), user);
  }

  private saleRow(id: string) {
    return this.prisma.pendingSale.findUniqueOrThrow({
      where: { id },
      include: SALE_INCLUDE,
    });
  }

  /**
   * Trabalho pronto e não retirado (FC-19): sai de "A receber" e vai para
   * "Aguardando retirada". Com o gerenciador, a conclusão do projeto marca.
   */
  async ready(user: User, id: string) {
    const sale = await this.sale(user.companyId, id);
    if (sale.delivered) bad('A venda já foi entregue');
    await this.prisma.pendingSale.update({
      where: { id: sale.id },
      data: { ready: true, readyAt: new Date() },
    });
    return this.view(await this.saleRow(sale.id), user);
  }

  /**
   * Dá baixa no trabalho não retirado (FC-19): o que não foi pago vira
   * perda, com o sinal abatendo; encerra a venda com quem e quando.
   */
  async discard(user: User, id: string, reason: string, actor: CashActor) {
    const sale = await this.prisma.pendingSale.findFirst({
      where: {
        id,
        companyId: user.companyId,
        path: 'POS',
        cancelled: false,
        ready: true,
        delivered: false,
      },
    });
    if (!sale) throw new NotFoundException('Trabalho não encontrado');
    if (!reason?.trim()) bad('Descartar exige justificativa');
    const loss = Math.max(0, sale.total - sale.paid);
    const discardedAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      // O que faltava receber sai do a receber como perda
      const receivables = await tx.receivable.findMany({
        where: { quotationId: sale.quotationId, status: { not: 'CANCELED' } },
        select: { id: true },
      });
      for (const receivable of receivables) {
        await tx.receivableInstallment.updateMany({
          where: { receivableId: receivable.id, status: 'PENDING' },
          data: { status: 'CANCELED' },
        });
        // O cartão parcelado do sinal fica provisionado: também é recebido
        const paid = await tx.receivableInstallment.count({
          where: {
            receivableId: receivable.id,
            status: { in: ['PAID', 'PROVISIONED'] },
          },
        });
        await tx.receivable.update({
          where: { id: receivable.id },
          data: {
            status: paid ? 'PAID' : 'CANCELED',
            cancelReason: `Trabalho não retirado: ${reason.trim()}`,
          },
        });
      }
      await tx.pendingSale.update({
        where: { id: sale.id },
        data: {
          cancelled: true,
          cancelledAt: discardedAt,
          cancelReason: reason.trim(),
          cancelledById: actor.id,
          cancelledByName: actor.name,
          loss,
          discardedByName: actor.name,
          discardedAt,
          claimedSessionId: null,
        },
      });
      await this.orderHistory(
        tx,
        sale.quotationId,
        'DISCARDED',
        `Trabalho não retirado descartado por ${actor.name}: perda de ${money(loss)}`,
        actor,
      );
    });
    return {
      loss,
      discardedBy: actor.name,
      discardedAt: discardedAt.toISOString(),
    };
  }

  private async orderHistory(
    tx: Tx,
    quotationId: string,
    action: string,
    description: string,
    actor: CashActor,
  ) {
    const order = await tx.order.findUnique({
      where: { quotationId },
      select: { id: true },
    });
    if (!order) return;
    await tx.orderHistory.create({
      data: {
        orderId: order.id,
        action,
        description,
        createdBy: actor.id,
        createdByName: actor.name,
      } as Prisma.OrderHistoryUncheckedCreateInput,
    });
  }

  /**
   * Rejeita a venda da fila que ainda não recebeu nada (FC-13.1,
   * 27/10/2026): o cliente desistiu no balcão. O orçamento volta a
   * "rejeitado", com o motivo do cadastro quando houver, a O.S. e a agenda
   * são canceladas e a venda sai da fila. Sem estorno: nada entrou. Com
   * valor recebido, o caminho é o cancelamento com estorno (`reverse`).
   */
  async reject(user: User, id: string, dto: RejectSaleDto, actor: CashActor) {
    const sale = await this.sale(user.companyId, id);
    if (sale.cancelled) bad('Esta venda já foi cancelada');
    if (sale.paid > 0) {
      bad(
        'Esta venda já recebeu um valor: use "Cancelar a venda", que faz o estorno',
      );
    }
    if (!sale.goesToCash) {
      bad('Esta venda já foi faturada para o cliente: cancele pelo Fluxo');
    }
    // O motivo segue a regra da rejeição do orçamento: o cadastro de motivos
    // é recurso de plano (LITE); com ele e algum motivo de rejeição
    // cadastrado, é obrigatório. Só vale motivo de rejeição
    const hasReasons = await this.planControl.hasFeature(
      user.companyId,
      'quotation_rejection_reasons',
    );
    if (dto.reasonId && !hasReasons) {
      await this.planControl.enforceFeature(
        user.companyId,
        'quotation_rejection_reasons',
      );
    }
    if (
      hasReasons &&
      !dto.reasonId &&
      (await this.prisma.reasons.count({
        where: { companyId: user.companyId, type: 'REJECTION' },
      })) > 0
    ) {
      bad('Informe o motivo da rejeição');
    }
    const reason = dto.reasonId
      ? await this.prisma.reasons.findFirst({
          where: {
            id: dto.reasonId,
            companyId: user.companyId,
            type: 'REJECTION',
          },
          select: { id: true, reason: true },
        })
      : null;
    if (dto.reasonId && !reason) bad('Motivo de rejeição não encontrado');
    const why = reason ? reason.reason : 'Rejeitada no caixa';
    await this.prisma.$transaction(
      async (tx) => {
        await tx.quotation.update({
          where: { id: sale.quotationId },
          data: {
            status: 'REJECTED',
            ...(reason ? { reasonId: reason.id } : {}),
          },
        });
        await tx.deliverySchedule.updateMany({
          where: { quotationId: sale.quotationId },
          data: { status: 'CANCELED' },
        });
        await cancelProjectOfQuotationInTx(tx, sale.quotationId, {
          userId: actor.id,
          name: actor.name,
        });
        await tx.order.updateMany({
          where: { quotationId: sale.quotationId },
          data: { status: 'CANCELED', canceledAt: new Date() },
        });
        await tx.pendingSale.update({
          where: { id: sale.id },
          data: {
            cancelled: true,
            cancelledAt: new Date(),
            cancelReason: why,
            claimedSessionId: null,
          },
        });
        await tx.quotationHistory.create({
          data: {
            quotationId: sale.quotationId,
            action: 'REJECTED',
            description: `Venda rejeitada no caixa por ${actor.name}${reason ? `: ${reason.reason}` : ''}`,
            createdBy: actor.id,
            createdByName: actor.name,
          } as Prisma.QuotationHistoryUncheckedCreateInput,
        });
        await this.orderHistory(
          tx,
          sale.quotationId,
          'CANCELED',
          `Venda rejeitada no caixa por ${actor.name}${reason ? `: ${reason.reason}` : ''}`,
          actor,
        );
      },
      { timeout: 20000 },
    );
    return { rejected: true, reason: reason?.reason ?? null };
  }

  /**
   * Cancela a venda com estorno (FC-13, ALT-7): o que foi pago volta pelas
   * formas e contas em que entrou, num movimento da sessão aberta; o título
   * e a O.S. são cancelados. Recebida num caixa já fechado, só o
   * administrador estorna. Recebida em outro caixa aberto, só quem tem
   * "Cancelar venda paga" (D3, 03/12/2026); a do próprio caixa, quem opera.
   */
  async reverse(
    user: User,
    id: string,
    reason: string,
    actor: CashActor,
    canCancelPaid = false,
  ) {
    const sale = await this.sale(user.companyId, id);
    if (!reason?.trim()) bad('O estorno exige justificativa');
    const parts = partsOf(sale.parts);
    const session = sale.paid
      ? await this.mySession(user.companyId, user.userId)
      : null;
    if (sale.paid && !session) bad('Abra o caixa antes de estornar');
    if (session) this.assertCurrent(session);
    const closed = await this.prisma.cashSessionMovement.count({
      where: {
        pendingSaleId: sale.id,
        kind: 'SALE',
        session: { status: 'CLOSED' },
      },
    });
    if (closed && !user.isAdmin) {
      throw new ForbiddenException(
        'Esta venda foi recebida num caixa já fechado: só o administrador estorna',
      );
    }
    if (session && !user.isAdmin && !canCancelPaid) {
      const elsewhere = await this.prisma.cashSessionMovement.count({
        where: {
          pendingSaleId: sale.id,
          kind: 'SALE',
          sessionId: { not: session.id },
        },
      });
      if (elsewhere) {
        throw new ForbiddenException(
          'Esta venda foi recebida em outro caixa: só com a permissão "Cancelar venda paga"',
        );
      }
    }
    if (session && sumParts(parts, 'CASH') > cashOnHand(session)) {
      bad(
        'A gaveta não tem o dinheiro para devolver: transfira dinheiro de uma conta para a gaveta antes',
      );
    }
    // A parcela do cartão parcelado já compensada (02/01/2027): o valor
    // entrou na conta depois do caixa, e o estorno do caixa não o tira de lá
    if (parts.some((part) => part.provisioned)) {
      const compensated = await this.prisma.receivableInstallment.count({
        where: {
          receivable: {
            quotationId: sale.quotationId,
            status: { not: 'CANCELED' },
          },
          status: 'PAID',
          transactionId: { not: null },
        },
      });
      if (compensated) {
        bad(
          'Esta venda tem parcela do cartão já compensada na conta: desfaça a baixa dela em Contas a receber antes de cancelar a venda',
        );
      }
    }
    // As partes juntas por forma e conta: um estorno por onde entrou. O
    // cartão parcelado fica à parte: ele não passou pelo movimento do
    // fechamento, e o estorno dele também não passa
    const merged = new Map<string, ReceiptPart>();
    for (const part of parts) {
      const key = `${part.method}:${part.paymentConditionId}:${part.bankAccountId ?? ''}:${part.provisioned ? 'parcelado' : ''}`;
      const row = merged.get(key) ?? { ...part, amount: 0 };
      row.amount += part.amount;
      merged.set(key, row);
    }
    const reversal = [...merged.values()].filter((part) => part.amount > 0);
    const why = reason.trim();
    const movement = await this.prisma.$transaction(
      async (tx) => {
        const created =
          session && reversal.length
            ? await tx.cashSessionMovement.create({
                data: {
                  sessionId: session.id,
                  kind: 'REVERSAL',
                  description: `Cancelamento de ${saleReference(sale.quotation)}`,
                  parts: reversal,
                  reason: why,
                  responsibleId: actor.id,
                  responsibleName: actor.name,
                  pendingSaleId: sale.id,
                },
              })
            : null;
        const receivables = await tx.receivable.findMany({
          where: { quotationId: sale.quotationId, status: { not: 'CANCELED' } },
          select: { id: true },
        });
        for (const receivable of receivables) {
          await tx.receivableInstallment.updateMany({
            where: { receivableId: receivable.id },
            data: { status: 'CANCELED' },
          });
          await tx.receivable.update({
            where: { id: receivable.id },
            data: {
              status: 'CANCELED',
              cancelReason: `Estorno no caixa: ${why}`,
            },
          });
        }
        await tx.deliverySchedule.updateMany({
          where: { quotationId: sale.quotationId },
          data: { status: 'CANCELED' },
        });
        await cancelProjectOfQuotationInTx(tx, sale.quotationId, {
          userId: actor.id,
          name: actor.name,
        });
        await tx.order.updateMany({
          where: { quotationId: sale.quotationId },
          data: { status: 'CANCELED', canceledAt: new Date() },
        });
        await tx.pendingSale.update({
          where: { id: sale.id },
          data: {
            cancelled: true,
            cancelledAt: new Date(),
            cancelReason: why,
            cancelledById: actor.id,
            cancelledByName: actor.name,
            claimedSessionId: null,
          },
        });
        await this.orderHistory(
          tx,
          sale.quotationId,
          'CANCELED',
          `Venda cancelada no caixa por ${actor.name}: ${why}`,
          actor,
        );
        return created;
      },
      { timeout: 20000 },
    );
    return {
      reversal: {
        id: movement?.id ?? null,
        parts: reversal.map((part) => ({
          method: part.method,
          amount: part.amount,
        })),
      },
    };
  }

  /**
   * Reverte a venda rápida para faturamento no nome do cliente (FC-4): sai
   * da fila e vai para o fluxo financeiro, com as parcelas na forma
   * escolhida. Só cliente com cadastro aprovado e liberado para a forma.
   */
  async bill(user: User, id: string, dto: BillSaleDto, actor: CashActor) {
    const sale = await this.sale(user.companyId, id);
    if (!sale.goesToCash || sale.kind !== 'QUICK') bad(SALE_NOT_FOUND);
    if (!dto.clientId) bad('Escolha o cliente');
    if (!dto.paymentConditionId || !dto.dueDate) {
      bad('Informe a forma de pagamento e o vencimento');
    }
    // Lista Lite 19/11, item 14: a entrada recebida no caixa (o sinal) fica
    // como paga, e só o restante vai a prazo para o cliente e para o limite
    const remainder = sale.total - sale.paid;
    if (remainder <= 0) bad('A venda já está paga: entregue no caixa');
    const session = await this.mySession(user.companyId, user.userId);
    if (!session) bad('Abra o caixa antes de faturar');
    this.assertCurrent(session);
    const client = await this.prisma.client.findFirst({
      where: { id: dto.clientId, companyId: user.companyId },
      select: { id: true, name: true, status: true },
    });
    if (!client) bad('Cliente não encontrado');
    if (client.status !== 'ACTIVE') {
      bad('Só cliente com cadastro aprovado pode ser faturado');
    }
    const condition = await this.prisma.paymentCondition.findFirst({
      where: {
        id: dto.paymentConditionId,
        companyId: user.companyId,
        isActive: true,
      },
      select: { id: true, name: true },
    });
    if (!condition) bad('Forma de pagamento não encontrada');
    const credit = await this.credit.clientCredit(user.companyId, client.id);
    if (credit?.blockClient)
      bad('Este cliente está bloqueado para faturamento');
    if (
      credit?.allowedConditionIds &&
      !credit.allowedConditionIds.includes(condition.id)
    ) {
      bad(`${condition.name} não está liberada para este cliente`);
    }
    // O que falta desta venda já pode estar no saldo do cliente (a parcela
    // pendente do recebimento parcial, no nome dele): não conta duas vezes
    const ownPending =
      sale.paid > 0 && sale.quotation.clientId === client.id
        ? Math.round(
            (
              await this.prisma.receivableInstallment.aggregate({
                _sum: { amount: true },
                where: {
                  status: { in: ['PENDING', 'OVERDUE'] },
                  receivable: {
                    quotationId: sale.quotationId,
                    clientId: client.id,
                    financialType: 'MAIN',
                    status: { not: 'CANCELED' },
                  },
                },
              })
            )._sum.amount ?? 0,
          )
        : 0;
    if (
      credit?.applies &&
      credit.enforcing &&
      credit.limit !== null &&
      // Tudo em centavos: o usado, o limite e o que vai a prazo
      credit.used - ownPending + remainder > credit.limit
    ) {
      // O caminho (item 14): a entrada mínima que faz o restante caber
      const entry = credit.used - ownPending + remainder - credit.limit;
      bad(
        entry >= remainder
          ? `O cliente não tem limite de crédito disponível: receba ${money(remainder)} à vista no caixa ou peça ao financeiro uma revisão do limite`
          : `O faturamento passa do limite de crédito do cliente. Receba no caixa uma entrada de pelo menos ${money(entry)} e fature o restante`,
      );
    }
    const qty = dto.installmentQty;
    const first = new Date(`${dto.dueDate.slice(0, 10)}T12:00:00`);
    const billing =
      qty > 1
        ? `${qty}x · 1º vencimento ${brDay(dayOf(first))}`
        : `Vencimento ${brDay(dayOf(first))}`;
    const reference = saleReference(sale.quotation);
    await this.prisma.$transaction(async (tx) => {
      await tx.quotation.update({
        where: { id: sale.quotationId },
        data: { clientId: client.id },
      });
      await tx.quotationPayment.updateMany({
        where: { quotationId: sale.quotationId },
        data: { paymentConditionId: condition.id, installmentQty: qty },
      });
      // A conta em que a parcela deve cair: a que o sistema escolhe para a
      // forma (CX-2, sem a "padrão" marcada)
      const bankAccountId = await accountForMethod(
        tx,
        user.companyId,
        condition.id,
      );
      const categories = await this.financial.findSalesCategories(
        sale.companyId,
        tx,
      );
      const base = Math.floor(remainder / qty);
      const installments = (from: number) =>
        Array.from({ length: qty }, (_, index) => ({
          installmentNumber: from + index + 1,
          dueDate: addMonths(first, index),
          // O resto dos centavos na última parcela
          amount: toReais(
            index === qty - 1 ? remainder - base * (qty - 1) : base,
          ),
          paymentConditionId: condition.id,
          bankAccountId,
          status: 'PENDING' as const,
        }));
      // Com entrada recebida, o título da venda já existe (o recebimento
      // parcial): a parcela do que falta dá lugar às parcelas do cliente
      const main =
        sale.paid > 0
          ? await tx.receivable.findFirst({
              where: {
                quotationId: sale.quotationId,
                financialType: 'MAIN',
                status: { not: 'CANCELED' },
              },
              select: { id: true },
            })
          : null;
      if (main) {
        await tx.receivableInstallment.deleteMany({
          where: { receivableId: main.id, status: 'PENDING' },
        });
        const last = await tx.receivableInstallment.aggregate({
          where: { receivableId: main.id },
          _max: { installmentNumber: true },
          _count: true,
        });
        await tx.receivableInstallment.createMany({
          data: installments(last._max.installmentNumber ?? 0).map((row) => ({
            ...row,
            receivableId: main.id,
          })),
        });
        await tx.receivable.update({
          where: { id: main.id },
          data: {
            clientId: client.id,
            notes: dto.notes?.trim() || null,
            installmentQty: last._count + qty,
            status: 'PENDING',
          },
        });
      } else
        await tx.receivable.create({
          data: {
            companyId: sale.companyId,
            clientId: client.id,
            quotationId: sale.quotationId,
            description: `Venda ${reference}`,
            reference,
            referenceDate: new Date(),
            notes: dto.notes?.trim() || null,
            totalAmount: toReais(sale.total),
            totalValue: toReais(sale.total),
            installmentQty: qty,
            ...categories,
            installments: { create: installments(0) },
          },
        });
      await tx.pendingSale.update({
        where: { id: sale.id },
        data: {
          goesToCash: false,
          billing,
          billedSessionId: session.id,
          claimedSessionId: null,
        },
      });
      await this.orderHistory(
        tx,
        sale.quotationId,
        'BILLED',
        `Venda rápida faturada para ${client.name} no caixa por ${actor.name}`,
        actor,
      );
    });
    return this.view(await this.saleRow(sale.id), user);
  }

  /* ------------------------------------------------- cadastro (FC-15) */

  private frontView(
    front: Prisma.CashFrontGetPayload<object>,
    accounts: Map<string, string>,
    open: Set<string>,
  ) {
    return {
      id: front.id,
      name: front.name,
      isDefault: front.isDefault,
      isActive: front.isActive,
      blindCount: front.blindCount,
      shortageTolerance: front.shortageTolerance,
      roundingType: front.roundingType,
      roundingLimit: front.roundingLimit,
      drawerAccountId: front.drawerAccountId,
      drawerAccount: front.drawerAccountId
        ? (accounts.get(front.drawerAccountId) ?? null)
        : null,
      pixAccountId: front.pixAccountId,
      pixAccount: front.pixAccountId
        ? (accounts.get(front.pixAccountId) ?? null)
        : null,
      cardAccountId: front.cardAccountId,
      cardAccount: front.cardAccountId
        ? (accounts.get(front.cardAccountId) ?? null)
        : null,
      open: open.has(front.id),
      userIds: front.userIds ?? [],
      subCompanyId: front.subCompanyId ?? null,
    };
  }

  /** As frentes da empresa, com a padrão primeiro. */
  async listFronts(companyId: string, user?: User) {
    await this.fronts(companyId);
    const [fronts, accounts, open] = await Promise.all([
      this.prisma.cashFront.findMany({
        where: { companyId },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
      }),
      this.accountNames(companyId),
      this.prisma.cashSession.findMany({
        where: { companyId, status: 'OPEN' },
        select: { cashFrontId: true },
      }),
    ]);
    const openFronts = new Set(open.map((row) => row.cashFrontId));
    return fronts.map((front) => ({
      ...this.frontView(front, accounts, openFronts),
      // Se quem pede pode abrir esta frente (item 2)
      mine: user ? this.canOperate(front, user) : true,
    }));
  }

  /** Confere e monta o que muda no cadastro. */
  private async frontData(companyId: string, dto: CashFrontDto) {
    const data: Prisma.CashFrontUncheckedUpdateInput = {};
    if (dto.name !== undefined) {
      if (!dto.name.trim()) bad('Dê um nome para a frente de caixa');
      data.name = dto.name.trim();
    }
    if (dto.blindCount !== undefined) data.blindCount = dto.blindCount;
    if (dto.shortageTolerance !== undefined) {
      data.shortageTolerance = dto.shortageTolerance;
    }
    if (dto.roundingType !== undefined) data.roundingType = dto.roundingType;
    if (dto.roundingType === 'PERCENT' && (dto.roundingLimit ?? 0) > 10000) {
      bad('O arredondamento em percentual vai até 100%');
    }
    if (dto.roundingLimit !== undefined) data.roundingLimit = dto.roundingLimit;
    if (dto.drawerAccountId !== undefined) {
      if (dto.drawerAccountId) {
        const drawer = await this.prisma.bankAccount.findFirst({
          where: {
            id: dto.drawerAccountId,
            companyId,
            isActive: true,
            kind: 'CASH',
          },
          select: { id: true },
        });
        if (!drawer) {
          bad('A gaveta precisa ser uma conta Caixa (caixa físico) da empresa');
        }
      }
      data.drawerAccountId = dto.drawerAccountId || null;
    }
    // A conta do PIX e a do cartão (CX-2): conta da empresa, ativa, que não
    // seja um caixa físico
    for (const [field, label] of [
      ['pixAccountId', 'PIX'],
      ['cardAccountId', 'cartão'],
    ] as const) {
      const value = dto[field];
      if (value === undefined) continue;
      if (value) {
        const account = await this.prisma.bankAccount.findFirst({
          where: {
            id: value,
            companyId,
            isActive: true,
            kind: { not: 'CASH' },
          },
          select: { id: true },
        });
        if (!account) {
          bad(
            `A conta do ${label} precisa ser um banco ou uma operadora da empresa`,
          );
        }
      }
      data[field] = value || null;
    }
    // A empresa (CNPJ) da frente (LL-7): uma das empresas da conta; a
    // principal fica vazia, como no título e na conta bancária (LL-1)
    if (dto.subCompanyId !== undefined) {
      await assertBelongsToCompany(
        this.prisma.company,
        dto.subCompanyId,
        accountCompaniesWhere(companyId),
        'Empresa não encontrada.',
      );
      data.subCompanyId =
        dto.subCompanyId && dto.subCompanyId !== companyId
          ? dto.subCompanyId
          : null;
    }
    if (dto.isActive !== undefined) data.isActive = dto.isActive;
    if (dto.isDefault !== undefined) data.isDefault = dto.isDefault;
    if (dto.userIds !== undefined) {
      const ids = [...new Set(dto.userIds)];
      if (ids.length) {
        const found = await this.prisma.employee.findMany({
          where: { companyId, userId: { in: ids } },
          select: { userId: true },
        });
        if (new Set(found.map((row) => row.userId)).size !== ids.length) {
          bad('Usuário não encontrado na empresa');
        }
      }
      data.userIds = ids;
    }
    return data;
  }

  private async afterFrontSave(companyId: string, id: string) {
    const front = await this.prisma.cashFront.findUniqueOrThrow({
      where: { id },
    });
    // Uma padrão por empresa: marcar numa desmarca nas outras; sem nenhuma
    // ativa marcada, a mais antiga ativa vira a padrão
    if (front.isDefault && front.isActive) {
      await this.prisma.cashFront.updateMany({
        where: { companyId, id: { not: id } },
        data: { isDefault: false },
      });
    }
    const defaults = await this.prisma.cashFront.count({
      where: { companyId, isActive: true, isDefault: true },
    });
    if (!defaults) {
      const first = await this.prisma.cashFront.findFirst({
        where: { companyId, isActive: true },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      if (first) {
        await this.prisma.cashFront.update({
          where: { id: first.id },
          data: { isDefault: true },
        });
      }
    }
    const view = (await this.listFronts(companyId)).find(
      (row) => row.id === id,
    );
    return view;
  }

  /** Cria uma frente de caixa (FC-5, FC-15), com o cadastro da padrão. */
  async createFront(companyId: string, dto: CashFrontDto) {
    if (!dto.name?.trim()) bad('Dê um nome para a frente de caixa');
    const [model] = await this.fronts(companyId);
    const data = await this.frontData(companyId, dto);
    const created = await this.prisma.cashFront.create({
      data: {
        companyId,
        name: dto.name.trim(),
        blindCount: model.blindCount,
        shortageTolerance: model.shortageTolerance,
        roundingType: model.roundingType,
        roundingLimit: model.roundingLimit,
        drawerAccountId: model.drawerAccountId,
        pixAccountId: model.pixAccountId,
        cardAccountId: model.cardAccountId,
        ...(data as Prisma.CashFrontUncheckedCreateInput),
        isDefault: !!dto.isDefault,
        isActive: dto.isActive ?? true,
      } as Prisma.CashFrontUncheckedCreateInput,
    });
    return this.afterFrontSave(companyId, created.id);
  }

  /** Muda o cadastro da frente (FC-7, FC-18, CX-2). */
  async updateFront(companyId: string, id: string, dto: CashFrontDto) {
    const front = await this.prisma.cashFront.findFirst({
      where: { id, companyId },
      select: { id: true },
    });
    if (!front) throw new NotFoundException('Frente de caixa não encontrada');
    if (dto.isActive === false) {
      const open = await this.prisma.cashSession.count({
        where: { cashFrontId: id, status: 'OPEN' },
      });
      if (open) bad('Feche o caixa aberto nesta frente antes de desativá-la');
    }
    const data = await this.frontData(companyId, dto);
    await this.prisma.cashFront.update({ where: { id }, data });
    return this.afterFrontSave(companyId, id);
  }
}
