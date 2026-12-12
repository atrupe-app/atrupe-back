import { Test, TestingModule } from '@nestjs/testing';
import { BadGatewayException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from 'src/config/prisma/prisma.service';
import { AsaasGatewayService } from '../asaas-gateway.service';
import { SubscriptionQuoteService } from '../pricing/subscription-quote.service';
import { ContractAcceptanceService } from './contract-acceptance.service';
import { CompanySessionService } from './company-session.service';
import { ComplementsService } from './complements.service';

const ADMIN = { userId: 'user-1', companyId: 'company-1', isAdmin: true };
const META = { ip: '200.1.2.3', userAgent: 'jest' };
const TERMS = { id: 'contract-2', version: 2, html: '<p>t</p>', sha256: 'abc' };
const ACCEPT = { contractId: 'contract-2', version: 2, accepted: true };
const PROXIMA_RENOVACAO = new Date('2099-01-15T00:00:00.000Z');

const NOTA_FISCAL = {
  id: 'feat-nf',
  key: 'nota_fiscal',
  name: 'Nota Fiscal',
  description: 'NF-e, NFS-e e NFC-e',
  price: 7000,
  isActive: true,
};

const LAST_ACCEPTANCE = {
  contractorType: 'PJ',
  contractorDocument: '11222333000181',
  contractorName: 'STUDIO NORTE ARQUITETURA LTDA',
  contractorTradeName: 'Studio Norte',
  contractorEmail: 'financeiro@studio.com',
  representativeCpf: '12348778700',
  representativeName: 'MARIA DA SILVA SOUZA',
  representativeVerified: true,
  representativeIsSessionUser: true,
  acceptedByUserId: 'user-1',
};

const startSubscription = (overrides: Record<string, any> = {}) => ({
  id: 'sub-1',
  status: 'ACTIVE',
  planId: 'plan-start',
  cycle: 'MONTHLY',
  billingType: 'BOLETO',
  asaasSubscriptionId: 'sub_1',
  value: 147,
  recurringValueCents: 14700,
  additionalUsers: 0,
  nextDueDate: new Date('2099-02-15T00:00:00.000Z'),
  customer: {
    asaasCustomerId: 'cus_1',
    document: '11222333000181',
    name: 'STUDIO NORTE ARQUITETURA LTDA',
    email: 'financeiro@studio.com',
  },
  plan: {
    name: 'Atrupe Start',
    planType: 'START',
    additionalUserPrice: 1500,
    planFeatures: [
      { isActive: true, feature: { key: 'orcamentos', isActive: true } },
    ],
  },
  subscriptionFeatures: [],
  ...overrides,
});

const comNotaFiscal = {
  value: 217,
  recurringValueCents: 21700,
  subscriptionFeatures: [
    { id: 'sf-nf', isActive: true, price: 7000, feature: NOTA_FISCAL },
  ],
};

describe('ComplementsService', () => {
  let service: ComplementsService;

  const tx = {
    $executeRaw: jest.fn(),
    subscription: { findFirst: jest.fn(), update: jest.fn() },
    subscriptionFeature: { upsert: jest.fn(), delete: jest.fn() },
    payment: { updateMany: jest.fn(), create: jest.fn() },
    subscriptionHistory: { create: jest.fn() },
    contractAcceptance: { findFirst: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn((cb: any) => cb(tx)),
    subscription: { findUniqueOrThrow: jest.fn() },
    feature: { findMany: jest.fn() },
    contractAcceptance: { findFirst: jest.fn() },
    user: { findUniqueOrThrow: jest.fn() },
    company: { findUnique: jest.fn() },
    productionAttachmentVersion: { aggregate: jest.fn() },
    // Os arquivos da O.S. contam no espaço (GP-49)
    // Os arquivos do financeiro contam no mesmo espaço (ARQ-1)
    financialFile: {
      aggregate: jest.fn().mockResolvedValue({ _sum: { size: 0 } }),
    },
    orderFile: {
      aggregate: jest.fn().mockResolvedValue({ _sum: { size: 0 } }),
    },
    employee: { count: jest.fn() },
    planLimit: { findFirst: jest.fn() },
  };
  const gateway = {
    getAsaasSubscription: jest.fn(),
    getAsaasSubscriptionPayments: jest.fn(),
    updateAsaasSubscription: jest.fn(),
    updateAsaasPayment: jest.fn(),
    getChargesOf: jest.fn(),
    createCharge: jest.fn(),
    deleteAsaasPayment: jest.fn(),
  };
  const quoteService = { getBillingContext: jest.fn() };
  const acceptance = { currentTerms: jest.fn(), record: jest.fn() };
  const session = { build: jest.fn() };

  const withSubscription = (
    sub = startSubscription(),
    ctx: Record<string, any> = {},
  ) => {
    prisma.subscription.findUniqueOrThrow.mockResolvedValue(sub);
    // No Asaas, a mesma mensalidade que o banco registra.
    gateway.getAsaasSubscription.mockResolvedValue({
      status: 'ACTIVE',
      value: sub.value,
    });
    quoteService.getBillingContext.mockResolvedValue({
      intent: 'EVOLUTION',
      hasOpenCharge: false,
      current: {
        id: sub.id,
        payments: [{ status: 'PENDING', dueDate: PROXIMA_RENOVACAO }],
      },
      ...ctx,
    });
  };

  const withGatewayPayments = (payments: any[]) =>
    gateway.getAsaasSubscriptionPayments.mockResolvedValue(payments);

  beforeEach(async () => {
    jest.clearAllMocks();
    prisma.$transaction.mockImplementation((cb: any) => cb(tx));
    tx.subscription.findFirst.mockResolvedValue(null);
    tx.subscription.update.mockResolvedValue({ id: 'sub-1' });
    tx.contractAcceptance.findFirst.mockResolvedValue(LAST_ACCEPTANCE);
    prisma.feature.findMany.mockResolvedValue([NOTA_FISCAL]);
    prisma.productionAttachmentVersion.aggregate.mockResolvedValue({
      _sum: { size: 0 },
    });
    // Os limites do plano, pela chave: a cota grátis dos arquivos de produção
    // (1024 MB) e os usuários que o Start inclui (3)
    prisma.planLimit.findFirst.mockImplementation(({ where }: any) =>
      Promise.resolve({
        value: where?.limit?.key === 'max_users' ? 3 : 1024,
      }),
    );
    // O ADMIN é o administrador principal da conta (Usuário nº 1).
    prisma.company.findUnique.mockResolvedValue({ ownerUserId: 'user-1' });
    // A empresa usa 2 dos usuários do plano.
    prisma.employee.count.mockResolvedValue(2);
    prisma.contractAcceptance.findFirst.mockResolvedValue(LAST_ACCEPTANCE);
    prisma.user.findUniqueOrThrow.mockResolvedValue({
      id: 'user-1',
      name: 'Marcos',
      email: 'marcos@studio.com',
    });
    withSubscription();
    withGatewayPayments([
      // A próxima mensalidade, que o Asaas já gerou.
      { id: 'pay_next', value: 147, dueDate: '2099-01-15', status: 'PENDING' },
      { id: 'pay_paid', value: 147, dueDate: '2000-01-15', status: 'RECEIVED' },
    ]);
    gateway.updateAsaasSubscription.mockResolvedValue({});
    gateway.updateAsaasPayment.mockResolvedValue({});
    gateway.getChargesOf.mockResolvedValue([]);
    gateway.createCharge.mockResolvedValue({
      id: 'pay_dif',
      dueDate: '2099-01-01',
      invoiceUrl: 'https://asaas/i/dif',
    });
    acceptance.currentTerms.mockResolvedValue(TERMS);
    acceptance.record.mockResolvedValue({ id: 'acc-1' });
    session.build.mockResolvedValue({ plan: { name: 'START', active: true } });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ComplementsService,
        { provide: PrismaService, useValue: prisma },
        { provide: AsaasGatewayService, useValue: gateway },
        { provide: SubscriptionQuoteService, useValue: quoteService },
        { provide: ContractAcceptanceService, useValue: acceptance },
        { provide: CompanySessionService, useValue: session },
      ],
    }).compile();
    service = module.get(ComplementsService);
  });

  describe('o que está contratado', () => {
    it('recurso avulso que saiu de venda não segue para a evolução', async () => {
      withSubscription(
        startSubscription({
          subscriptionFeatures: [
            ...comNotaFiscal.subscriptionFeatures,
            {
              id: 'sf-velho',
              isActive: true,
              price: 2000,
              feature: {
                key: 'modulo_antigo',
                name: 'Antigo',
                price: 2000,
                isActive: false,
              },
            },
          ],
        }),
      );
      const view: any = await service.current('company-1');
      expect(view.subscription.modules.map((m) => m.key)).toEqual([
        'nota_fiscal',
      ]);
    });

    it('mostra os módulos contratados, os que dá para incluir e quando entram', async () => {
      withSubscription(startSubscription(comNotaFiscal));
      prisma.feature.findMany.mockResolvedValue([
        NOTA_FISCAL,
        { id: 'f-orc', key: 'orcamentos', name: 'Orçamentos', price: 5000 },
        { id: 'f-pdv', key: 'pdv', name: 'PDV', price: 3000 },
      ]);

      const view: any = await service.current('company-1');

      expect(view).toMatchObject({
        intent: 'EVOLUTION',
        restriction: null,
        subscription: {
          recurringCents: 21700,
          nextChargeDate: PROXIMA_RENOVACAO.toISOString(),
          modules: [{ key: 'nota_fiscal', priceCents: 7000 }],
          additionalUserPriceCents: 1500,
          includedUsers: 3,
          usersInUse: 2,
        },
        contractor: { type: 'PJ', name: 'STUDIO NORTE ARQUITETURA LTDA' },
        terms: { id: 'contract-2', version: 2 },
      });
      // Nem o que já está contratado nem o que o plano já inclui.
      expect(view.availableModules.map((m) => m.key)).toEqual(['pdv']);
    });

    it('com cobrança em aberto, avisa que não dá para alterar agora', async () => {
      withSubscription(startSubscription(), {
        intent: 'REGULARIZATION',
        hasOpenCharge: true,
      });
      const view: any = await service.current('company-1');
      expect(view.restriction).toBe('OPEN_CHARGE');
    });
  });

  describe('inclusão', () => {
    it('o Asaas cobra outro valor que o registrado: recusa sem mexer em nada', async () => {
      // O banco diz 147, o Asaas cobra 217: somar a NF sobre 147 erraria.
      gateway.getAsaasSubscription.mockResolvedValue({
        status: 'ACTIVE',
        value: 217,
      });

      await expect(
        service.apply(
          ADMIN,
          { modules: ['nota_fiscal'], termsAcceptance: ACCEPT } as any,
          META,
        ),
      ).rejects.toMatchObject({ response: { code: 'BILLING_OUT_OF_SYNC' } });
      expect(gateway.updateAsaasSubscription).not.toHaveBeenCalled();
      expect(gateway.updateAsaasPayment).not.toHaveBeenCalled();
      expect(tx.subscription.update).not.toHaveBeenCalled();
    });

    it('assinatura removida no Asaas: recusa', async () => {
      gateway.getAsaasSubscription.mockResolvedValue({
        status: 'ACTIVE',
        value: 147,
        deleted: true,
      });

      await expect(
        service.apply(
          ADMIN,
          { modules: ['nota_fiscal'], termsAcceptance: ACCEPT } as any,
          META,
        ),
      ).rejects.toMatchObject({ response: { code: 'BILLING_OUT_OF_SYNC' } });
    });
    it('contratar complementos é do Usuário nº 1: outro administrador é recusado (contrato, 4.2)', async () => {
      await expect(
        service.apply(
          { ...ADMIN, userId: 'outro-admin' },
          { modules: ['nota_fiscal'], termsAcceptance: ACCEPT } as any,
          META,
        ),
      ).rejects.toMatchObject({ response: { code: 'OWNER_ONLY' } });
      expect(gateway.updateAsaasSubscription).not.toHaveBeenCalled();
    });

    // A renovação de 2099 está a um ciclo inteiro: a diferença proporcional é
    // o ciclo todo do complemento.
    it('orça: a diferença pelos dias até a renovação agora, e a mensalidade passa de 147 para 217', async () => {
      const quote = await service.quote('company-1', {
        modules: ['nota_fiscal'],
      });
      expect(quote).toMatchObject({
        chargedNowCents: 7000,
        cycle: 'MONTHLY',
        currentRecurringCents: 14700,
        recurringCents: 21700,
        nextChargeDate: PROXIMA_RENOVACAO.toISOString(),
      });
    });

    it('inclui: a assinatura e a mensalidade já gerada passam a cobrar o módulo', async () => {
      const result = await service.apply(
        ADMIN,
        { modules: ['nota_fiscal'], termsAcceptance: ACCEPT },
        META,
      );

      expect(gateway.updateAsaasSubscription).toHaveBeenCalledWith('sub_1', {
        value: 217,
        updatePendingPayments: false,
      });
      expect(gateway.updateAsaasPayment).toHaveBeenCalledTimes(1);
      expect(gateway.updateAsaasPayment).toHaveBeenCalledWith('pay_next', {
        value: 217,
      });
      expect(tx.subscriptionFeature.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            featureId: 'feat-nf',
            price: 7000,
          }),
        }),
      );
      expect(tx.subscription.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'sub-1' },
          data: { additionalUsers: 0, value: 217, recurringValueCents: 21700 },
        }),
      );
      expect(tx.payment.updateMany).toHaveBeenCalledWith({
        where: { asaasPaymentId: 'pay_next' },
        data: { value: 217 },
      });
      expect(tx.subscriptionHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'COMPLEMENTS_ADDED' }),
      });
      const [, input] = acceptance.record.mock.calls[0];
      expect(input).toMatchObject({
        context: 'COMPLEMENTS',
        subscriptionId: 'sub-1',
        contractor: { document: '11222333000181' },
      });
      // A diferença é cobrada agora, avulsa, ligada à assinatura
      expect(gateway.createCharge).toHaveBeenCalledWith(
        expect.objectContaining({
          customer: 'cus_1',
          billingType: 'UNDEFINED',
          value: 70,
          externalReference: 'proporcional:sub-1',
        }),
      );
      expect(tx.payment.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          subscriptionId: 'sub-1',
          asaasPaymentId: 'pay_dif',
          value: 70,
          kind: 'PRORATION',
        }),
      });
      expect(result).toMatchObject({
        chargedNowCents: 7000,
        recurringCents: 21700,
        paymentUrl: 'https://asaas/i/dif',
      });
    });

    it('no anual: a anuidade sobe 11 mensalidades do módulo e a diferença é proporcional ao resto do ano', async () => {
      withSubscription(
        startSubscription({
          cycle: 'YEARLY',
          value: 1617,
          recurringValueCents: 161700,
        }),
      );
      withGatewayPayments([]);
      const result = await service.apply(
        ADMIN,
        { modules: ['nota_fiscal'], termsAcceptance: ACCEPT },
        META,
      );
      expect(gateway.updateAsaasSubscription).toHaveBeenCalledWith('sub_1', {
        value: 2387,
        updatePendingPayments: false,
      });
      expect(tx.subscription.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            additionalUsers: 0,
            value: 2387,
            recurringValueCents: 238700,
          },
        }),
      );
      expect(result).toMatchObject({ cycle: 'YEARLY', chargedNowCents: 77000 });
    });

    it('no anual parcelado: não há assinatura no Asaas; o valor novo fica para a renovação e a diferença é cobrada agora', async () => {
      withSubscription(
        startSubscription({
          cycle: 'YEARLY',
          billingMode: 'ASAAS_INSTALLMENT',
          asaasSubscriptionId: 'inst_sub-1',
          asaasInstallmentId: 'ins_1',
          value: 1617,
          recurringValueCents: 161700,
        }),
      );
      const result = await service.apply(
        ADMIN,
        { additionalUsers: 1, termsAcceptance: ACCEPT },
        META,
      );
      expect(gateway.getAsaasSubscription).not.toHaveBeenCalled();
      expect(gateway.updateAsaasSubscription).not.toHaveBeenCalled();
      expect(tx.subscription.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            additionalUsers: 1,
            value: 1782,
            recurringValueCents: 178200,
          },
        }),
      );
      expect(result).toMatchObject({ chargedNowCents: 16500 });
    });

    it('no anual parcelado com parcela vencida: pede regularização', async () => {
      withSubscription(
        startSubscription({
          cycle: 'YEARLY',
          billingMode: 'ASAAS_INSTALLMENT',
          asaasSubscriptionId: 'inst_sub-1',
          asaasInstallmentId: 'ins_1',
          value: 1617,
        }),
      );
      gateway.getChargesOf.mockResolvedValue([
        { id: 'pay_p3', status: 'OVERDUE', dueDate: '2000-01-10' },
      ]);
      await expect(
        service.apply(
          ADMIN,
          { additionalUsers: 1, termsAcceptance: ACCEPT },
          META,
        ),
      ).rejects.toMatchObject({
        response: { code: 'REGULARIZATION_REQUIRED' },
      });
      expect(gateway.createCharge).not.toHaveBeenCalled();
    });

    it('a diferença abaixo do mínimo do Asaas não é cobrada', async () => {
      // Renovação amanhã: 1 dia de R$ 70 por mês não chega a R$ 5
      const amanha = new Date(Date.now() + 86_400_000);
      withSubscription(startSubscription(), {
        current: {
          id: 'sub-1',
          payments: [{ status: 'PENDING', dueDate: amanha }],
        },
      });
      const result = await service.apply(
        ADMIN,
        { modules: ['nota_fiscal'], termsAcceptance: ACCEPT },
        META,
      );
      expect(gateway.createCharge).not.toHaveBeenCalled();
      expect(tx.payment.create).not.toHaveBeenCalled();
      expect(result).toMatchObject({ chargedNowCents: 0, paymentUrl: null });
    });

    it('usuários adicionais entram pela quantidade nova', async () => {
      await service.apply(
        ADMIN,
        { additionalUsers: 2, termsAcceptance: ACCEPT },
        META,
      );
      expect(gateway.updateAsaasSubscription).toHaveBeenCalledWith('sub_1', {
        value: 177,
        updatePendingPayments: false,
      });
      expect(tx.subscription.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ additionalUsers: 2, value: 177 }),
        }),
      );
    });

    it('parte da mensalidade atual: desconto antigo da assinatura continua', async () => {
      withSubscription(
        startSubscription({ value: 117.6, recurringValueCents: null }),
      );
      await service.apply(
        ADMIN,
        { modules: ['nota_fiscal'], termsAcceptance: ACCEPT },
        META,
      );
      expect(gateway.updateAsaasSubscription).toHaveBeenCalledWith('sub_1', {
        value: 187.6,
        updatePendingPayments: false,
      });
      // Assinatura antiga não ganha o campo novo: a rotina de cupom antiga
      // depende de ele estar vazio.
      expect(tx.subscription.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { additionalUsers: 0, value: 187.6 },
        }),
      );
    });

    it('só administrador inclui complementos', async () => {
      await expect(
        service.apply(
          { ...ADMIN, isAdmin: false },
          { modules: ['nota_fiscal'], termsAcceptance: ACCEPT },
          META,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it.each([
      [
        'módulo já contratado',
        () => withSubscription(startSubscription(comNotaFiscal)),
        { modules: ['nota_fiscal'] },
        'MODULE_ALREADY_CONTRACTED',
      ],
      [
        'módulo que o plano já inclui',
        () => undefined,
        { modules: ['orcamentos'] },
        'MODULE_INCLUDED_IN_PLAN',
      ],
      ['nada escolhido', () => undefined, {}, 'NOTHING_TO_CHANGE'],
      [
        'menos usuários do que já tem',
        () => withSubscription(startSubscription({ additionalUsers: 3 })),
        { additionalUsers: 1 },
        'USERS_REDUCTION_NOT_AVAILABLE',
      ],
      [
        'assinatura sem cobrança no gateway',
        () =>
          withSubscription(
            startSubscription({ asaasSubscriptionId: 'manual_1' }),
          ),
        { modules: ['nota_fiscal'] },
        'COMPLEMENTS_NOT_AVAILABLE',
      ],
    ])('recusa %s', async (_, arrange, request, code) => {
      arrange();
      await expect(
        service.apply(ADMIN, { ...request, termsAcceptance: ACCEPT }, META),
      ).rejects.toMatchObject({ response: { code } });
      expect(gateway.updateAsaasSubscription).not.toHaveBeenCalled();
    });

    it('com cobrança em aberto, pede regularização antes', async () => {
      withSubscription(startSubscription(), {
        intent: 'REGULARIZATION',
        hasOpenCharge: true,
      });
      await expect(
        service.apply(
          ADMIN,
          { modules: ['nota_fiscal'], termsAcceptance: ACCEPT },
          META,
        ),
      ).rejects.toMatchObject({
        response: { code: 'REGULARIZATION_REQUIRED' },
      });
      expect(gateway.updateAsaasSubscription).not.toHaveBeenCalled();
    });

    it('cobrança vencida no Asaas que o banco não viu também pede regularização', async () => {
      withGatewayPayments([
        { id: 'pay_due', value: 147, dueDate: '2000-01-15', status: 'OVERDUE' },
      ]);
      await expect(
        service.apply(
          ADMIN,
          { modules: ['nota_fiscal'], termsAcceptance: ACCEPT },
          META,
        ),
      ).rejects.toMatchObject({
        response: { code: 'REGULARIZATION_REQUIRED' },
      });
      expect(gateway.updateAsaasSubscription).not.toHaveBeenCalled();
    });

    it('contratação em andamento vai substituir a assinatura: espera', async () => {
      tx.subscription.findFirst.mockResolvedValue({ id: 'sub-temp' });
      await expect(
        service.apply(
          ADMIN,
          { modules: ['nota_fiscal'], termsAcceptance: ACCEPT },
          META,
        ),
      ).rejects.toMatchObject({ response: { code: 'CHECKOUT_IN_PROGRESS' } });
    });

    it('valor que mudou desde o resumo é recusado', async () => {
      await expect(
        service.apply(
          ADMIN,
          {
            modules: ['nota_fiscal'],
            expectedRecurringCents: 20000,
            termsAcceptance: ACCEPT,
          },
          META,
        ),
      ).rejects.toMatchObject({
        response: { code: 'PRICE_CHANGED', quote: { recurringCents: 21700 } },
      });
    });
  });

  describe('faixas de espaço dos arquivos de produção (GP-48 item 27)', () => {
    const GB = 1024 ** 3;
    // Todas fora do catálogo desde 11/12/2026: só quando o espaço acaba
    const tier = (gb: number, price: number, listed = false) => ({
      id: `f-${gb}`,
      key: `production_storage_${gb}gb`,
      name: `Arquivos de produção · ${gb} GB`,
      price,
      isActive: true,
      storageGb: gb,
      listed,
    });
    const T50 = tier(50, 3990);
    const T200 = tier(200, 9990);
    const T1TB = tier(1000, 39990);
    const com50 = startSubscription({
      value: 186.9,
      recurringValueCents: 18690,
      subscriptionFeatures: [
        { id: 'sf-50', isActive: true, price: 3990, feature: T50 },
      ],
    });
    const com200 = startSubscription({
      value: 246.9,
      recurringValueCents: 24690,
      subscriptionFeatures: [
        { id: 'sf-200', isActive: true, price: 9990, feature: T200 },
      ],
    });
    const used = (bytes: number) =>
      prisma.productionAttachmentVersion.aggregate.mockResolvedValue({
        _sum: { size: bytes },
      });

    it('contratar outra faixa troca a contratada: a mensalidade sobe só a diferença', async () => {
      withSubscription(com50);
      prisma.feature.findMany.mockResolvedValue([T200]);
      used(45 * GB);
      const quote: any = await service.quote('company-1', {
        modules: ['production_storage_200gb'],
      } as any);
      expect(quote.deltaCycleCents).toBe(6000);
      expect(quote.recurringCents).toBe(24690);
    });

    it('uma faixa menor que a contratada não é oferecida', async () => {
      withSubscription(com200);
      prisma.feature.findMany.mockResolvedValue([T50]);
      used(180 * GB);
      await expect(
        service.quote('company-1', {
          modules: ['production_storage_50gb'],
        } as any),
      ).rejects.toMatchObject({ response: { code: 'MODULE_NOT_AVAILABLE' } });
    });

    it('sem faixa, nenhuma aparece até a cota grátis passar de 80%', async () => {
      prisma.feature.findMany.mockResolvedValue([T50, T200, T1TB]);
      used(100 * 1024 ** 2);
      let view: any = await service.current('company-1');
      expect(view.availableModules.map((m) => m.key)).toEqual([]);

      used(900 * 1024 ** 2);
      view = await service.current('company-1');
      expect(view.availableModules.map((m) => m.key)).toEqual([
        'production_storage_50gb',
        'production_storage_200gb',
        'production_storage_1000gb',
      ]);
    });

    it('duas faixas de uma vez é recusado', async () => {
      prisma.feature.findMany.mockResolvedValue([T50, T200]);
      used(900 * 1024 ** 2);
      await expect(
        service.quote('company-1', {
          modules: ['production_storage_50gb', 'production_storage_200gb'],
        } as any),
      ).rejects.toMatchObject({ response: { code: 'STORAGE_TIER_SINGLE' } });
    });

    it('com faixa, a maior só aparece quando a contratada passa de 80%', async () => {
      withSubscription(com200);
      prisma.feature.findMany.mockResolvedValue([T50, T200, T1TB]);
      used(100 * GB);
      let view: any = await service.current('company-1');
      expect(view.availableModules.map((m) => m.key)).toEqual([]);

      used(170 * GB);
      view = await service.current('company-1');
      expect(view.availableModules.map((m) => m.key)).toEqual([
        'production_storage_1000gb',
      ]);
    });

    describe('o 1 TB pedido direto pela API', () => {
      const pedir1TB = () =>
        service.quote('company-1', {
          modules: ['production_storage_1000gb'],
        } as any);

      beforeEach(() => prisma.feature.findMany.mockResolvedValue([T1TB]));

      it('sem faixa e com a cota grátis folgada, é recusado como módulo indisponível', async () => {
        used(100 * 1024 ** 2);
        await expect(pedir1TB()).rejects.toMatchObject({
          response: { code: 'MODULE_NOT_AVAILABLE' },
        });
      });

      it('com a faixa abaixo de 80%, é recusado', async () => {
        withSubscription(com200);
        used(100 * GB);
        await expect(pedir1TB()).rejects.toMatchObject({
          response: { code: 'MODULE_NOT_AVAILABLE' },
        });
      });

      it('na apply também: nada vai ao Asaas', async () => {
        withSubscription(com200);
        used(100 * GB);
        await expect(
          service.apply(
            ADMIN,
            {
              modules: ['production_storage_1000gb'],
              termsAcceptance: ACCEPT,
            },
            META,
          ),
        ).rejects.toMatchObject({
          response: { code: 'MODULE_NOT_AVAILABLE' },
        });
        expect(gateway.updateAsaasSubscription).not.toHaveBeenCalled();
      });

      it('com a faixa passando de 80%, é contratado no lugar dela', async () => {
        withSubscription(com200);
        used(170 * GB);
        const quote: any = await pedir1TB();
        expect(quote.deltaCycleCents).toBe(30000);
        expect(quote.recurringCents).toBe(54690);
      });
    });
  });

  describe('quando o gateway ou o banco falham', () => {
    const include = () =>
      service.apply(
        ADMIN,
        { modules: ['nota_fiscal'], termsAcceptance: ACCEPT },
        META,
      );

    it('Asaas recusa a assinatura: nada é registrado', async () => {
      gateway.updateAsaasSubscription.mockRejectedValue(new Error('fora'));
      await expect(include()).rejects.toThrow(BadGatewayException);
      expect(tx.subscriptionFeature.upsert).not.toHaveBeenCalled();
    });

    it('Asaas recusa a mensalidade já gerada: o valor da assinatura volta', async () => {
      gateway.updateAsaasPayment.mockRejectedValue(new Error('fora'));
      await expect(include()).rejects.toThrow(BadGatewayException);
      expect(gateway.updateAsaasSubscription).toHaveBeenLastCalledWith(
        'sub_1',
        { value: 147, updatePendingPayments: false },
      );
      expect(tx.subscriptionFeature.upsert).not.toHaveBeenCalled();
    });

    it('banco falha depois do Asaas: o Asaas é desfeito', async () => {
      tx.subscription.update.mockRejectedValue(new Error('deadlock'));
      await expect(include()).rejects.toThrow('deadlock');
      expect(gateway.updateAsaasPayment).toHaveBeenLastCalledWith('pay_next', {
        value: 147,
      });
      expect(gateway.updateAsaasSubscription).toHaveBeenLastCalledWith(
        'sub_1',
        { value: 147, updatePendingPayments: false },
      );
      // A cobrança da diferença também sai
      expect(gateway.deleteAsaasPayment).toHaveBeenCalledWith('pay_dif');
      expect(acceptance.record).not.toHaveBeenCalled();
    });

    it('Asaas recusa a cobrança da diferença: o valor da assinatura volta', async () => {
      gateway.createCharge.mockRejectedValue(new Error('fora'));
      await expect(include()).rejects.toThrow(BadGatewayException);
      expect(gateway.updateAsaasSubscription).toHaveBeenLastCalledWith(
        'sub_1',
        { value: 147, updatePendingPayments: false },
      );
      expect(tx.subscriptionFeature.upsert).not.toHaveBeenCalled();
    });
  });

  describe('retirar módulo', () => {
    it('retirar módulo tira o valor das mensalidades não pagas e o acesso', async () => {
      withSubscription(startSubscription(comNotaFiscal));
      withGatewayPayments([
        {
          id: 'pay_next',
          value: 217,
          dueDate: '2099-01-15',
          status: 'PENDING',
        },
      ]);

      await service.removeModule(ADMIN, 'sub-1', 'nota_fiscal');

      expect(gateway.updateAsaasSubscription).toHaveBeenCalledWith('sub_1', {
        value: 147,
        updatePendingPayments: false,
      });
      expect(gateway.updateAsaasPayment).toHaveBeenCalledWith('pay_next', {
        value: 147,
      });
      expect(tx.subscriptionFeature.delete).toHaveBeenCalledWith({
        where: { id: 'sf-nf' },
      });
      expect(tx.subscriptionHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ action: 'MODULE_REMOVED' }),
      });
    });

    it('retirar com cobrança vencida é permitido e não mexe na vencida', async () => {
      withSubscription(startSubscription(comNotaFiscal), {
        intent: 'REGULARIZATION',
        hasOpenCharge: true,
      });
      withGatewayPayments([
        { id: 'pay_due', value: 217, dueDate: '2000-01-15', status: 'OVERDUE' },
      ]);

      await service.removeModule(ADMIN, 'sub-1', 'nota_fiscal');

      expect(gateway.updateAsaasSubscription).toHaveBeenCalledWith('sub_1', {
        value: 147,
        updatePendingPayments: false,
      });
      expect(gateway.updateAsaasPayment).not.toHaveBeenCalled();
    });

    it('só administrador retira módulo', async () => {
      await expect(
        service.removeModule(
          { ...ADMIN, isAdmin: false },
          'sub-1',
          'nota_fiscal',
        ),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('retirar usuários adicionais', () => {
    // Start com 4 usuários adicionais: 147 + 4 × 15 = 207 por mês.
    const comQuatroUsuarios = { value: 207, recurringValueCents: 20700 };

    beforeEach(() => {
      withSubscription(
        startSubscription({ ...comQuatroUsuarios, additionalUsers: 4 }),
      );
      withGatewayPayments([
        // A mensalidade que o Asaas já gerou com os 4 adicionais.
        {
          id: 'pay_next',
          value: 207,
          dueDate: '2099-01-15',
          status: 'PENDING',
        },
        {
          id: 'pay_paid',
          value: 207,
          dueDate: '2000-01-15',
          status: 'RECEIVED',
        },
      ]);
    });

    it('volta aos usuários do plano: a assinatura e a mensalidade já gerada deixam de cobrá-los', async () => {
      await service.removeAdditionalUsers(ADMIN, 'sub-1', 0);

      expect(gateway.updateAsaasSubscription).toHaveBeenCalledWith('sub_1', {
        value: 147,
        updatePendingPayments: false,
      });
      expect(gateway.updateAsaasPayment).toHaveBeenCalledTimes(1);
      expect(gateway.updateAsaasPayment).toHaveBeenCalledWith('pay_next', {
        value: 147,
      });
      expect(tx.subscription.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            additionalUsers: 0,
            value: 147,
            recurringValueCents: 14700,
          }),
        }),
      );
      expect(tx.payment.updateMany).toHaveBeenCalledWith({
        where: { asaasPaymentId: 'pay_next' },
        data: { value: 147 },
      });
      expect(tx.subscriptionHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'USERS_REMOVED',
          description: '4 usuários adicionais retirados (de 4 para 0).',
        }),
      });
      // Retirar não é contratar: sem aceite dos Termos.
      expect(acceptance.record).not.toHaveBeenCalled();
    });

    it('retira só parte: fica com os que sobram', async () => {
      await service.removeAdditionalUsers(ADMIN, 'sub-1', 1);

      expect(gateway.updateAsaasSubscription).toHaveBeenCalledWith('sub_1', {
        value: 162,
        updatePendingPayments: false,
      });
      expect(tx.subscription.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ additionalUsers: 1, value: 162 }),
        }),
      );
    });

    it('mais usuários ativos do que o plano passa a permitir: recusa sem mexer no Asaas', async () => {
      // 3 do plano + 4 adicionais, todos em uso; com 1 adicional cabem 4.
      prisma.employee.count.mockResolvedValue(6);

      await expect(
        service.removeAdditionalUsers(ADMIN, 'sub-1', 1),
      ).rejects.toMatchObject({
        response: {
          code: 'USERS_IN_USE',
          usersInUse: 6,
          allowedUsers: 4,
          message: expect.stringContaining('Desative 2 usuários'),
        },
      });
      expect(gateway.updateAsaasSubscription).not.toHaveBeenCalled();
      expect(tx.subscription.update).not.toHaveBeenCalled();
    });

    it('plano sem limite de usuários: não confere os ativos', async () => {
      prisma.planLimit.findFirst.mockResolvedValue({ value: -1 });
      prisma.employee.count.mockResolvedValue(50);

      await service.removeAdditionalUsers(ADMIN, 'sub-1', 0);

      expect(gateway.updateAsaasSubscription).toHaveBeenCalled();
    });

    it('com cobrança vencida é permitido e não mexe na vencida', async () => {
      withSubscription(
        startSubscription({ ...comQuatroUsuarios, additionalUsers: 4 }),
        { intent: 'REGULARIZATION', hasOpenCharge: true },
      );
      withGatewayPayments([
        { id: 'pay_due', value: 207, dueDate: '2000-01-15', status: 'OVERDUE' },
      ]);

      await service.removeAdditionalUsers(ADMIN, 'sub-1', 0);

      expect(gateway.updateAsaasSubscription).toHaveBeenCalledWith('sub_1', {
        value: 147,
        updatePendingPayments: false,
      });
      expect(gateway.updateAsaasPayment).not.toHaveBeenCalled();
    });

    it('quantidade igual ou maior que a atual não é retirada', async () => {
      await expect(
        service.removeAdditionalUsers(ADMIN, 'sub-1', 4),
      ).rejects.toMatchObject({ response: { code: 'NOTHING_TO_CHANGE' } });
      await expect(
        service.removeAdditionalUsers(ADMIN, 'sub-1', 6),
      ).rejects.toMatchObject({ response: { code: 'NOTHING_TO_CHANGE' } });
      expect(gateway.updateAsaasSubscription).not.toHaveBeenCalled();
    });

    it('é do Usuário nº 1: outro administrador é recusado (contrato, 4.2)', async () => {
      await expect(
        service.removeAdditionalUsers(
          { ...ADMIN, userId: 'outro-admin' },
          'sub-1',
          0,
        ),
      ).rejects.toMatchObject({ response: { code: 'OWNER_ONLY' } });
      expect(gateway.updateAsaasSubscription).not.toHaveBeenCalled();
    });

    it('plano anual: a anuidade cai 11 mensalidades por usuário, sem devolução agora', async () => {
      // 1617 + 4 × 15 × 11 = 2277 por ano
      withSubscription(
        startSubscription({
          value: 2277,
          recurringValueCents: 227700,
          additionalUsers: 4,
          cycle: 'YEARLY',
        }),
      );
      withGatewayPayments([]);
      await service.removeAdditionalUsers(ADMIN, 'sub-1', 0);
      expect(gateway.updateAsaasSubscription).toHaveBeenCalledWith('sub_1', {
        value: 1617,
        updatePendingPayments: false,
      });
      expect(gateway.createCharge).not.toHaveBeenCalled();
    });
  });
});
