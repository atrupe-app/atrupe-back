import { Test, TestingModule } from '@nestjs/testing';
import {
  UnauthorizedException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { SubscriptionsService } from './subscriptions.service';
import { PrismaService } from 'src/config/prisma/prisma.service';
import { AsaasGatewayService } from './asaas-gateway.service';
import { SubscriptionBlockService } from './subscription-block.service';

// Mock argon2 globally
jest.mock('argon2', () => ({
  verify: jest.fn(),
  hash: jest.fn(),
}));

import * as argon2 from 'argon2';

describe('SubscriptionsService', () => {
  let service: SubscriptionsService;

  const mockPrismaService = {
    user: { findFirst: jest.fn(), findUnique: jest.fn() },
    subscription: {
      findUnique: jest.fn(),
      update: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      deleteMany: jest.fn(),
    },
    subscriptionFeature: {
      create: jest.fn(),
      delete: jest.fn(),
      deleteMany: jest.fn(),
    },
    subscriptionHistory: {
      create: jest.fn(),
      deleteMany: jest.fn(),
      findFirst: jest.fn(),
    },
    company: {
      findUnique: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    customer: { delete: jest.fn() },
    employee: { findMany: jest.fn(), deleteMany: jest.fn() },
    plan: { findUnique: jest.fn() },
    feature: { findUnique: jest.fn() },
    planFeature: { findFirst: jest.fn() },
    payment: {
      deleteMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn(),
    },
    $transaction: jest.fn(),
  };

  const mockAsaasGatewayService = {
    cancelAsaasSubscription: jest.fn(),
    updateAsaasSubscription: jest.fn(),
    getAsaasSubscriptionPayments: jest.fn(),
    getChargesOf: jest.fn(),
    createCharge: jest.fn(),
    updateAsaasPayment: jest.fn(),
    deleteAsaasPayment: jest.fn(),
  };

  const mockSubscriptionBlockService = {
    unblockCompany: jest.fn(),
    previewCompanyCharges: jest.fn(),
    syncCompanyCharges: jest.fn(),
    activateIfContractPaid: jest.fn(),
    hasOpenDebt: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SubscriptionsService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: AsaasGatewayService, useValue: mockAsaasGatewayService },
        {
          provide: SubscriptionBlockService,
          useValue: mockSubscriptionBlockService,
        },
      ],
    }).compile();

    service = module.get<SubscriptionsService>(SubscriptionsService);
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('extendTrialPeriod', () => {
    it('should throw UnauthorizedException when admin not found', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue(null);

      await expect(
        service.extendTrialPeriod('sub-1', 'password', 'invalid-admin'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should throw UnauthorizedException when password is wrong', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'admin-1',
        password: 'hashed',
        name: 'Admin',
      });
      (argon2.verify as jest.Mock).mockResolvedValue(false);

      await expect(
        service.extendTrialPeriod('sub-1', 'wrong-pass', 'admin-1'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should throw NotFoundException when subscription not found', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'admin-1',
        password: 'hashed',
        name: 'Admin',
      });
      (argon2.verify as jest.Mock).mockResolvedValue(true);
      mockPrismaService.subscription.findUnique.mockResolvedValue(null);

      await expect(
        service.extendTrialPeriod('invalid-sub', 'password', 'admin-1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw BadRequestException for non-TRIAL plan', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'admin-1',
        password: 'hashed',
        name: 'Admin',
      });
      (argon2.verify as jest.Mock).mockResolvedValue(true);
      mockPrismaService.subscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        plan: { planType: 'START' },
        Company: { name: 'Test' },
      });

      await expect(
        service.extendTrialPeriod('sub-1', 'password', 'admin-1'),
      ).rejects.toThrow(BadRequestException);
    });

    it('should extend trial by 7 days from today', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'admin-1',
        password: 'hashed',
        name: 'Admin',
      });
      (argon2.verify as jest.Mock).mockResolvedValue(true);

      const oldDueDate = new Date('2026-01-01');
      mockPrismaService.subscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        nextDueDate: oldDueDate,
        plan: { planType: 'TRIAL' },
        Company: { name: 'Test Company' },
      });
      mockPrismaService.subscription.update.mockResolvedValue({
        id: 'sub-1',
        plan: { planType: 'TRIAL' },
        Company: { name: 'Test Company' },
        customer: {},
      });

      const result = await service.extendTrialPeriod(
        'sub-1',
        'password',
        'admin-1',
      );

      expect(result.previousDueDate).toEqual(oldDueDate);
      expect(result.newDueDate).toBeDefined();

      // New due date should be ~7 days from now
      const now = new Date();
      const expectedMin = new Date(now);
      expectedMin.setDate(expectedMin.getDate() + 6);
      const expectedMax = new Date(now);
      expectedMax.setDate(expectedMax.getDate() + 8);

      expect(result.newDueDate.getTime()).toBeGreaterThan(
        expectedMin.getTime(),
      );
      expect(result.newDueDate.getTime()).toBeLessThan(expectedMax.getTime());

      expect(mockPrismaService.subscription.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'sub-1' },
          data: expect.objectContaining({
            nextDueDate: expect.any(Date),
          }),
        }),
      );
    });
  });

  describe('changePlan', () => {
    const currentSubscription = {
      id: 'sub-1',
      companyId: 'company-1',
      planId: 'plan-start',
      asaasSubscriptionId: 'sub_123',
      additionalUsers: 2,
      cycle: 'MONTHLY',
      billingType: 'PIX',
      value: 157,
      recurringValueCents: null,
      nextDueDate: new Date('2026-07-01T12:00:00.000Z'),
      plan: { name: 'Start' },
      customer: { asaasCustomerId: 'cus_1' },
      subscriptionFeatures: [
        { isActive: true, price: 7000, feature: { key: 'nota_fiscal' } },
      ],
    };

    const litePlan = {
      id: 'plan-lite',
      name: 'Lite',
      isActive: true,
      basePrice: 23000,
      additionalUserPrice: 1500,
    };

    beforeEach(() => {
      mockPrismaService.$transaction.mockImplementation((fn: any) =>
        fn(mockPrismaService),
      );
      mockAsaasGatewayService.getChargesOf.mockResolvedValue([]);
      mockAsaasGatewayService.createCharge.mockResolvedValue({
        id: 'pay_dif',
        dueDate: '2026-06-18',
        invoiceUrl: 'https://asaas/i/dif',
      });
      mockPrismaService.subscription.update.mockResolvedValue({
        id: 'sub-1',
        planId: 'plan-lite',
      });
    });

    it('deve lançar NotFoundException se não houver assinatura Asaas', async () => {
      mockPrismaService.subscription.findFirst.mockResolvedValue(null);

      await expect(
        service.changePlan('company-1', 'plan-lite'),
      ).rejects.toThrow(NotFoundException);
      expect(
        mockAsaasGatewayService.updateAsaasSubscription,
      ).not.toHaveBeenCalled();
    });

    it('deve lançar NotFoundException se o plano não existir', async () => {
      mockPrismaService.subscription.findFirst.mockResolvedValue(
        currentSubscription,
      );
      mockPrismaService.plan.findUnique.mockResolvedValue(null);

      await expect(service.changePlan('company-1', 'plan-x')).rejects.toThrow(
        NotFoundException,
      );
      expect(
        mockAsaasGatewayService.updateAsaasSubscription,
      ).not.toHaveBeenCalled();
    });

    it('deve recusar plano indisponível para contratação', async () => {
      mockPrismaService.subscription.findFirst.mockResolvedValue(
        currentSubscription,
      );
      mockPrismaService.plan.findUnique.mockResolvedValue({
        ...litePlan,
        isActive: false,
      });

      await expect(
        service.changePlan('company-1', 'plan-lite'),
      ).rejects.toThrow(BadRequestException);
      expect(
        mockAsaasGatewayService.updateAsaasSubscription,
      ).not.toHaveBeenCalled();
    });

    it('deve recusar plano sem preço definido', async () => {
      mockPrismaService.subscription.findFirst.mockResolvedValue(
        currentSubscription,
      );
      mockPrismaService.plan.findUnique.mockResolvedValue({
        ...litePlan,
        basePrice: 0,
      });

      await expect(
        service.changePlan('company-1', 'plan-lite'),
      ).rejects.toThrow(BadRequestException);
      expect(
        mockAsaasGatewayService.updateAsaasSubscription,
      ).not.toHaveBeenCalled();
    });

    it('deve recusar troca para o mesmo plano', async () => {
      mockPrismaService.subscription.findFirst.mockResolvedValue({
        ...currentSubscription,
        planId: 'plan-lite',
      });
      mockPrismaService.plan.findUnique.mockResolvedValue(litePlan);

      await expect(
        service.changePlan('company-1', 'plan-lite'),
      ).rejects.toThrow(BadRequestException);
      expect(
        mockAsaasGatewayService.updateAsaasSubscription,
      ).not.toHaveBeenCalled();
    });

    it('deve reiniciar o ciclo quando há cobrança vencida', async () => {
      mockPrismaService.subscription.findFirst.mockResolvedValue(
        currentSubscription,
      );
      mockPrismaService.plan.findUnique.mockResolvedValue(litePlan);
      mockAsaasGatewayService.getChargesOf.mockResolvedValue([
        { id: 'pay_2', status: 'PENDING', dueDate: '2026-07-16' },
        { id: 'pay_1', status: 'OVERDUE', dueDate: '2026-06-16' },
      ]);

      const hoje = new Date().toISOString().split('T')[0];

      await service.changePlan('company-1', 'plan-lite');

      // base 23000 + módulo 7000 + 2 usuários * 1500 = 33000 centavos => R$ 330
      // A cobrança mais antiga vira a fatura de reativação: valor do NOVO
      // plano, vencendo hoje — nada do período bloqueado é cobrado.
      expect(mockAsaasGatewayService.updateAsaasPayment).toHaveBeenCalledWith(
        'pay_1',
        {
          value: 330,
          dueDate: hoje,
          description: 'Assinatura Lite',
        },
      );

      // A cobrança do período não usufruído é descartada
      expect(mockAsaasGatewayService.deleteAsaasPayment).toHaveBeenCalledWith(
        'pay_2',
      );
      expect(mockAsaasGatewayService.deleteAsaasPayment).toHaveBeenCalledTimes(
        1,
      );

      // Assinatura passa a valer o novo plano com o próximo vencimento à frente
      expect(
        mockAsaasGatewayService.updateAsaasSubscription,
      ).toHaveBeenCalledWith(
        'sub_123',
        expect.objectContaining({
          value: 330,
          description: 'Assinatura Lite',
          nextDueDate: expect.any(String),
          updatePendingPayments: false,
        }),
      );

      // A reativação já cobra o plano novo: não há diferença à parte
      expect(mockAsaasGatewayService.createCharge).not.toHaveBeenCalled();
      // Nunca cancela a assinatura (isso órfãozaria as cobranças)
      expect(
        mockAsaasGatewayService.cancelAsaasSubscription,
      ).not.toHaveBeenCalled();
    });

    it('não deve remover cobranças se a fatura de reativação falhar', async () => {
      mockPrismaService.subscription.findFirst.mockResolvedValue(
        currentSubscription,
      );
      mockPrismaService.plan.findUnique.mockResolvedValue(litePlan);
      mockAsaasGatewayService.getChargesOf.mockResolvedValue([
        { id: 'pay_1', status: 'OVERDUE', dueDate: '2026-06-16' },
        { id: 'pay_2', status: 'PENDING', dueDate: '2026-07-16' },
      ]);
      mockAsaasGatewayService.updateAsaasPayment.mockRejectedValue(
        new Error('Asaas indisponível'),
      );

      await expect(
        service.changePlan('company-1', 'plan-lite'),
      ).rejects.toThrow('Asaas indisponível');

      // O cliente nunca pode ficar sem nenhuma cobrança pagável
      expect(mockAsaasGatewayService.deleteAsaasPayment).not.toHaveBeenCalled();
      mockAsaasGatewayService.updateAsaasPayment.mockReset();
    });

    it('changePlanAsAdmin: recusa senha gerencial incorreta', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'admin-1',
        password: 'hashed',
      });
      (argon2.verify as jest.Mock).mockResolvedValue(false);

      await expect(
        service.changePlanAsAdmin(
          'company-1',
          'plan-lite',
          'senha-errada',
          'admin-1',
        ),
      ).rejects.toThrow(UnauthorizedException);

      // Não pode chegar a mexer na assinatura sem autorização
      expect(mockPrismaService.subscription.findFirst).not.toHaveBeenCalled();
    });

    it('changePlanAsAdmin: com senha válida delega para changePlan', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'admin-1',
        password: 'hashed',
      });
      (argon2.verify as jest.Mock).mockResolvedValue(true);
      mockPrismaService.subscription.findFirst.mockResolvedValue(
        currentSubscription,
      );
      mockPrismaService.plan.findUnique.mockResolvedValue(litePlan);

      await service.changePlanAsAdmin(
        'company-1',
        'plan-lite',
        'senha-certa',
        'admin-1',
      );

      expect(
        mockAsaasGatewayService.updateAsaasSubscription,
      ).toHaveBeenCalledWith(
        'sub_123',
        expect.objectContaining({ value: 330, description: 'Assinatura Lite' }),
      );
      expect(mockPrismaService.subscription.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ planId: 'plan-lite' }),
        }),
      );
    });

    it('mensal em dia: troca na hora, a mensalidade já gerada vem com o valor novo e a diferença dos dias que faltam é cobrada agora', async () => {
      mockPrismaService.subscription.findFirst.mockResolvedValue(
        currentSubscription,
      );
      mockPrismaService.plan.findUnique.mockResolvedValue(litePlan);
      mockAsaasGatewayService.getChargesOf.mockResolvedValue([
        { id: 'pay_9', status: 'PENDING', dueDate: '2026-07-01' },
      ]);

      const result = await service.changePlan('company-1', 'plan-lite', {
        now: new Date('2026-06-16T12:00:00.000Z'),
      });

      expect(
        mockAsaasGatewayService.updateAsaasSubscription,
      ).toHaveBeenCalledWith('sub_123', {
        value: 330,
        description: 'Assinatura Lite',
        updatePendingPayments: false,
      });
      expect(mockAsaasGatewayService.updateAsaasPayment).toHaveBeenCalledWith(
        'pay_9',
        { value: 330, description: 'Assinatura Lite' },
      );
      expect(mockAsaasGatewayService.deleteAsaasPayment).not.toHaveBeenCalled();

      // (330 - 157) por 15 dos 30 dias até 01/07 = R$ 86,50
      expect(mockAsaasGatewayService.createCharge).toHaveBeenCalledWith(
        expect.objectContaining({
          customer: 'cus_1',
          billingType: 'UNDEFINED',
          value: 86.5,
          externalReference: 'proporcional:sub-1',
        }),
      );
      expect(mockPrismaService.payment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            subscriptionId: 'sub-1',
            asaasPaymentId: 'pay_dif',
            value: 86.5,
            kind: 'PRORATION',
          }),
        }),
      );
      expect(mockPrismaService.subscription.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'sub-1' },
          data: { planId: 'plan-lite', value: 330 },
        }),
      );
      expect(result).toEqual(
        expect.objectContaining({
          chargedNowCents: 8650,
          paymentUrl: 'https://asaas/i/dif',
        }),
      );
    });

    it('anual em dia: o valor do ciclo é de 11 mensalidades e a diferença é proporcional aos dias até a renovação', async () => {
      mockPrismaService.subscription.findFirst.mockResolvedValue({
        ...currentSubscription,
        cycle: 'YEARLY',
        value: 1727,
        recurringValueCents: 172700,
        nextDueDate: new Date('2027-01-01T12:00:00.000Z'),
      });
      mockPrismaService.plan.findUnique.mockResolvedValue(litePlan);

      const result = await service.changePlan('company-1', 'plan-lite', {
        now: new Date('2026-07-02T12:00:00.000Z'),
      });

      expect(
        mockAsaasGatewayService.updateAsaasSubscription,
      ).toHaveBeenCalledWith(
        'sub_123',
        expect.objectContaining({ value: 3630 }),
      );
      // (3630 - 1727) por 183 dos 365 dias = R$ 954,11
      expect(mockAsaasGatewayService.createCharge).toHaveBeenCalledWith(
        expect.objectContaining({ value: 954.11 }),
      );
      expect(mockPrismaService.subscription.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            planId: 'plan-lite',
            value: 3630,
            recurringValueCents: 363000,
          },
        }),
      );
      expect(result.chargedNowCents).toBe(95411);
    });

    it('anual parcelado: não há assinatura no Asaas para alterar; a renovação leva o valor novo e a diferença é cobrada agora', async () => {
      mockPrismaService.subscription.findFirst.mockResolvedValue({
        ...currentSubscription,
        cycle: 'YEARLY',
        billingMode: 'ASAAS_INSTALLMENT',
        asaasSubscriptionId: 'inst_sub-1',
        asaasInstallmentId: 'ins_1',
        billingType: 'CREDIT_CARD',
        value: 1727,
        recurringValueCents: 172700,
        nextDueDate: new Date('2027-03-10T12:00:00.000Z'),
      });
      mockPrismaService.plan.findUnique.mockResolvedValue(litePlan);
      // Parcelas do ano em curso ainda por vencer: não são a renovação
      mockAsaasGatewayService.getChargesOf.mockResolvedValue([
        { id: 'pay_p7', status: 'PENDING', dueDate: '2026-10-10' },
        { id: 'pay_p8', status: 'PENDING', dueDate: '2026-11-10' },
      ]);

      const result = await service.changePlan('company-1', 'plan-lite', {
        now: new Date('2026-09-10T12:00:00.000Z'),
      });

      expect(
        mockAsaasGatewayService.updateAsaasSubscription,
      ).not.toHaveBeenCalled();
      expect(mockAsaasGatewayService.updateAsaasPayment).not.toHaveBeenCalled();
      expect(mockPrismaService.subscription.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            planId: 'plan-lite',
            value: 3630,
            recurringValueCents: 363000,
          },
        }),
      );
      // (3630 - 1727) por 181 dos 365 dias até 10/03/2027 = R$ 943,68
      expect(result.chargedNowCents).toBe(94368);
    });

    it('anual parcelado com parcela vencida: regulariza antes de trocar', async () => {
      mockPrismaService.subscription.findFirst.mockResolvedValue({
        ...currentSubscription,
        cycle: 'YEARLY',
        billingMode: 'ASAAS_INSTALLMENT',
        asaasSubscriptionId: 'inst_sub-1',
        asaasInstallmentId: 'ins_1',
      });
      mockPrismaService.plan.findUnique.mockResolvedValue(litePlan);
      mockAsaasGatewayService.getChargesOf.mockResolvedValue([
        { id: 'pay_p3', status: 'OVERDUE', dueDate: '2026-06-10' },
      ]);

      await expect(
        service.changePlan('company-1', 'plan-lite'),
      ).rejects.toThrow('parcela vencida');
      expect(mockAsaasGatewayService.createCharge).not.toHaveBeenCalled();
      expect(mockPrismaService.subscription.update).not.toHaveBeenCalled();
    });

    it('plano mais barato: nada é cobrado agora, o valor menor vale da renovação', async () => {
      mockPrismaService.subscription.findFirst.mockResolvedValue({
        ...currentSubscription,
        value: 500,
      });
      mockPrismaService.plan.findUnique.mockResolvedValue(litePlan);

      const result = await service.changePlan('company-1', 'plan-lite', {
        now: new Date('2026-06-16T12:00:00.000Z'),
      });

      expect(mockAsaasGatewayService.createCharge).not.toHaveBeenCalled();
      expect(mockPrismaService.payment.create).not.toHaveBeenCalled();
      expect(result.chargedNowCents).toBe(0);
    });

    it('se o registro falhar, a cobrança da diferença é desfeita no Asaas', async () => {
      mockPrismaService.subscription.findFirst.mockResolvedValue(
        currentSubscription,
      );
      mockPrismaService.plan.findUnique.mockResolvedValue(litePlan);
      mockPrismaService.$transaction.mockRejectedValue(new Error('banco fora'));

      await expect(
        service.changePlan('company-1', 'plan-lite', {
          now: new Date('2026-06-16T12:00:00.000Z'),
        }),
      ).rejects.toThrow('banco fora');
      expect(mockAsaasGatewayService.deleteAsaasPayment).toHaveBeenCalledWith(
        'pay_dif',
      );
    });
  });

  describe('cancelSubscription', () => {
    it('o anual não se cancela por aqui: cortaria o resto de um ano pago', async () => {
      mockPrismaService.subscription.findUnique.mockResolvedValue({
        id: 'sub-anual',
        companyId: 'company-1',
        status: 'ACTIVE',
        cycle: 'YEARLY',
        billingMode: 'ASAAS_INSTALLMENT',
        asaasSubscriptionId: 'inst_sub-anual',
        plan: { planType: 'START' },
      });
      mockPrismaService.company.findUnique.mockResolvedValue({
        ownerUserId: 'user-1',
      });

      await expect(
        service.cancelSubscription(
          'sub-anual',
          { reason: 'Preço' } as any,
          'company-1',
          'user-1',
        ),
      ).rejects.toThrow('plano anual');
      expect(
        mockAsaasGatewayService.cancelAsaasSubscription,
      ).not.toHaveBeenCalled();
    });

    it('só o administrador principal (Usuário nº 1) cancela: outro administrador é recusado', async () => {
      mockPrismaService.subscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        companyId: 'company-1',
        status: 'ACTIVE',
        cycle: 'MONTHLY',
        asaasSubscriptionId: 'sub_123',
        plan: { planType: 'START' },
      });
      mockPrismaService.company.findUnique.mockResolvedValue({
        ownerUserId: 'titular',
      });

      await expect(
        service.cancelSubscription(
          'sub-1',
          { reason: 'Preço' } as any,
          'company-1',
          'outro-admin',
        ),
      ).rejects.toMatchObject({ response: { code: 'OWNER_ONLY' } });
      expect(
        mockAsaasGatewayService.cancelAsaasSubscription,
      ).not.toHaveBeenCalled();
    });

    const mensal = {
      id: 'sub-1',
      companyId: 'company-1',
      status: 'ACTIVE',
      cycle: 'MONTHLY',
      asaasSubscriptionId: 'sub_123',
      plan: { planType: 'START' },
    };

    it('com mensalidade vencida no Asaas, não cancela (contrato, 7.5 e 8.1)', async () => {
      mockPrismaService.subscription.findUnique.mockResolvedValue(mensal);
      mockPrismaService.company.findUnique.mockResolvedValue({
        ownerUserId: 'user-1',
        blockLevel: 'NONE',
      });
      mockAsaasGatewayService.getChargesOf.mockResolvedValue([
        { status: 'OVERDUE', dueDate: '2026-09-01' },
      ]);

      await expect(
        service.cancelSubscription(
          'sub-1',
          { reason: 'Preço' } as any,
          'company-1',
          'user-1',
        ),
      ).rejects.toMatchObject({ response: { code: 'OPEN_CHARGE' } });
      expect(
        mockAsaasGatewayService.cancelAsaasSubscription,
      ).not.toHaveBeenCalled();
    });

    it('com a conta bloqueada por atraso, não cancela — bloqueio não é cancelamento', async () => {
      mockPrismaService.subscription.findUnique.mockResolvedValue(mensal);
      mockPrismaService.company.findUnique.mockResolvedValue({
        ownerUserId: 'user-1',
        blockLevel: 'PARTIAL',
      });

      await expect(
        service.cancelSubscription(
          'sub-1',
          { reason: 'Preço' } as any,
          'company-1',
          'user-1',
        ),
      ).rejects.toMatchObject({ response: { code: 'OPEN_CHARGE' } });
    });

    it('em dia, cancela e registra a confirmação das exportações', async () => {
      mockPrismaService.subscription.findUnique.mockResolvedValue(mensal);
      mockPrismaService.company.findUnique.mockResolvedValue({
        ownerUserId: 'user-1',
        blockLevel: 'NONE',
      });
      mockAsaasGatewayService.getChargesOf.mockResolvedValue([
        { status: 'RECEIVED', dueDate: '2026-09-01' },
      ]);
      const history = jest.fn();
      mockPrismaService.$transaction.mockImplementation(async (cb) =>
        cb({
          subscription: {
            update: jest.fn().mockResolvedValue({ id: 'sub-1' }),
          },
          subscriptionHistory: { create: history },
        }),
      );

      await service.cancelSubscription(
        'sub-1',
        { reason: 'Preço', exportsConfirmed: true } as any,
        'company-1',
        'user-1',
      );

      expect(
        mockAsaasGatewayService.cancelAsaasSubscription,
      ).toHaveBeenCalledWith('sub_123');
      expect(history).toHaveBeenCalledWith({
        data: expect.objectContaining({
          metadata: expect.objectContaining({ exportsConfirmed: true }),
        }),
      });
    });
  });

  describe('Sincronizar com Asaas (superadmin)', () => {
    const activeSubscription = {
      id: 'sub-1',
      companyId: 'company-1',
      status: 'ACTIVE',
      asaasSubscriptionId: 'sub_asaas',
      asaasInstallmentId: null,
      plan: { name: 'Start' },
      payments: [],
    };
    const removedCharge = {
      asaasPaymentId: 'pay_abril',
      dueDate: '2026-04-04',
      value: 147,
      localStatus: 'OVERDUE',
      asaasStatus: 'REMOVED',
      action: 'cancel',
    };
    const paidInAsaas = [
      {
        id: 'pay_setembro',
        status: 'RECEIVED',
        dueDate: '2026-09-04',
        value: 147,
      },
    ];

    it('a verificação oferece sincronizar uma assinatura ativa quando as cobranças divergem', async () => {
      mockPrismaService.subscription.findFirst.mockResolvedValue(
        activeSubscription,
      );
      mockSubscriptionBlockService.previewCompanyCharges.mockResolvedValue([
        removedCharge,
      ]);
      mockAsaasGatewayService.getChargesOf.mockResolvedValue(paidInAsaas);

      const result: any = await service.checkAsaasStatus('company-1');

      expect(result.hasPendingSync).toBe(true);
      expect(result.divergences).toEqual([removedCharge]);
      expect(result.message).toContain('divergem');
    });

    it('sem divergência, assinatura ativa e paga não oferece sincronizar', async () => {
      mockPrismaService.subscription.findFirst.mockResolvedValue(
        activeSubscription,
      );
      mockSubscriptionBlockService.previewCompanyCharges.mockResolvedValue([]);
      mockAsaasGatewayService.getChargesOf.mockResolvedValue(paidInAsaas);

      const result: any = await service.checkAsaasStatus('company-1');

      expect(result.hasPendingSync).toBe(false);
      expect(result.message).toContain('Tudo certo');
    });

    it('o botão alinha as cobranças antes de reavaliar ativação e bloqueio', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({ name: 'Ana' });
      mockSubscriptionBlockService.syncCompanyCharges.mockResolvedValue({
        created: 0,
        updated: 1,
        canceled: 2,
      });
      mockPrismaService.subscription.findFirst.mockResolvedValue(
        activeSubscription,
      );
      mockPrismaService.company.findUnique.mockResolvedValue({
        blockLevel: 'NONE',
      });

      const result = await service.syncCompanyWithAsaas('company-1', 'admin-1');

      expect(
        mockSubscriptionBlockService.syncCompanyCharges,
      ).toHaveBeenCalledWith('company-1', {
        id: 'admin-1',
        name: 'Ana (Sincronizar com Asaas)',
      });
      // Alinha uma vez só: a reavaliação não repete o alinhamento.
      expect(
        mockSubscriptionBlockService.syncCompanyCharges,
      ).toHaveBeenCalledTimes(1);
      expect(result).toEqual(
        expect.objectContaining({
          status: 'already_active',
          charges: { created: 0, updated: 1, canceled: 2 },
        }),
      );
      // A reavaliação lê o banco já alinhado.
      expect(
        mockSubscriptionBlockService.syncCompanyCharges.mock
          .invocationCallOrder[0],
      ).toBeLessThan(
        mockPrismaService.subscription.findFirst.mock.invocationCallOrder[0],
      );
    });

    it('Asaas sem resposta: erro claro e nada é reavaliado', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({ name: 'Ana' });
      mockSubscriptionBlockService.syncCompanyCharges.mockRejectedValue(
        new Error('timeout'),
      );

      await expect(
        service.syncCompanyWithAsaas('company-1', 'admin-1'),
      ).rejects.toThrow(BadRequestException);
      expect(mockPrismaService.subscription.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('Verificar pagamento do cliente (check-status)', () => {
    const activeSubscription = {
      id: 'sub-1',
      companyId: 'company-1',
      status: 'ACTIVE',
      asaasSubscriptionId: 'sub_asaas',
      plan: { name: 'Start' },
      payments: [],
    };

    beforeEach(() => {
      mockPrismaService.subscription.findFirst.mockResolvedValue(
        activeSubscription,
      );
    });

    it('alinha as cobranças ao Asaas antes de reavaliar (a contratação paga sai confirmada)', async () => {
      mockSubscriptionBlockService.syncCompanyCharges.mockResolvedValue({
        created: 0,
        updated: 1,
        canceled: 0,
      });
      mockPrismaService.company.findUnique.mockResolvedValue({
        blockLevel: 'NONE',
      });

      const result: any =
        await service.checkAndSyncSubscriptionStatus('company-1');

      expect(
        mockSubscriptionBlockService.syncCompanyCharges,
      ).toHaveBeenCalledWith('company-1');
      expect(
        mockSubscriptionBlockService.syncCompanyCharges.mock
          .invocationCallOrder[0],
      ).toBeLessThan(
        mockPrismaService.subscription.findFirst.mock.invocationCallOrder[0],
      );
      expect(result.status).toBe('already_active');
    });

    it('quem pagou a vencida é desbloqueado na volta da fatura', async () => {
      mockSubscriptionBlockService.syncCompanyCharges.mockResolvedValue({
        created: 0,
        updated: 1,
        canceled: 0,
      });
      mockPrismaService.company.findUnique.mockResolvedValue({
        blockLevel: 'PARTIAL',
      });
      // Depois de alinhada, a vencida já não está em aberto aqui.
      mockSubscriptionBlockService.hasOpenDebt.mockResolvedValueOnce(false);

      const result: any =
        await service.checkAndSyncSubscriptionStatus('company-1');

      expect(mockSubscriptionBlockService.hasOpenDebt).toHaveBeenCalledWith(
        'sub-1',
      );
      expect(mockSubscriptionBlockService.unblockCompany).toHaveBeenCalledWith(
        'company-1',
      );
      expect(result.status).toBe('unblocked');
    });

    it('quem só reemitiu a vencida pela regularização, sem pagar, segue bloqueado', async () => {
      mockSubscriptionBlockService.syncCompanyCharges.mockResolvedValue({
        created: 0,
        updated: 1,
        canceled: 0,
      });
      mockPrismaService.company.findUnique.mockResolvedValue({
        blockLevel: 'PARTIAL',
      });
      // A reemitida está PENDING com vencimento hoje no Asaas, mas segue
      // devendo.
      mockSubscriptionBlockService.hasOpenDebt.mockResolvedValueOnce(true);

      const result: any =
        await service.checkAndSyncSubscriptionStatus('company-1');

      expect(
        mockSubscriptionBlockService.unblockCompany,
      ).not.toHaveBeenCalled();
      expect(result.status).toBe('already_active');
    });

    it('Asaas fora do ar: reavalia com o banco, sem erro', async () => {
      mockSubscriptionBlockService.syncCompanyCharges.mockRejectedValue(
        new Error('timeout'),
      );
      mockPrismaService.company.findUnique.mockResolvedValue({
        blockLevel: 'NONE',
      });

      const result: any =
        await service.checkAndSyncSubscriptionStatus('company-1');

      expect(result.status).toBe('already_active');
    });

    describe('contratação que espera o pagamento (regra de 20/10)', () => {
      const awaitingSubscription = {
        ...activeSubscription,
        status: 'INACTIVE',
        contractedAt: new Date('2026-10-20T12:00:00Z'),
        payments: [{ id: 'renovacao', status: 'PENDING' }],
      };

      it('liberada pelo alinhamento: sai como ativada, não "já estava ativa"', async () => {
        mockSubscriptionBlockService.syncCompanyCharges.mockResolvedValue({
          created: 0,
          updated: 1,
          canceled: 0,
          activated: 1,
        });
        mockPrismaService.company.findUnique.mockResolvedValue({
          blockLevel: 'NONE',
        });

        const result: any =
          await service.checkAndSyncSubscriptionStatus('company-1');

        expect(result.status).toBe('activated');
      });

      it('ainda sem pagamento: segue pendente, sem a regra antiga mexer em cobrança', async () => {
        mockPrismaService.subscription.findFirst.mockResolvedValue(
          awaitingSubscription,
        );
        mockSubscriptionBlockService.syncCompanyCharges.mockResolvedValue({
          created: 0,
          updated: 0,
          canceled: 0,
          activated: 0,
        });
        mockSubscriptionBlockService.activateIfContractPaid.mockResolvedValue(
          'awaiting_payment',
        );

        const result: any =
          await service.checkAndSyncSubscriptionStatus('company-1');

        expect(result.status).toBe('payment_pending');
        expect(
          mockSubscriptionBlockService.activateIfContractPaid,
        ).toHaveBeenCalledWith('sub-1');
        // A regra antiga consultaria o Asaas e marcaria a cobrança local mais
        // recente (aqui, a renovação) como paga.
        expect(mockAsaasGatewayService.getChargesOf).not.toHaveBeenCalled();
        expect(mockPrismaService.subscription.update).not.toHaveBeenCalled();
      });

      it('Asaas fora do ar no alinhamento: a reavaliação libera pelo que o banco já sabe', async () => {
        mockPrismaService.subscription.findFirst.mockResolvedValue(
          awaitingSubscription,
        );
        mockSubscriptionBlockService.syncCompanyCharges.mockRejectedValue(
          new Error('timeout'),
        );
        mockSubscriptionBlockService.activateIfContractPaid.mockResolvedValue(
          'activated',
        );

        const result: any =
          await service.checkAndSyncSubscriptionStatus('company-1');

        expect(result.status).toBe('activated');
        expect(result.subscription.status).toBe('ACTIVE');
      });

      it('retida pelo superadmin, mesmo com outro registro depois: a regra antiga não a reativa', async () => {
        mockPrismaService.subscription.findFirst.mockResolvedValue(
          awaitingSubscription,
        );
        mockSubscriptionBlockService.syncCompanyCharges.mockResolvedValue({
          created: 0,
          updated: 0,
          canceled: 1,
          activated: 0,
        });
        // O último registro é a baixa de uma cobrança, não a desativação.
        mockPrismaService.subscriptionHistory.findFirst.mockResolvedValue({
          action: 'PAYMENT_CANCELED',
          metadata: { reason: 'GATEWAY_REMOVED' },
        });
        mockSubscriptionBlockService.activateIfContractPaid.mockResolvedValue(
          'held',
        );

        const result: any =
          await service.checkAndSyncSubscriptionStatus('company-1');

        expect(result.status).toBe('manually_deactivated');
        expect(mockAsaasGatewayService.getChargesOf).not.toHaveBeenCalled();
        expect(mockPrismaService.subscription.update).not.toHaveBeenCalled();
      });

      it('desativada à mão pelo superadmin: o pagamento não a libera', async () => {
        mockPrismaService.subscription.findFirst.mockResolvedValue(
          awaitingSubscription,
        );
        mockSubscriptionBlockService.syncCompanyCharges.mockResolvedValue({
          created: 0,
          updated: 0,
          canceled: 0,
          activated: 0,
        });
        mockPrismaService.subscriptionHistory.findFirst.mockResolvedValue({
          action: 'STATUS_CHANGE',
          metadata: { newStatus: 'INACTIVE' },
        });

        const result: any =
          await service.checkAndSyncSubscriptionStatus('company-1');

        expect(result.status).toBe('manually_deactivated');
        expect(
          mockSubscriptionBlockService.activateIfContractPaid,
        ).not.toHaveBeenCalled();
      });
    });

    it('sem empresa, não consulta o Asaas', async () => {
      const result: any = await service.checkAndSyncSubscriptionStatus('');

      expect(result).toEqual({
        success: false,
        message: 'ID da empresa não informado',
      });
      expect(
        mockSubscriptionBlockService.syncCompanyCharges,
      ).not.toHaveBeenCalled();
    });
  });
});
