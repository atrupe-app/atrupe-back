import { Test, TestingModule } from '@nestjs/testing';
import {
  ALREADY_APPROVED_MESSAGE,
  DOWN_PAYMENT_DUE_DATE_REQUIRED,
  INACTIVE_PRODUCT_ITEMS,
  PAYMENT_CONDITION_REQUIRED,
  ApprovedOrder,
  QuotationWorkflowService,
} from './quotation-workflow.service';
import { ProductSaleService } from '../../assembly/product-sale.service';
import { QuotationFinancialService } from './quotation-financial.service';
import { PrismaService } from 'nestjs-prisma';
import { DeliveryScheduleService } from '../delivery-schedule/delivery-schedule.service';
import { PlanControlService } from '../../plan/plan-control.service';
import { CreditCheckService } from './credit-check.service';
import { ProductionProjectService } from '../../production/production-project.service';
import {
  CASH_FRONT_NOT_IN_PLAN,
  CHARGES_AT_SALE,
  NOT_AT_CHECKOUT,
} from '../quick-sale/quick-sale.rules';
import {
  NotFoundException,
  BadRequestException,
  ConflictException,
  Logger,
} from '@nestjs/common';
import { Prisma, QuotationStatus, OrderStatus } from '@prisma/client';

// A reserva do bem único tem os testes dela (rental-item.spec): aqui a
// trava e a conferência não fazem nada
jest.mock('../../rental/rental-item', () => ({
  ...jest.requireActual('../../rental/rental-item'),
  assertRentalFree: jest.fn().mockResolvedValue(undefined),
  lockRentalProducts: jest.fn().mockResolvedValue(undefined),
}));

const mockCompanyId = 'company-uuid-123';
const mockQuotationId = 'quotation-uuid-456';
const mockOrderId = 'order-uuid-789';
const mockUserId = 'user-uuid-101';
const mockUserName = 'Test User';

const mockOrder = {
  id: mockOrderId,
  quotationId: mockQuotationId,
  status: OrderStatus.IN_PRODUCTION,
};

const mockQuotation = {
  id: mockQuotationId,
  companyId: mockCompanyId,
  status: QuotationStatus.OPEN,
  totalValue: 10000,
};

/** O título da venda 785-V1 como a carga do sistema antigo o grava. */
const oldTitle = { id: 'importado-1', reference: 'Venda 785-V1 - FACHADA' };

/** O orçamento como a transação da aprovação o lê, já aprovado. */
const approvedQuotation = (overrides: Record<string, unknown> = {}) => ({
  ...mockQuotation,
  status: QuotationStatus.APPROVED,
  approvedAt: new Date('2026-10-12T12:00:00Z'),
  deliveryInfo: { id: 'delivery-info-id', daysAfterApproval: 7 },
  quotationPayment: { billing: 'ON_ORDER', paymentCondition: null },
  client: { status: 'ACTIVE' },
  series: { productionStatus: 'IN_PRODUCTION' },
  ...overrides,
});

// A consulta dos itens montados sem etapa (MS-12) e a da reserva da locação
// (área 14) respondem vazio; as outras consultas de itens, o que o teste pedir
const itemsOnly =
  (rows: unknown[] | Error) =>
  (args?: { where?: { origin?: string; rentalStart?: unknown } }) =>
    args?.where?.origin === 'COMPOSED' || args?.where?.rentalStart
      ? Promise.resolve([])
      : rows instanceof Error
        ? Promise.reject(rows)
        : Promise.resolve(rows);

/**
 * Os itens com preço base para a conta do limite de desconto (ALT-8): só a
 * consulta dela pede o linesTotal; as outras (o item montado sem etapas, o
 * terceirizado) recebem a lista vazia.
 */
const itemsForDiscountLimit = (
  findMany: jest.Mock,
  items: Record<string, unknown>[],
) =>
  findMany.mockImplementation(async (args) =>
    args?.select?.linesTotal ? items : [],
  );

const createMockPrismaService = () => ({
  // O perfil do vendedor (somente enviar ao caixa, FC-12.1): sem perfil
  employee: { findFirst: jest.fn().mockResolvedValue(null) },
  quotation: {
    findUnique: jest.fn(),
    update: jest.fn(),
    findMany: jest.fn(),
  },
  company: {
    findUnique: jest.fn(),
  },
  order: {
    findUnique: jest.fn(),
    create: jest.fn(),
    count: jest.fn(),
  },
  deliveryInfo: {
    update: jest.fn(),
  },
  deliverySchedule: {
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
    count: jest.fn(),
  },
  receivable: {
    findMany: jest.fn(),
    count: jest.fn(),
  },
  payable: {
    findMany: jest.fn(),
    count: jest.fn(),
  },
  reasons: {
    findFirst: jest.fn(),
  },
  product: {
    findMany: jest.fn(),
  },
  productionStage: {
    createMany: jest.fn(),
    count: jest.fn(),
  },
  productionItemStage: {
    createMany: jest.fn(),
  },
  companySector: {
    findFirst: jest.fn(),
    findMany: jest.fn().mockResolvedValue([]),
  },
  user: {
    findUnique: jest.fn().mockResolvedValue({ name: mockUserName }),
  },
  sellerProfile: {
    findFirst: jest.fn(),
  },
  quotationHistory: {
    create: jest.fn(),
  },
  orderHistory: {
    create: jest.fn(),
  },
  // Os passos de depois da aprovação (Fase 4.3)
  quotationProduct: {
    findMany: jest.fn().mockResolvedValue([]),
    // O custo do item sem composição, gravado na aprovação (01/01/2027)
    update: jest.fn(),
  },
  quotationItemSnapshot: {
    count: jest.fn().mockResolvedValue(0),
    create: jest.fn(),
    // O retrato dos itens montados para as etapas da agenda (ORC-11)
    findMany: jest.fn().mockResolvedValue([]),
  },
  quotationItemLine: {
    findMany: jest.fn().mockResolvedValue([]),
  },
  productionProject: {
    count: jest.fn().mockResolvedValue(0),
  },
  // A venda rápida (Fase 7.3): sem configuração, cobrada na hora
  quickSaleSettings: { findUnique: jest.fn().mockResolvedValue(null) },
  pendingSale: {
    findUnique: jest.fn().mockResolvedValue(null),
    create: jest.fn().mockResolvedValue({ id: 'ps-1' }),
  },
  bankAccount: {
    findFirst: jest.fn().mockResolvedValue(null),
  },
  // Operacional › Terceirizados de O.S., da base (Lista Lite 19/11, 17)
  nature: { findFirst: jest.fn().mockResolvedValue({ id: 'nat-operacional' }) },
  subCategory: {
    findFirst: jest.fn().mockResolvedValue({ id: 'cat-terceirizados' }),
  },
  $transaction: jest.fn(),
});

const mockFinancialService = {
  generateReceivableFromQuotation: jest.fn(),
  generatePayableFromQuotation: jest.fn(),
};

const mockDeliveryScheduleService = {
  create: jest.fn(),
};

const mockPlanControl = {
  getCompanyPlanInfo: jest.fn(),
  hasFeature: jest.fn().mockResolvedValue(true),
};

const mockProductSale = {
  itemComposition: jest.fn(),
};

// O crédito tem teste próprio (credit-check.service.spec.ts)
const mockCredit = { assertApproval: jest.fn().mockResolvedValue(undefined) };
// O projeto de produção (ELITE): fora do ELITE, nada nasce
const mockProduction = {
  ensureFromQuotation: jest.fn().mockResolvedValue(undefined),
  summaryOf: jest.fn().mockResolvedValue(null),
};

import { OrderRedoService } from './order-redo.service';

describe('QuotationWorkflowService', () => {
  let service: QuotationWorkflowService;
  let prisma: ReturnType<typeof createMockPrismaService>;

  beforeEach(async () => {
    jest.clearAllMocks();
    prisma = createMockPrismaService();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        QuotationWorkflowService,
        {
          provide: PrismaService,
          useValue: prisma,
        },
        {
          provide: QuotationFinancialService,
          useValue: mockFinancialService,
        },
        {
          provide: DeliveryScheduleService,
          useValue: mockDeliveryScheduleService,
        },
        {
          provide: PlanControlService,
          useValue: mockPlanControl,
        },
        { provide: ProductSaleService, useValue: mockProductSale },
        { provide: CreditCheckService, useValue: mockCredit },
        { provide: ProductionProjectService, useValue: mockProduction },
        // Refazer a O.S. (GP-51): o passo depois da aprovação
        {
          provide: OrderRedoService,
          useValue: { carryOver: jest.fn().mockResolvedValue(undefined) },
        },
      ],
    }).compile();

    service = module.get<QuotationWorkflowService>(QuotationWorkflowService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // A conta a pagar do produto terceirizado (T-5): custo do fornecedor por
  // unidade bruta × a medida vendida, que já leva a quantidade. O pacote de
  // 26/10 multiplicava de novo pela quantidade do item
  describe('outsourcedCosts', () => {
    const outsourcedItem = (overrides: Record<string, unknown> = {}) => ({
      id: 'qp-1',
      description: 'Fachada em ACM',
      quantity: 10,
      finalValue: 500000,
      product: {
        name: 'Fachada',
        // R$ 200,00/m² = 0,02 centavo por mm²
        outsourcedCost: 0.02,
        suppliers: [{ id: 'sup-1', name: 'Letras & Cia' }],
      },
      items: [{ unitKind: 'AREA', quantity: 10, width: 1000, height: 1000 }],
      ...overrides,
    });

    it('10 peças de 1 m² a R$ 200,00/m² devem R$ 2.000,00 ao fornecedor', async () => {
      prisma.quotationProduct.findMany.mockResolvedValue([outsourcedItem()]);

      await expect(service.outsourcedCosts(mockQuotationId)).resolves.toEqual([
        {
          name: 'Fachada em ACM',
          cost: 200000,
          price: 500000,
          supplierId: 'sup-1',
          supplierName: 'Letras & Cia',
        },
      ]);
    });

    it('produto de várias linhas leva a quantidade do item uma vez', async () => {
      prisma.quotationProduct.findMany.mockResolvedValue([
        outsourcedItem({
          quantity: 2,
          items: [
            { unitKind: 'UNITY', quantity: 1 },
            { unitKind: 'UNITY', quantity: 3 },
          ],
          product: {
            name: 'Kit',
            outsourcedCost: 1000,
            suppliers: [{ id: 'sup-1', name: 'Letras & Cia' }],
          },
        }),
      ]);

      const [entry] = await service.outsourcedCosts(mockQuotationId);
      // (1 + 3) peças por kit × 2 kits × R$ 10,00
      expect(entry.cost).toBe(8000);
    });
    it('o fornecedor escolhido no item vale para a conta a pagar (12/11/2026)', async () => {
      prisma.quotationProduct.findMany.mockResolvedValue([
        outsourcedItem({
          supplier: { id: 'sup-2', name: 'Acrílicos Sul' },
          product: {
            name: 'Fachada',
            outsourcedCost: 0.02,
            suppliers: [
              { id: 'sup-1', name: 'Letras & Cia' },
              { id: 'sup-2', name: 'Acrílicos Sul' },
            ],
          },
        }),
      ]);
      const [entry] = await service.outsourcedCosts(mockQuotationId);
      expect(entry).toMatchObject({
        supplierId: 'sup-2',
        supplierName: 'Acrílicos Sul',
      });
    });

    it('depois da aprovação vale o custo gravado no item, não o do cadastro de hoje', async () => {
      prisma.quotationProduct.findMany.mockResolvedValue([
        outsourcedItem({ ownCost: 150000 }),
      ]);

      const [entry] = await service.outsourcedCosts(mockQuotationId);
      expect(entry.cost).toBe(150000);
    });
  });

  // O custo do item sem composição faz parte do retrato da venda (Maicol,
  // 01/01/2027): o terceirizado e o material de venda direta ficam com o
  // custo do cadastro no momento da aprovação
  describe('freezeOwnCosts', () => {
    it('grava o custo do produto terceirizado e do material de venda direta', async () => {
      prisma.quotationProduct.findMany.mockResolvedValue([
        {
          id: 'qp-terceiro',
          quantity: 1,
          materialId: null,
          product: { isOutsourced: true, outsourcedCost: 5000 },
          material: null,
          materialVariation: null,
          items: [{ unitKind: 'UNITY', quantity: 2 }],
        },
        {
          id: 'qp-material',
          quantity: 3,
          materialId: 'm-1',
          product: null,
          material: { cost: 1000, unit: 'M2' },
          materialVariation: { cost: 1200 },
          items: [],
        },
        // Sem custo no cadastro: nada é gravado
        {
          id: 'qp-sem-custo',
          quantity: 1,
          materialId: 'm-2',
          product: null,
          material: { cost: null, unit: 'UN' },
          materialVariation: null,
          items: [],
        },
      ]);

      await (service as any).freezeOwnCosts(mockQuotationId);

      // Só o que ainda não tem valor e não tem retrato de composição
      expect(prisma.quotationProduct.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            quotationId: mockQuotationId,
            ownCost: null,
            snapshot: { is: null },
          }),
        }),
      );
      expect(prisma.quotationProduct.update.mock.calls).toEqual([
        [{ where: { id: 'qp-terceiro' }, data: { ownCost: 10000 } }],
        [{ where: { id: 'qp-material' }, data: { ownCost: 3600 } }],
      ]);
    });
  });

  describe('approve', () => {
    // Transação de mentira com a semântica do banco: o que o callback grava
    // só vale se ele terminar sem erro
    let committed: string[];
    let pending: string[];
    let claimCount: number;
    let txQuotation: Record<string, unknown>;
    // O que a O.S. recebeu ao nascer
    let orderData: Record<string, unknown> | undefined;
    let logError: jest.SpyInstance;

    const currentQuotation = (overrides: Record<string, unknown> = {}) => ({
      companyId: mockCompanyId,
      // A conta do terceirizado descreve a venda pelo número e pela série
      quotationNumber: 3352,
      series: { code: 'V1' },
      status: QuotationStatus.DONE,
      quickSale: false,
      client: { status: 'ACTIVE' },
      deliveryInfo: { id: 'delivery-info-id' },
      quotationPayment: {
        billing: 'ON_ORDER',
        _count: { quotationInstallment: 1 },
      },
      quotationProduct: [],
      ...overrides,
    });

    beforeEach(() => {
      committed = [];
      claimCount = 1;
      orderData = undefined;
      txQuotation = approvedQuotation();
      logError = jest.spyOn(Logger.prototype, 'error').mockImplementation();

      prisma.quotation.findUnique.mockImplementation(async (args) =>
        args.select
          ? currentQuotation()
          : { ...mockQuotation, quotationProduct: [], deliveryInfo: null },
      );
      mockPlanControl.getCompanyPlanInfo.mockResolvedValue({
        features: { delivery_production_tabs: true },
      });
      mockFinancialService.generateReceivableFromQuotation.mockImplementation(
        async () => pending.push('receivable'),
      );
      mockFinancialService.generatePayableFromQuotation.mockImplementation(
        async () => pending.push('payable'),
      );

      prisma.$transaction.mockImplementation(async (callback) => {
        pending = [];
        const result = await callback({
          quotation: {
            updateMany: jest.fn(async ({ data }) => {
              if (claimCount > 0) pending.push(`quotation:${data.status}`);
              return { count: claimCount };
            }),
            findUniqueOrThrow: jest.fn(async () => txQuotation),
          },
          order: {
            findUnique: jest.fn().mockResolvedValue(null),
            create: jest.fn(async ({ data }) => {
              pending.push('order');
              orderData = data;
              return mockOrder;
            }),
          },
          deliveryInfo: { update: jest.fn() },
          deliverySchedule: {
            findFirst: jest.fn().mockResolvedValue(null),
            create: jest.fn(async ({ data }) => {
              pending.push(`deliverySchedule:${data.status}`);
            }),
          },
          receivable: { findMany: jest.fn().mockResolvedValue([]) },
          payable: { findMany: jest.fn().mockResolvedValue([]) },
          // A fila da frente de caixa (FC-12)
          pendingSale: prisma.pendingSale,
        });
        committed.push(...pending);
        return result;
      });
    });

    afterEach(() => {
      logError.mockRestore();
    });

    // O painel conta as entregues do mês pela data da entrega (02/12/2026)
    it('a O.S. da série de produção concluída nasce entregue, com a data', async () => {
      txQuotation = approvedQuotation({
        series: { productionStatus: 'PRODUCTION_COMPLETED' },
      });

      await service.approve(mockQuotationId, mockUserId);

      expect(orderData).toMatchObject({
        status: 'FINISHED',
        deliveredAt: expect.any(Date),
      });
    });

    it('a O.S. que vai para a produção nasce sem a data da entrega', async () => {
      await service.approve(mockQuotationId, mockUserId);

      expect(orderData).toMatchObject({ status: 'IN_PRODUCTION' });
      expect(orderData).not.toHaveProperty('deliveredAt');
    });

    it('a O.S. guarda o percentual de comissão do vendedor no dia da aprovação (31/12/2026)', async () => {
      const original = txQuotation;
      // Sem o vendedor carregado fica vazio, e o relatório usa o do perfil
      txQuotation = { ...original, seller: undefined };
      await service.approve(mockQuotationId, mockUserId);
      expect(orderData.sellerCommissionPercent).toBeNull();

      txQuotation = {
        ...original,
        seller: { sellerProfile: { commission: 5 } },
      };
      await service.approve(mockQuotationId, mockUserId);
      expect(orderData.sellerCommissionPercent).toBe(5);

      // O vendedor sem perfil de comissão: a venda fica com zero para sempre
      txQuotation = { ...original, seller: { sellerProfile: null } };
      await service.approve(mockQuotationId, mockUserId);
      expect(orderData.sellerCommissionPercent).toBe(0);
      txQuotation = original;
    });

    // O cliente bloqueado recusa sempre (pacote de 26/10/2026): em qualquer
    // plano, antes da data de corte do crédito e na venda rápida
    describe('cliente bloqueado', () => {
      const blocked = (overrides: Record<string, unknown> = {}) =>
        currentQuotation({
          client: { status: 'ACTIVE', blockClient: true },
          ...overrides,
        });

      it('recusa aprovar, sem abrir transação', async () => {
        prisma.quotation.findUnique.mockImplementation(async (args) =>
          args.select ? blocked() : mockQuotation,
        );

        await expect(
          service.approve(mockQuotationId, mockUserId),
        ).rejects.toMatchObject({
          response: {
            statusCode: 409,
            code: 'CREDIT_CHECK',
            issues: [{ code: 'CLIENT_BLOCKED' }],
          },
        });
        expect(prisma.$transaction).not.toHaveBeenCalled();
      });

      it('recusa também o "Cobrar" da venda rápida (o crédito não é conferido nela)', async () => {
        prisma.quotation.findUnique.mockImplementation(async (args) =>
          args.select ? blocked({ quickSale: true }) : mockQuotation,
        );
        const charge = jest.fn();

        await expect(
          service.approve(mockQuotationId, mockUserId, undefined, { charge }),
        ).rejects.toThrow('Este cliente está bloqueado no cadastro.');
        expect(charge).not.toHaveBeenCalled();
      });

      it('a importação (creditCheck false) não confere', async () => {
        prisma.quotation.findUnique.mockImplementation(async (args) =>
          args.select
            ? blocked()
            : { ...mockQuotation, quotationProduct: [], deliveryInfo: null },
        );

        await expect(
          service.approve(mockQuotationId, mockUserId, undefined, {
            creditCheck: false,
          }),
        ).resolves.toMatchObject({ id: mockOrderId });
      });
    });

    // O limite de desconto do vendedor só era conferido no /finish: aprovar
    // direto, ou o "Cobrar" da venda rápida, passava (revisão de 23/10/2026)
    describe('limite de desconto do vendedor', () => {
      const withDiscount = (finalValue: number) =>
        currentQuotation({
          totalValue: finalValue,
          seller: { sellerProfile: { maxDiscount: 5 } },
          quotationPayment: {
            billing: 'ON_ORDER',
            finalValue,
            _count: { quotationInstallment: 1 },
          },
          quotationProduct: [
            { id: 'item-1', totalValue: 10000, addition: 0, linesTotal: 0 },
          ],
        });

      it('recusa aprovar com desconto acima do limite, sem abrir transação', async () => {
        prisma.quotation.findUnique.mockImplementation(async (args) =>
          args.select ? withDiscount(9000) : mockQuotation,
        );
        // Preço base 100,00 (o do cadastro) e o item vendido por 90,00
        itemsForDiscountLimit(prisma.quotationProduct.findMany, [
          {
            id: 'item-1',
            origin: 'MATERIAL',
            totalValue: 10000,
            finalValue: 9000,
            addition: 0,
            linesTotal: 0,
          },
        ]);

        await expect(
          service.approve(mockQuotationId, mockUserId),
        ).rejects.toThrow(
          'O desconto aplicado (10.00%) excede o limite máximo permitido para este vendedor (5%).',
        );
        expect(prisma.$transaction).not.toHaveBeenCalled();
      });

      it('baixar o preço do produto abaixo do cadastro conta como desconto (ALT-8)', async () => {
        prisma.quotation.findUnique.mockImplementation(async (args) =>
          args.select ? withDiscount(7000) : mockQuotation,
        );
        // R$ 100,00/m² no cadastro, 1 m²; vendido por R$ 70,00
        itemsForDiscountLimit(prisma.quotationProduct.findMany, [
          {
            id: 'item-1',
            origin: 'PRODUCT',
            quantity: 1,
            totalValue: 7000,
            finalValue: 7000,
            addition: 0,
            linesTotal: 0,
            items: [
              {
                unitKind: 'AREA',
                quantity: 1,
                width: 1000,
                height: 1000,
                productItem: { unitCost: 0.01 },
              },
            ],
          },
        ]);

        await expect(
          service.approve(mockQuotationId, mockUserId),
        ).rejects.toThrow(
          'O desconto aplicado (30.00%) excede o limite máximo permitido para este vendedor (5%).',
        );
      });

      it('item sem preço base fica fora: o terceirizado avulso não trava', async () => {
        prisma.quotation.findUnique.mockImplementation(async (args) =>
          args.select
            ? withDiscount(0)
            : { ...mockQuotation, quotationProduct: [], deliveryInfo: null },
        );
        itemsForDiscountLimit(prisma.quotationProduct.findMany, [
          {
            id: 'item-1',
            origin: 'OUTSOURCED',
            quantity: 1,
            totalValue: 0,
            finalValue: 29000,
            addition: 0,
            linesTotal: 29000,
            items: [],
          },
        ]);

        await expect(
          service.approve(mockQuotationId, mockUserId),
        ).resolves.toMatchObject({ id: mockOrderId });
      });

      it('aprova com desconto dentro do limite', async () => {
        prisma.quotation.findUnique.mockImplementation(async (args) =>
          args.select
            ? withDiscount(9500)
            : { ...mockQuotation, quotationProduct: [], deliveryInfo: null },
        );

        await expect(
          service.approve(mockQuotationId, mockUserId),
        ).resolves.toMatchObject({ id: mockOrderId });
      });

      it('a importação (creditCheck false) não confere o limite', async () => {
        prisma.quotation.findUnique.mockImplementation(async (args) =>
          args.select
            ? withDiscount(9000)
            : { ...mockQuotation, quotationProduct: [], deliveryInfo: null },
        );

        await expect(
          service.approve(mockQuotationId, mockUserId, undefined, {
            creditCheck: false,
          }),
        ).resolves.toMatchObject({ id: mockOrderId });
      });
    });

    it('aprova numa transação só: status, O.S., agenda e financeiro', async () => {
      const result = await service.approve(mockQuotationId, mockUserId);

      expect((result as ApprovedOrder).id).toBe(mockOrderId);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(committed).toEqual([
        'quotation:APPROVED',
        'order',
        'deliverySchedule:IN_PRODUCTION',
        'receivable',
        'payable',
      ]);
      expect(prisma.quotationHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          quotationId: mockQuotationId,
          action: 'APPROVED',
          createdBy: mockUserId,
        }),
      });
      expect(prisma.orderHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          orderId: mockOrderId,
          action: 'CREATED',
          createdBy: mockUserId,
        }),
      });
    });

    it('o projeto de produção nasce depois do retrato e volta na resposta (ELITE)', async () => {
      const calls: string[] = [];
      prisma.quotationProduct.findMany.mockImplementation(async () => {
        calls.push('snapshots');
        return [];
      });
      mockProduction.ensureFromQuotation.mockImplementationOnce(async () => {
        calls.push('productionProject');
      });
      mockProduction.summaryOf.mockResolvedValueOnce({
        id: 'pj-1',
        tasks: 3,
        status: 'STANDBY',
      });

      const result = await service.approve(mockQuotationId, mockUserId);

      expect(mockProduction.ensureFromQuotation).toHaveBeenCalledWith(
        mockQuotationId,
      );
      expect(calls.indexOf('productionProject')).toBeGreaterThan(
        calls.indexOf('snapshots'),
      );
      expect((result as ApprovedOrder).productionProject).toEqual({
        id: 'pj-1',
        tasks: 3,
        status: 'STANDBY',
      });
    });

    it('falha ao criar o projeto não desfaz a venda aprovada', async () => {
      mockProduction.ensureFromQuotation.mockRejectedValueOnce(
        new Error('Nenhum gerenciador de produção ativo'),
      );

      const result = await service.approve(mockQuotationId, mockUserId);

      expect((result as ApprovedOrder).id).toBe(mockOrderId);
      expect((result as ApprovedOrder).productionProject).toBeNull();
    });

    it('falha no financeiro desfaz a aprovação inteira: nada fica APPROVED', async () => {
      mockFinancialService.generateReceivableFromQuotation.mockRejectedValue(
        new BadRequestException('Não há parcelas para gerar contas a receber.'),
      );

      await expect(
        service.approve(mockQuotationId, mockUserId),
      ).rejects.toThrow('Não há parcelas para gerar contas a receber.');
      expect(committed).toEqual([]);
      expect(prisma.quotation.update).not.toHaveBeenCalled();
      expect(prisma.productionStage.createMany).not.toHaveBeenCalled();
      expect(prisma.quotationHistory.create).not.toHaveBeenCalled();
    });

    it('orçamento já aprovado: 409, sem abrir transação', async () => {
      prisma.quotation.findUnique.mockResolvedValue(
        currentQuotation({ status: QuotationStatus.APPROVED }),
      );

      await expect(
        service.approve(mockQuotationId, mockUserId),
      ).rejects.toThrow(new ConflictException(ALREADY_APPROVED_MESSAGE));
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('dois cliques: a segunda aprovação encontra o orçamento aprovado (409)', async () => {
      claimCount = 0;

      await expect(
        service.approve(mockQuotationId, mockUserId),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(committed).toEqual([]);
    });

    it('sem informações de entrega: 400 antes de gravar', async () => {
      prisma.quotation.findUnique.mockResolvedValue(
        currentQuotation({ deliveryInfo: null }),
      );

      await expect(
        service.approve(mockQuotationId, mockUserId),
      ).rejects.toThrow(
        new BadRequestException('Informações de entrega ausentes na venda.'),
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('cliente com cadastro não regular e usuário sem permissão: 400 antes de gravar', async () => {
      prisma.quotation.findUnique.mockResolvedValue(
        currentQuotation({ client: { status: 'PROSPECT' } }),
      );
      prisma.user.findUnique.mockResolvedValue({ employee: [] });
      prisma.sellerProfile.findFirst.mockResolvedValue({
        canApprovePreRegistration: false,
      });

      await expect(
        service.approve(mockQuotationId, mockUserId),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('série que cobra na venda: o pré-cadastro também pede a permissão, salvo o cliente de balcão', async () => {
      const atCheckout = (clientId: string) =>
        currentQuotation({
          client: { id: clientId, status: 'PROSPECT' },
          quotationPayment: {
            billing: 'ON_SALE',
            _count: { quotationInstallment: 0 },
          },
        });
      prisma.user.findUnique.mockResolvedValue({ employee: [] });
      prisma.sellerProfile.findFirst.mockResolvedValue({
        canApprovePreRegistration: false,
      });
      prisma.quickSaleSettings.findUnique.mockResolvedValue({
        clientId: 'consumidor',
      });
      const charge = jest.fn();

      // O cliente da negociação, só com o nome: o "Cobrar" recusa (4.2.2)
      prisma.quotation.findUnique.mockImplementation(async (args) =>
        args.select
          ? atCheckout('cliente-real')
          : { ...mockQuotation, quotationProduct: [], deliveryInfo: null },
      );
      await expect(
        service.approve(mockQuotationId, mockUserId, undefined, { charge }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(charge).not.toHaveBeenCalled();

      // O consumidor de balcão da venda rápida segue (FC-4)
      prisma.quotation.findUnique.mockImplementation(async (args) =>
        args.select
          ? atCheckout('consumidor')
          : { ...mockQuotation, quotationProduct: [], deliveryInfo: null },
      );
      await service.approve(mockQuotationId, mockUserId, undefined, { charge });
      expect(charge).toHaveBeenCalled();
      prisma.quickSaleSettings.findUnique.mockResolvedValue(null);
    });

    it('sem a chave das abas de produção, a agenda nasce na entrega', async () => {
      mockPlanControl.getCompanyPlanInfo.mockResolvedValue({ features: {} });

      await service.approve(mockQuotationId, mockUserId);

      expect(committed).toContain('deliverySchedule:DELIVERING');
    });

    it('empresa sem assinatura: a agenda nasce em produção, como antes', async () => {
      mockPlanControl.getCompanyPlanInfo.mockResolvedValue(null);

      await service.approve(mockQuotationId, mockUserId);

      expect(committed).toContain('deliverySchedule:IN_PRODUCTION');
    });

    it('financeiro na aprovação só com a cobrança no pedido', async () => {
      txQuotation = approvedQuotation({
        quotationPayment: { billing: 'ON_DELIVERY', paymentCondition: null },
      });

      await service.approve(mockQuotationId, mockUserId);

      expect(committed).toEqual([
        'quotation:APPROVED',
        'order',
        'deliverySchedule:IN_PRODUCTION',
      ]);
    });

    it('falha nas etapas de produção não desfaz a venda aprovada', async () => {
      prisma.quotation.findUnique.mockImplementation(async (args) =>
        args.select
          ? currentQuotation()
          : {
              ...mockQuotation,
              quotationProduct: [{ productId: 'product-1' }],
              deliveryInfo: {
                deliveryType: 'INSTALLATION',
                deliverySchedule: { id: 'schedule-1' },
              },
            },
      );
      prisma.productionStage.count.mockResolvedValue(0);
      prisma.product.findMany.mockRejectedValue(new Error('banco fora'));

      const result = await service.approve(mockQuotationId, mockUserId);

      expect((result as ApprovedOrder).id).toBe(mockOrderId);
      expect(committed).toContain('quotation:APPROVED');
      expect(logError).toHaveBeenCalled();
    });

    it('should throw NotFoundException if quotation not found', async () => {
      prisma.quotation.findUnique.mockResolvedValue(null);

      await expect(service.approve('invalid-id', mockUserId)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('sem condição de pagamento: 400 antes de gravar; a série da frente de caixa passa', async () => {
      // A venda rápida com série "Faturar no pedido" é um orçamento comum:
      // precisa da condição (VR-5, revista em 26/10/2026)
      prisma.quotation.findUnique.mockImplementation(async (args) =>
        args.select
          ? currentQuotation({
              quickSale: true,
              quotationPayment: {
                billing: 'ON_ORDER',
                _count: { quotationInstallment: 0 },
              },
            })
          : { ...mockQuotation, quotationProduct: [], deliveryInfo: null },
      );
      await expect(
        service.approve(mockQuotationId, mockUserId),
      ).rejects.toThrow(new BadRequestException(PAYMENT_CONDITION_REQUIRED));
      expect(prisma.$transaction).not.toHaveBeenCalled();

      // Orçamento comum com série "Faturar na frente de caixa": aprova sem
      // condição, entra na fila como QUOTATION e não gera o título (FC-1,
      // FC-12)
      prisma.quotation.findUnique.mockImplementation(async (args) =>
        args.select
          ? currentQuotation({
              quickSale: false,
              quotationPayment: {
                billing: 'ON_CHECKOUT',
                _count: { quotationInstallment: 0 },
              },
            })
          : { ...mockQuotation, quotationProduct: [], deliveryInfo: null },
      );
      await service.approve(mockQuotationId, mockUserId);
      expect(committed).toContain('quotation:APPROVED');
      expect(prisma.pendingSale.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ kind: 'QUOTATION', path: 'POS' }),
        }),
      );
      expect(
        mockFinancialService.generateReceivableFromQuotation,
      ).not.toHaveBeenCalled();
    });

    // "Receber R$ X à vista" (02/01/2027): a venda inteira na entrada, sem
    // parcelas, é condição de pagamento; desatualizada, não é
    it('paga inteira à vista aprova; com o total alterado depois, não', async () => {
      const upfront = (totalValue: number) =>
        prisma.quotation.findUnique.mockImplementation(async (args) =>
          args.select
            ? currentQuotation({
                totalValue,
                quotationPayment: {
                  billing: 'ON_ORDER',
                  downPayment: 50000,
                  downPaymentDueDate: new Date(),
                  _count: { quotationInstallment: 0 },
                },
              })
            : { ...mockQuotation, quotationProduct: [], deliveryInfo: null },
        );

      upfront(60000);
      await expect(
        service.approve(mockQuotationId, mockUserId),
      ).rejects.toThrow(new BadRequestException(PAYMENT_CONDITION_REQUIRED));

      upfront(50000);
      await service.approve(mockQuotationId, mockUserId);
      expect(committed).toContain('quotation:APPROVED');
    });

    // A entrada com valor e sem vencimento faria o financeiro falhar dentro
    // da transação: a recusa sai antes, com o que corrigir (O.S. 295 da
    // Creativa, 27/10/2026)
    it('entrada sem data de vencimento: 400 antes de gravar', async () => {
      prisma.quotation.findUnique.mockImplementation(async (args) =>
        args.select
          ? currentQuotation({
              quotationPayment: {
                billing: 'ON_ORDER',
                downPayment: 2500,
                downPaymentDueDate: null,
                _count: { quotationInstallment: 1 },
              },
            })
          : { ...mockQuotation, quotationProduct: [], deliveryInfo: null },
      );

      await expect(
        service.approve(mockQuotationId, mockUserId),
      ).rejects.toThrow(
        new BadRequestException(DOWN_PAYMENT_DUE_DATE_REQUIRED),
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('entrada sem vencimento não barra a série que não gera o título', async () => {
      // A cobrança sem nota não tem parcelas, e a série da frente de caixa
      // não gera o título da condição (FC-1)
      for (const billing of ['NO_INVOICE', 'ON_CHECKOUT']) {
        prisma.$transaction.mockClear();
        prisma.quotation.findUnique.mockImplementation(async (args) =>
          args.select
            ? currentQuotation({
                quotationPayment: {
                  billing,
                  downPayment: 2500,
                  downPaymentDueDate: null,
                  _count: { quotationInstallment: 0 },
                },
              })
            : { ...mockQuotation, quotationProduct: [], deliveryInfo: null },
        );

        await service
          .approve(mockQuotationId, mockUserId)
          .catch(() => undefined);

        // Passou das conferências: chegou a abrir a transação da aprovação
        expect(prisma.$transaction).toHaveBeenCalled();
      }
    });

    it('série da frente de caixa sem o PDV no plano: não envia ao caixa', async () => {
      prisma.quotation.findUnique.mockImplementation(async (args) =>
        args.select
          ? currentQuotation({
              quickSale: true,
              quotationPayment: {
                billing: 'ON_CHECKOUT',
                _count: { quotationInstallment: 0 },
              },
            })
          : { ...mockQuotation, quotationProduct: [], deliveryInfo: null },
      );
      mockPlanControl.hasFeature.mockImplementation(
        async (_company: string, feature: string) => feature !== 'pdv_screen',
      );
      await expect(
        service.approve(mockQuotationId, mockUserId),
      ).rejects.toThrow(new BadRequestException(CASH_FRONT_NOT_IN_PLAN));
      expect(prisma.$transaction).not.toHaveBeenCalled();
      mockPlanControl.hasFeature.mockResolvedValue(true);
    });

    // Uma série é um ou outro (VR-10, 14/11/2026)
    it('a série da frente de caixa não é cobrada pelo vendedor', async () => {
      prisma.quotation.findUnique.mockImplementation(async (args) =>
        args.select
          ? currentQuotation({
              quickSale: true,
              quotationPayment: {
                billing: 'ON_CHECKOUT',
                _count: { quotationInstallment: 0 },
              },
            })
          : { ...mockQuotation, quotationProduct: [], deliveryInfo: null },
      );
      const charge = jest.fn();
      await expect(
        service.approve(mockQuotationId, mockUserId, undefined, { charge }),
      ).rejects.toThrow(new BadRequestException(NOT_AT_CHECKOUT));
      expect(charge).not.toHaveBeenCalled();
    });

    it('a série que cobra na venda não envia ao caixa, só o "Cobrar" aprova', async () => {
      prisma.quotation.findUnique.mockImplementation(async (args) =>
        args.select
          ? currentQuotation({
              quickSale: true,
              quotationPayment: {
                billing: 'ON_SALE',
                _count: { quotationInstallment: 0 },
              },
            })
          : { ...mockQuotation, quotationProduct: [], deliveryInfo: null },
      );
      await expect(
        service.approve(mockQuotationId, mockUserId),
      ).rejects.toThrow(new BadRequestException(CHARGES_AT_SALE));
      expect(prisma.$transaction).not.toHaveBeenCalled();

      // Com o charge, aprova sem condição e não entra na fila (o charge
      // cria o registro), também sem a frente de caixa no plano
      mockPlanControl.hasFeature.mockImplementation(
        async (_company: string, feature: string) => feature !== 'pdv_screen',
      );
      const charge = jest.fn();
      await service.approve(mockQuotationId, mockUserId, undefined, { charge });
      expect(charge).toHaveBeenCalled();
      expect(prisma.pendingSale.create).not.toHaveBeenCalled();
      mockPlanControl.hasFeature.mockResolvedValue(true);
    });

    it('produto ou parte inativa: 400 com os itens a trocar (PAD-7)', async () => {
      prisma.quotation.findUnique.mockResolvedValue(
        currentQuotation({
          quotationProduct: [
            {
              id: 'item-1',
              description: 'Banner 440',
              product: { name: 'Banner', isActive: false },
              lines: [],
            },
            {
              id: 'item-2',
              description: 'Fachada',
              product: { name: 'Fachada', isActive: true },
              lines: [{ product: { isActive: false } }],
            },
            {
              id: 'item-3',
              description: 'Cartão',
              product: { name: 'Cartão', isActive: true },
              lines: [{ product: { isActive: true } }],
            },
          ],
        }),
      );

      const error = await service
        .approve(mockQuotationId, mockUserId)
        .catch((reason) => reason);
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.getResponse()).toEqual({
        statusCode: 400,
        message: INACTIVE_PRODUCT_ITEMS,
        items: [
          { itemId: 'item-1', name: 'Banner 440' },
          { itemId: 'item-2', name: 'Fachada' },
        ],
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('depois da aprovação: o retrato que falta e a conta do terceirizado (T-3)', async () => {
      prisma.quotationProduct.findMany.mockImplementation(
        itemsOnly([
          {
            id: 'item-1',
            productId: 'product-1',
            variationId: null,
            quantity: 2,
            composition: { choices: [] },
            items: [{ width: 900, height: 1200 }],
            product: { companyId: mockCompanyId },
            quotation: { companyId: mockCompanyId },
          },
        ]),
      );
      mockProductSale.itemComposition.mockResolvedValue({
        snapshot: { cost: 1500, stages: [] },
      });
      prisma.payable.count.mockResolvedValue(0);
      prisma.quotationItemLine.findMany.mockResolvedValue([
        {
          name: 'Letra caixa',
          cost: 20000,
          supplierId: 'fornecedor-1',
          supplierName: 'Letras & Cia',
          quotationProduct: {
            quotation: {
              companyId: mockCompanyId,
              quotationNumber: 3352,
              series: { code: 'V1' },
            },
          },
        },
      ]);
      const payableCreate = jest.fn().mockResolvedValue({ id: 'payable-1' });
      const installmentCreate = jest.fn();
      const approvalTx = prisma.$transaction.getMockImplementation();
      prisma.$transaction.mockImplementation(async (callback) =>
        committed.includes('quotation:APPROVED')
          ? callback({
              payable: { create: payableCreate },
              payableInstallment: { create: installmentCreate },
            })
          : approvalTx!(callback),
      );

      await service.approve(mockQuotationId, mockUserId);

      expect(mockProductSale.itemComposition).toHaveBeenCalledWith(
        mockCompanyId,
        'product-1',
        null,
        { quantity: 2, width: 900, height: 1200 },
        { choices: [] },
        // Quanto o item vendeu de cada cobrança
        {},
      );
      expect(prisma.quotationItemSnapshot.create).toHaveBeenCalledWith({
        data: {
          quotationProductId: 'item-1',
          data: { cost: 1500, stages: [] },
        },
      });
      expect(payableCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({
          description:
            'Terceirizado da venda 3352-V1: Letra caixa (Letras & Cia)',
          totalAmount: 20000,
          supplierId: 'fornecedor-1',
          quotationId: mockQuotationId,
          financialType: 'OUTSOURCED',
          // Sem elas a conta não era baixada sem editar (Lista Lite 19/11)
          natureId: 'nat-operacional',
          subCategoryId: 'cat-terceirizados',
        }),
      });
      expect(installmentCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({
          payableId: 'payable-1',
          amount: 20000,
          installmentNumber: 1,
        }),
      });
    });

    it('falha no retrato não desfaz a venda e não impede a conta do terceirizado', async () => {
      prisma.quotationProduct.findMany.mockImplementation(
        itemsOnly(new Error('motor fora')),
      );

      const result = await service.approve(mockQuotationId, mockUserId);

      expect((result as ApprovedOrder).id).toBe(mockOrderId);
      expect(committed).toContain('quotation:APPROVED');
      expect(prisma.quotationItemLine.findMany).toHaveBeenCalled();
      expect(logError).toHaveBeenCalledWith(
        expect.stringContaining('snapshots não criado'),
      );
    });

    // Pagamento antecipado (PA, 12/11/2026)
    describe('com pendência de pagamento', () => {
      const paidRows = (statuses: string[]) =>
        statuses.map((status, index) => ({
          id: `inst-${index}`,
          status,
          amount: 300000,
          additionalFee: 0,
          paidAmount: status === 'PAID' ? 300000 : null,
          dueDate: new Date(),
          installmentNumber: 1,
          receivableId: 'rec-hold',
        }));

      beforeEach(() => {
        (prisma as any).receivableInstallment = {
          findMany: jest.fn().mockResolvedValue(paidRows(['PENDING'])),
        };
      });

      it('a entrada exigida: fica pendente, sem O.S., só com o título da entrada', async () => {
        mockCredit.assertApproval.mockResolvedValueOnce({
          reason: 'CREDIT_LIMIT',
          amount: 300000,
          scope: 'DOWN_PAYMENT',
        });
        mockFinancialService.generateReceivableFromQuotation.mockImplementationOnce(
          async () => {
            pending.push('receivable');
            return { id: 'rec-hold' };
          },
        );

        const result = await service.approve(mockQuotationId, mockUserId);

        expect(result).toEqual({
          pendingPayment: true,
          quotationId: mockQuotationId,
          holdReason: 'CREDIT_LIMIT',
          holdAmount: 300000,
          receivableId: 'rec-hold',
        });
        expect(committed).toEqual([
          `quotation:${QuotationStatus.PENDING_PAYMENT}`,
          'receivable',
        ]);
        expect(
          mockFinancialService.generateReceivableFromQuotation,
        ).toHaveBeenCalledWith(txQuotation, expect.anything(), {
          only: 'DOWN_PAYMENT',
          releasesQuotation: true,
        });
        expect(prisma.quotationHistory.create).toHaveBeenCalledWith({
          data: expect.objectContaining({ action: 'PENDING_PAYMENT' }),
        });
      });

      it('o cliente com pagamento antecipado: o título da venda inteira', async () => {
        mockCredit.assertApproval.mockResolvedValueOnce({
          reason: 'PREPAYMENT',
          amount: 500000,
          scope: 'ALL',
        });
        mockFinancialService.generateReceivableFromQuotation.mockImplementationOnce(
          async () => ({ id: 'rec-hold' }),
        );
        await service.approve(mockQuotationId, mockUserId);
        expect(
          mockFinancialService.generateReceivableFromQuotation,
        ).toHaveBeenCalledWith(txQuotation, expect.anything(), {
          only: undefined,
          releasesQuotation: true,
        });
      });

      it('a venda já pendente não se aprova de novo', async () => {
        prisma.quotation.findUnique.mockImplementation(async () =>
          currentQuotation({ status: QuotationStatus.PENDING_PAYMENT }),
        );
        await expect(
          service.approve(mockQuotationId, mockUserId),
        ).rejects.toThrow(ConflictException);
      });

      it('a liberação espera o título pago', async () => {
        prisma.quotation.findUnique.mockResolvedValue({
          companyId: mockCompanyId,
          status: QuotationStatus.PENDING_PAYMENT,
          holdAmount: 300000,
        });
        await expect(service.releaseHold(mockQuotationId)).resolves.toEqual({
          released: false,
        });
        expect(prisma.$transaction).not.toHaveBeenCalled();
      });

      it('título pago: a venda é aprovada de fato e vira O.S.', async () => {
        prisma.quotation.findUnique.mockResolvedValue({
          companyId: mockCompanyId,
          status: QuotationStatus.PENDING_PAYMENT,
          holdAmount: 300000,
        });
        (prisma as any).receivableInstallment.findMany.mockResolvedValue(
          paidRows(['PAID']),
        );
        const result = await service.releaseHold(mockQuotationId);
        expect(result).toEqual({ released: true, orderId: mockOrderId });
        expect(committed).toEqual(
          expect.arrayContaining([
            `quotation:${QuotationStatus.APPROVED}`,
            'order',
          ]),
        );
      });

      it('libera quando entra o valor exigido, mesmo com outra parcela em aberto', async () => {
        prisma.quotation.findUnique.mockResolvedValue({
          companyId: mockCompanyId,
          status: QuotationStatus.PENDING_PAYMENT,
          holdAmount: 300000,
        });
        (prisma as any).receivableInstallment.findMany.mockResolvedValue(
          paidRows(['PAID', 'PENDING']),
        );
        const result = await service.releaseHold(mockQuotationId);
        expect(result.released).toBe(true);
      });

      it('liberar sem o pagamento pede o motivo', async () => {
        await expect(
          service.releaseHold(mockQuotationId, {
            userId: mockUserId,
            manualReason: '  ',
          }),
        ).rejects.toThrow(BadRequestException);
      });
    });
  });

  describe('reprocessApproval', () => {
    // Venda aprovada pela metade: O.S. criada, sem agenda, financeiro nem
    // etapas (o estado que a aprovação em duas transações deixava)
    let state: {
      order: number;
      deliverySchedule: number;
      receivables: number;
      payables: number;
      productionStages: number;
    };
    let orderStatus: OrderStatus;
    let logError: jest.SpyInstance;

    beforeEach(() => {
      state = {
        order: 1,
        deliverySchedule: 0,
        receivables: 0,
        payables: 0,
        productionStages: 0,
      };
      orderStatus = OrderStatus.IN_PRODUCTION;
      logError = jest.spyOn(Logger.prototype, 'error').mockImplementation();

      prisma.quotation.findUnique.mockImplementation(async (args) =>
        args.select
          ? {
              companyId: mockCompanyId,
              status: QuotationStatus.APPROVED,
              order: { status: orderStatus },
            }
          : {
              ...mockQuotation,
              quotationProduct: [{ id: 'qp-1', productId: 'product-1' }],
              deliveryInfo: {
                deliveryType: 'PICKUP',
                deliverySchedule: state.deliverySchedule
                  ? { id: 'schedule-1' }
                  : null,
              },
            },
      );
      prisma.order.count.mockImplementation(async () => state.order);
      prisma.deliverySchedule.count.mockImplementation(
        async () => state.deliverySchedule,
      );
      prisma.receivable.count.mockImplementation(async () => state.receivables);
      prisma.payable.count.mockImplementation(async (args) =>
        args?.where?.financialType === 'OUTSOURCED' ? 0 : state.payables,
      );
      prisma.productionStage.count.mockImplementation(
        async () => state.productionStages,
      );
      prisma.productionStage.createMany.mockImplementation(async ({ data }) => {
        state.productionStages += data.length;
      });
      prisma.product.findMany.mockResolvedValue([
        {
          id: 'product-1',
          productionStages: [
            { id: 'sector-1', isActive: true },
            { id: 'sector-2', isActive: false },
          ],
        },
      ]);
      prisma.companySector.findFirst.mockResolvedValue({ id: 'sector-pickup' });
      // Os setores ativos de produção da empresa (§4.16)
      prisma.companySector.findMany.mockResolvedValue([
        { id: 'sector-1' },
        { id: 'sector-2' },
      ]);
      mockPlanControl.getCompanyPlanInfo.mockResolvedValue({
        features: { delivery_production_tabs: true },
      });
      mockFinancialService.generateReceivableFromQuotation.mockImplementation(
        async () => state.receivables++,
      );
      mockFinancialService.generatePayableFromQuotation.mockImplementation(
        async () => state.payables++,
      );

      prisma.$transaction.mockImplementation(async (callback) =>
        callback({
          quotation: {
            findUniqueOrThrow: jest.fn().mockResolvedValue(approvedQuotation()),
          },
          order: {
            findUnique: jest.fn(async () => (state.order ? mockOrder : null)),
            create: jest.fn(async () => {
              state.order++;
              return mockOrder;
            }),
          },
          deliveryInfo: { update: jest.fn() },
          deliverySchedule: {
            findFirst: jest.fn(async () =>
              state.deliverySchedule ? { id: 'schedule-1' } : null,
            ),
            create: jest.fn(async () => {
              state.deliverySchedule++;
            }),
          },
          receivable: {
            findMany: jest.fn(async () =>
              state.receivables ? [{ id: 'receivable-1' }] : [],
            ),
          },
          payable: {
            findMany: jest.fn(async () =>
              state.payables ? [{ id: 'payable-1' }] : [],
            ),
          },
        }),
      );
    });

    afterEach(() => {
      logError.mockRestore();
    });

    it('completa o que falta sem mudar o status, e rodar de novo não duplica nada', async () => {
      const first = await service.reprocessApproval(
        mockQuotationId,
        mockUserId,
      );

      expect(first).toEqual({
        orderId: mockOrderId,
        created: [
          'deliverySchedule',
          'receivables',
          'payables',
          'productionStages',
        ],
        failed: [],
      });
      expect(prisma.productionStage.createMany).toHaveBeenCalledWith({
        data: [
          {
            stageId: 'sector-1',
            order: 1,
            prevStatus: null,
            scheduleId: 'schedule-1',
          },
          {
            stageId: 'sector-pickup',
            order: 2,
            prevStatus: null,
            scheduleId: 'schedule-1',
          },
        ],
      });
      // As etapas do item (§4.7): os setores ativos do fluxo do produto, sem
      // a entrega, que é só do pedido
      expect(prisma.productionItemStage.createMany).toHaveBeenCalledWith({
        data: [
          {
            scheduleId: 'schedule-1',
            quotationProductId: 'qp-1',
            stageId: 'sector-1',
            order: 1,
            // Sem etapa de cobrança com setor, o ícone é livre (§4.16)
            fixed: false,
          },
        ],
      });
      // O orçamento só é tocado para limpar a pendência (29/12/2026): status
      // e data de aprovação continuam como estavam
      expect(prisma.quotation.update).toHaveBeenCalledTimes(1);
      expect(prisma.quotation.update).toHaveBeenCalledWith({
        where: { id: mockQuotationId },
        data: { approvalPending: Prisma.DbNull },
      });
      expect(prisma.quotationHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: 'APPROVAL_REPROCESSED',
          createdBy: mockUserId,
        }),
      });

      const second = await service.reprocessApproval(
        mockQuotationId,
        mockUserId,
      );

      expect(second).toEqual({ orderId: mockOrderId, created: [], failed: [] });
      expect(state).toEqual({
        order: 1,
        deliverySchedule: 1,
        receivables: 1,
        payables: 1,
        productionStages: 2,
      });
      expect(prisma.productionStage.createMany).toHaveBeenCalledTimes(1);
      expect(prisma.quotationHistory.create).toHaveBeenCalledTimes(1);
    });

    it('o acabamento acrescentado ao item leva o setor dele para o fluxo', async () => {
      // O acabamento do LITE é um produto dentro do item (Maicol,
      // 15/12/2026): o setor dele entra depois do fluxo, como ícone fixo
      prisma.quotation.findUnique.mockImplementation(async (args) =>
        args.select
          ? {
              companyId: mockCompanyId,
              status: QuotationStatus.APPROVED,
              order: { status: orderStatus },
            }
          : {
              ...mockQuotation,
              quotationProduct: [
                {
                  id: 'qp-1',
                  productId: 'product-1',
                  lines: [
                    { product: { sectorId: 'sector-2' }, process: null },
                    // Setor que não é de produção: fica fora
                    { product: { sectorId: 'sector-x' }, process: null },
                    // Terceirizado avulso: sem setor
                    { product: null, process: null },
                  ],
                },
              ],
              deliveryInfo: {
                deliveryType: 'PICKUP',
                deliverySchedule: state.deliverySchedule
                  ? { id: 'schedule-1' }
                  : null,
              },
            },
      );

      await service.reprocessApproval(mockQuotationId, mockUserId);

      expect(prisma.productionStage.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ stageId: 'sector-1', order: 1 }),
          expect.objectContaining({ stageId: 'sector-2', order: 2 }),
          expect.objectContaining({ stageId: 'sector-pickup', order: 3 }),
        ],
      });
      expect(prisma.productionItemStage.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            quotationProductId: 'qp-1',
            stageId: 'sector-1',
            order: 1,
            fixed: false,
          }),
          expect.objectContaining({
            quotationProductId: 'qp-1',
            stageId: 'sector-2',
            order: 2,
            fixed: true,
          }),
        ],
      });
    });

    it('venda que não está aprovada: 409', async () => {
      prisma.quotation.findUnique.mockResolvedValue({
        companyId: mockCompanyId,
        status: QuotationStatus.DONE,
        order: null,
      });

      await expect(
        service.reprocessApproval(mockQuotationId, mockUserId),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('O.S. cancelada: 409, sem recriar agenda nem financeiro', async () => {
      orderStatus = OrderStatus.CANCELED;

      await expect(
        service.reprocessApproval(mockQuotationId, mockUserId),
      ).rejects.toThrow('A ordem de serviço desta venda foi cancelada.');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    // Em 23/12/2026 o reprocesso criou de novo a cobrança de duas vendas
    // importadas que já estavam pagas
    describe('O.S. que veio do sistema antigo', () => {
      let schedule: jest.Mock;
      let deliveryInfo: jest.Mock;

      // A venda como a carga a deixa: o orçamento sempre com a marca de
      // importado, e a O.S. só quando já veio aprovada
      const comesWith = (
        order: { isImported: boolean },
        titles: (typeof oldTitle)[],
      ) => {
        const original = prisma.quotation.findUnique.getMockImplementation()!;
        prisma.quotation.findUnique.mockImplementation(async (args) => ({
          ...(await original(args)),
          isImported: true,
          quotationNumber: 785,
          series: { code: 'V1' },
          order: { status: orderStatus, ...order },
        }));
        prisma.receivable.findMany.mockResolvedValue(titles);

        const run = prisma.$transaction.getMockImplementation()!;
        prisma.$transaction.mockImplementation((callback) =>
          run((tx) => {
            tx.order.findUnique.mockResolvedValue({ ...mockOrder, ...order });
            tx.quotation.findUniqueOrThrow.mockResolvedValue(
              approvedQuotation({
                deliveryInfo: {
                  id: 'delivery-info-id',
                  // Meia-noite UTC, como nas cargas mais antigas
                  estimatedDate: new Date('2026-12-28T00:00:00Z'),
                  daysAfterApproval: null,
                },
              }),
            );
            schedule = tx.deliverySchedule.create;
            deliveryInfo = tx.deliveryInfo.update;
            return callback(tx);
          }),
        );
      };

      it('já cobrada lá: completa a agenda e as etapas, sem cobrar de novo', async () => {
        comesWith({ isImported: true }, [oldTitle]);
        prisma.quotationItemLine.findMany.mockResolvedValue([
          { name: 'Letra caixa', cost: 20000, price: 30000 },
        ]);

        const result = await service.reprocessApproval(
          mockQuotationId,
          mockUserId,
        );

        expect(result).toEqual({
          orderId: mockOrderId,
          created: ['deliverySchedule', 'productionStages'],
          failed: [],
        });
        expect(state).toMatchObject({ receivables: 0, payables: 0 });
        // Nem a conta do terceirizado, que nasce fora da transação
        expect(prisma.nature.findFirst).not.toHaveBeenCalled();
      });

      it('sem cobrança lá: o reprocesso cria a que falta', async () => {
        comesWith({ isImported: true }, []);

        const result = await service.reprocessApproval(
          mockQuotationId,
          mockUserId,
        );

        expect(result.created).toEqual(
          expect.arrayContaining(['receivables', 'payables']),
        );
      });

      it('orçamento importado e aprovado aqui: a cobrança é nossa', async () => {
        comesWith({ isImported: false }, [oldTitle]);

        const result = await service.reprocessApproval(
          mockQuotationId,
          mockUserId,
        );

        expect(result.created).toEqual(
          expect.arrayContaining(['receivables', 'payables']),
        );
      });

      it.each([
        [
          'a que veio aprovada mantém o prazo combinado lá',
          true,
          '2026-12-28T12:00:00Z',
        ],
        ['a aprovada aqui conta da aprovação', false, '2026-10-12T12:00:00Z'],
      ])('a agenda: %s', async (_, isImported, date) => {
        comesWith({ isImported }, [oldTitle]);

        await service.reprocessApproval(mockQuotationId, mockUserId);

        expect(schedule).toHaveBeenCalledWith({
          data: expect.objectContaining({ scheduledDate: new Date(date) }),
        });
        expect(deliveryInfo).toHaveBeenCalledWith({
          where: { id: 'delivery-info-id' },
          data: { estimatedDate: new Date(date) },
        });
      });
    });

    it('etapa que falha de novo volta em failed, com o resto completado', async () => {
      prisma.product.findMany.mockRejectedValue(new Error('banco fora'));

      const result = await service.reprocessApproval(
        mockQuotationId,
        mockUserId,
      );

      expect(result.created).toEqual([
        'deliverySchedule',
        'receivables',
        'payables',
      ]);
      expect(result.failed).toEqual([
        { step: 'productionStages', message: 'banco fora' },
      ]);
      // Sem falha silenciosa (29/12/2026): o que faltou fica no orçamento
      expect(prisma.quotation.update).toHaveBeenCalledWith({
        where: { id: mockQuotationId },
        data: {
          approvalPending: {
            at: expect.any(String),
            failed: [{ step: 'productionStages', message: 'banco fora' }],
          },
        },
      });
    });
  });

  describe('aprovação pela metade completa sozinha (29/12/2026)', () => {
    let after: jest.SpyInstance;

    beforeEach(() => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation();
      jest.spyOn(Logger.prototype, 'log').mockImplementation();
      after = jest.spyOn(service as any, 'afterApproval');
    });

    it('tenta de novo as vendas com pendência e limpa a que completou', async () => {
      prisma.quotation.findMany.mockResolvedValue([
        { id: 'q-1' },
        { id: 'q-2' },
      ]);
      after
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ step: 'productionProject', message: 'x' }]);

      const result = await service.retryPendingApprovals(
        new Date('2026-12-30T12:00:00Z'),
      );

      expect(result).toEqual({ tried: 2, completed: 1 });
      const where = prisma.quotation.findMany.mock.calls[0][0].where;
      expect(where.status).toBe(QuotationStatus.APPROVED);
      expect(where.order.is.createdAt.gte).toEqual(
        new Date('2026-12-23T12:00:00Z'),
      );
      expect(where.order.is.status).toEqual({ not: OrderStatus.CANCELED });
      expect(prisma.quotation.update).toHaveBeenNthCalledWith(1, {
        where: { id: 'q-1' },
        data: { approvalPending: Prisma.DbNull },
      });
      expect(prisma.quotation.update).toHaveBeenNthCalledWith(2, {
        where: { id: 'q-2' },
        data: {
          approvalPending: {
            at: expect.any(String),
            failed: [{ step: 'productionProject', message: 'x' }],
          },
        },
      });
    });

    it('sem pendência, não roda nada; a leitura que falha não derruba a tarefa', async () => {
      prisma.quotation.findMany.mockResolvedValueOnce([]);
      expect(await service.retryPendingApprovals()).toEqual({
        tried: 0,
        completed: 0,
      });
      prisma.quotation.findMany.mockRejectedValueOnce(new Error('banco fora'));
      expect(await service.retryPendingApprovals()).toEqual({
        tried: 0,
        completed: 0,
      });
      expect(after).not.toHaveBeenCalled();
    });

    it('na aprovação, o passo que falha é tentado mais uma vez antes de virar pendência', async () => {
      after
        .mockResolvedValueOnce([{ step: 'productionStages', message: 'x' }])
        .mockResolvedValueOnce([]);

      const failed = await (service as any).afterApprovalTracked('q-1');

      expect(after).toHaveBeenCalledTimes(2);
      expect(failed).toEqual([]);
      expect(prisma.quotation.update).toHaveBeenCalledWith({
        where: { id: 'q-1' },
        data: { approvalPending: Prisma.DbNull },
      });
    });
  });

  describe('reject', () => {
    it('motivo de outra empresa: 404 com a mensagem, sem rejeitar', async () => {
      prisma.quotation.findUnique.mockResolvedValue({
        ...mockQuotation,
        status: QuotationStatus.DONE,
      });
      prisma.reasons.findFirst.mockResolvedValue(null);

      await expect(
        service.reject(mockQuotationId, { reasonId: 'reason-b' }, mockUserId),
      ).rejects.toThrow(
        new NotFoundException('Motivo de cancelamento não encontrado.'),
      );
      expect(prisma.reasons.findFirst).toHaveBeenCalledWith({
        where: { id: 'reason-b', companyId: mockCompanyId },
      });
      expect(prisma.quotation.update).not.toHaveBeenCalled();
    });

    it('should reject quotation successfully', async () => {
      prisma.quotation.findUnique.mockResolvedValue({
        ...mockQuotation,
        status: QuotationStatus.DONE,
      });
      prisma.quotation.update.mockResolvedValue({
        ...mockQuotation,
        status: QuotationStatus.REJECTED,
      });

      const result = await service.reject(mockQuotationId, {}, mockUserId);

      expect(result.status).toBe(QuotationStatus.REJECTED);

      // Verify history was created
      expect(prisma.quotationHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          quotationId: mockQuotationId,
          action: 'REJECTED',
          createdBy: mockUserId,
        }),
      });
    });

    it('should throw BadRequestException if quotation is approved', async () => {
      prisma.quotation.findUnique.mockResolvedValue({
        ...mockQuotation,
        status: QuotationStatus.APPROVED,
      });

      await expect(
        service.reject(mockQuotationId, {}, mockUserId),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw NotFoundException if quotation not found', async () => {
      prisma.quotation.findUnique.mockResolvedValue(null);

      await expect(
        service.reject('invalid-id', {}, mockUserId),
      ).rejects.toThrow(NotFoundException);
    });
    // A desistência toma a venda numa transação (12/11/2026)
    const holdTx = (over: { claimed?: number; status?: string } = {}) => {
      const tx = {
        quotation: {
          updateMany: jest.fn().mockResolvedValue({ count: over.claimed ?? 1 }),
        },
        receivableInstallment: {
          findMany: jest.fn().mockResolvedValue([
            {
              status: over.status ?? 'PENDING',
              amount: 300000,
              additionalFee: 0,
              paidAmount: over.status === 'PAID' ? 300000 : null,
              receivableId: 'rec-hold',
            },
          ]),
          updateMany: jest.fn().mockResolvedValue({ count: 1 }),
          count: jest.fn().mockResolvedValue(0),
        },
        receivable: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        receivableHistory: { createMany: jest.fn().mockResolvedValue({}) },
      };
      prisma.$transaction.mockImplementation(async (fn: any) => fn(tx));
      return tx;
    };

    it('venda pendente com algo recebido: recusa e diz para estornar (PA-8)', async () => {
      prisma.quotation.findUnique.mockResolvedValue({
        ...mockQuotation,
        status: QuotationStatus.PENDING_PAYMENT,
      });
      const tx = holdTx({ status: 'PAID' });
      const error = await service
        .reject(mockQuotationId, {}, mockUserId)
        .catch((e) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect(error.message).toContain('estorne o recebimento');
      expect(tx.receivable.updateMany).not.toHaveBeenCalled();
      expect(prisma.quotation.update).not.toHaveBeenCalled();
    });

    it('venda pendente sem nada recebido: cancela o título "⚠️ Pendência"', async () => {
      prisma.quotation.findUnique.mockResolvedValue({
        ...mockQuotation,
        status: QuotationStatus.PENDING_PAYMENT,
      });
      prisma.quotation.update.mockResolvedValue({
        ...mockQuotation,
        status: QuotationStatus.REJECTED,
      });
      const tx = holdTx();

      await service.reject(mockQuotationId, {}, mockUserId);

      expect(tx.quotation.updateMany).toHaveBeenCalledWith({
        where: {
          id: mockQuotationId,
          status: QuotationStatus.PENDING_PAYMENT,
        },
        data: { status: QuotationStatus.OPEN },
      });
      expect(tx.receivable.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['rec-hold'] } },
        data: { status: 'CANCELED', cancelReason: 'Venda pendente rejeitada' },
      });
    });

    it('a liberação ganhou antes: recusa sem cancelar o título', async () => {
      prisma.quotation.findUnique.mockResolvedValue({
        ...mockQuotation,
        status: QuotationStatus.PENDING_PAYMENT,
      });
      const tx = holdTx({ claimed: 0 });
      const error = await service
        .reject(mockQuotationId, {}, mockUserId)
        .catch((e) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect(tx.receivable.updateMany).not.toHaveBeenCalled();
      expect(prisma.quotation.update).not.toHaveBeenCalled();
    });

    it('uma baixa no meio desfaz a desistência', async () => {
      prisma.quotation.findUnique.mockResolvedValue({
        ...mockQuotation,
        status: QuotationStatus.PENDING_PAYMENT,
      });
      const tx = holdTx();
      tx.receivableInstallment.count.mockResolvedValue(1);
      const error = await service
        .reject(mockQuotationId, {}, mockUserId)
        .catch((e) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect(tx.receivable.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('open', () => {
    it('should reopen quotation successfully', async () => {
      prisma.quotation.findUnique.mockResolvedValue({
        ...mockQuotation,
        status: QuotationStatus.REJECTED,
      });
      prisma.quotation.update.mockResolvedValue({
        ...mockQuotation,
        status: QuotationStatus.OPEN,
      });

      const result = await service.open(mockQuotationId, mockUserId);

      expect(result.status).toBe(QuotationStatus.OPEN);

      // Verify history was created
      expect(prisma.quotationHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          quotationId: mockQuotationId,
          action: 'REOPENED',
          createdBy: mockUserId,
        }),
      });
    });

    it('should throw BadRequestException if quotation is approved', async () => {
      prisma.quotation.findUnique.mockResolvedValue({
        ...mockQuotation,
        status: QuotationStatus.APPROVED,
      });

      await expect(service.open(mockQuotationId, mockUserId)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('finish', () => {
    // Concluir grava numa transação (a trava do bem único da locação)
    beforeEach(() => {
      prisma.$transaction.mockImplementation(async (fn) => fn(prisma));
    });

    it('should finish quotation successfully', async () => {
      prisma.quotation.findUnique.mockResolvedValue({
        ...mockQuotation,
        status: QuotationStatus.OPEN,
        seller: {
          sellerProfile: { minValue: 0, maxDiscount: 50 },
        },
        quotationPayment: {
          billing: 'ON_ORDER',
          quotationInstallment: [{}],
          finalValue: 10000,
        },
        quotationProduct: [],
        series: { proposalValidity: 30 },
      });
      prisma.quotation.update.mockResolvedValue({
        ...mockQuotation,
        status: QuotationStatus.DONE,
        finishedAt: new Date(),
      });

      const result = await service.finish(mockQuotationId, mockUserId);

      expect(result.status).toBe(QuotationStatus.DONE);

      // Verify history was created
      expect(prisma.quotationHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          quotationId: mockQuotationId,
          action: 'FINISHED',
          createdBy: mockUserId,
        }),
      });
    });

    // Itens do orçamento #3352-V1, que reproduziu o defeito em produção.
    const itensDeCemPorCento = [
      { totalValue: 29970 },
      { totalValue: 36000 },
      { totalValue: 50403 },
    ];

    // O limite mede sobre o preço base (ALT-8): o material de venda direta
    // tem a base igual ao valor do cadastro, o que fixa a base em 116373
    const comBase = (items: { totalValue: number }[]) =>
      items.map((item, index) => ({
        id: `qp-${index}`,
        origin: 'MATERIAL',
        totalValue: item.totalValue,
        finalValue: item.totalValue,
        addition: 0,
        linesTotal: 0,
      }));

    const mockFinishWithDiscount = (
      maxDiscount: number,
      finalValue: number,
    ) => {
      prisma.quotation.findUnique.mockResolvedValue({
        ...mockQuotation,
        status: QuotationStatus.OPEN,
        seller: { sellerProfile: { minValue: 0, maxDiscount } },
        quotationPayment: {
          billing: 'ON_ORDER',
          quotationInstallment: [{}],
          finalValue,
          // O desconto geral das condições
          discountTotal: 116373 - finalValue,
        },
        quotationProduct: itensDeCemPorCento,
        series: { proposalValidity: 30 },
      });
      itemsForDiscountLimit(
        prisma.quotationProduct.findMany,
        comBase(itensDeCemPorCento),
      );
      prisma.quotation.update.mockResolvedValue({
        ...mockQuotation,
        status: QuotationStatus.DONE,
        finishedAt: new Date(),
      });
    };

    it('aceita desconto de exatamente o limite do vendedor', async () => {
      // 10% de 116373 dá 10.000000000000002 em ponto flutuante: sem o
      // arredondamento, o checkout recusava dizendo "10.00% excede 10%".
      mockFinishWithDiscount(10, 104735.7);

      const result = await service.finish(mockQuotationId, mockUserId);

      expect(result.status).toBe(QuotationStatus.DONE);
    });

    it('continua recusando desconto acima do limite do vendedor', async () => {
      // 116373 -> 103000 é 11,49% de desconto
      mockFinishWithDiscount(10, 103000);

      await expect(service.finish(mockQuotationId, mockUserId)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw BadRequestException if approved', async () => {
      prisma.quotation.findUnique.mockResolvedValue({
        ...mockQuotation,
        status: QuotationStatus.APPROVED,
      });

      await expect(service.finish(mockQuotationId, mockUserId)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('conclui sem condição de pagamento (sem parcelas): só a aprovação exige', async () => {
      prisma.quotation.findUnique.mockResolvedValue({
        ...mockQuotation,
        status: QuotationStatus.OPEN,
        seller: { sellerProfile: { minValue: 0, maxDiscount: 50 } },
        quotationPayment: { billing: 'ON_ORDER', quotationInstallment: [] },
        quotationProduct: [],
        series: { proposalValidity: 30 },
      });
      prisma.quotation.update.mockResolvedValue({
        ...mockQuotation,
        status: QuotationStatus.DONE,
      });

      await expect(
        service.finish(mockQuotationId, mockUserId),
      ).resolves.toMatchObject({ status: QuotationStatus.DONE });
    });

    it('acréscimo e linhas acrescentadas não contam como desconto (ALT-25, ORC-5)', async () => {
      // Base 100,00 com 10,00 de desconto, 30,00 de acréscimo e 50,00 de
      // linhas: o valor final 170,00 tem 10 % de desconto, não menos
      prisma.quotation.findUnique.mockResolvedValue({
        ...mockQuotation,
        totalValue: 17000,
        status: QuotationStatus.OPEN,
        seller: { sellerProfile: { minValue: 0, maxDiscount: 5 } },
        quotationPayment: {
          billing: 'ON_ORDER',
          quotationInstallment: [{}],
          finalValue: 17000,
        },
        quotationProduct: [
          { totalValue: 10000, addition: 3000, linesTotal: 5000 },
        ],
        series: { proposalValidity: 30 },
      });
      // Base 100,00; o item vale 90,00 sem o acréscimo e as linhas
      itemsForDiscountLimit(prisma.quotationProduct.findMany, [
        {
          id: 'qp-1',
          origin: 'MATERIAL',
          totalValue: 10000,
          finalValue: 17000,
          addition: 3000,
          linesTotal: 5000,
        },
      ]);

      await expect(service.finish(mockQuotationId, mockUserId)).rejects.toThrow(
        'O desconto aplicado (10.00%) excede o limite máximo permitido para este vendedor (5%).',
      );
    });
  });

  describe('billQuotation', () => {
    it('recusa faturar para o cliente bloqueado', async () => {
      prisma.quotation.findUnique.mockResolvedValue({
        client: { blockClient: true },
      });

      await expect(service.billQuotation(mockQuotationId)).rejects.toThrow(
        'Este cliente está bloqueado no cadastro.',
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('should skip if financials already exist', async () => {
      prisma.$transaction.mockResolvedValue({
        receivables: [{ id: 'existing-receivable' }],
        payables: [],
      });

      const result = await service.billQuotation(mockQuotationId);

      expect(result).toBeDefined();
    });

    it('já faturada, a venda em "A faturar" vai a Finalizados', async () => {
      // A série "Sem lançamento" faturada antes da entrega: sem título, a
      // agenda volta a "A faturar" ao concluir, e a comissão já foi lançada
      prisma.$transaction.mockResolvedValue({
        receivables: [],
        payables: [{ id: 'comissao-1' }],
      });

      const result = await service.billQuotation(mockQuotationId);

      expect(prisma.deliverySchedule.updateMany).toHaveBeenCalledWith({
        where: { quotationId: mockQuotationId, status: 'FINISHED' },
        data: { status: 'DONE' },
      });
      expect(result.receivable).toBeNull();
    });

    describe('O.S. que veio do sistema antigo (24/12/2026)', () => {
      const bill = async (oldTitles: (typeof oldTitle)[]) => {
        prisma.quotation.findUnique.mockResolvedValue({
          ...mockQuotation,
          status: QuotationStatus.APPROVED,
          approvedAt: new Date(),
          quotationNumber: 785,
          series: { code: 'V1' },
          order: { isImported: true },
          client: { blockClient: false },
          company: {},
          deliveryInfo: {
            deliverySchedule: { id: 'agenda-1', status: 'FINISHED' },
          },
          quotationPayment: { billing: 'ON_ORDER', quotationInstallment: [] },
        });
        // Nenhum título ligado à venda; o de lá vem sem o vínculo
        prisma.receivable.findMany.mockImplementation(async ({ where }) =>
          where.isImported ? oldTitles : [],
        );
        prisma.payable.findMany.mockResolvedValue([]);
        prisma.$transaction.mockImplementation((run) => run(prisma));
        mockFinancialService.generateReceivableFromQuotation.mockResolvedValue({
          id: 'titulo-1',
        });
        mockFinancialService.generatePayableFromQuotation.mockResolvedValue(
          null,
        );
        return service.billQuotation(mockQuotationId);
      };

      it('já cobrada lá: não gera título, e a entregue vai a Finalizados', async () => {
        const result = await bill([oldTitle]);

        expect(result.receivable).toBeNull();
        expect(
          mockFinancialService.generateReceivableFromQuotation,
        ).not.toHaveBeenCalled();
        expect(prisma.deliverySchedule.updateMany).toHaveBeenCalledWith({
          where: { quotationId: mockQuotationId, status: 'FINISHED' },
          data: { status: 'DONE' },
        });
      });

      it('sem cobrança lá: fatura aqui', async () => {
        const result = await bill([]);

        expect(result.receivable).toEqual({ id: 'titulo-1' });
      });
    });

    describe('entrega e faturamento separados (Maicol, 01/12/2026)', () => {
      const tx = {
        deliverySchedule: { update: jest.fn() },
        quotationInstallment: { update: jest.fn() },
        quotationPayment: { update: jest.fn() },
        receivable: { findMany: jest.fn().mockResolvedValue([]) },
      };
      const sale = (scheduleStatus: string, approvedAt: string) => ({
        id: mockQuotationId,
        status: 'APPROVED',
        approvedAt: new Date(approvedAt),
        createdAt: new Date(approvedAt),
        client: { blockClient: false },
        company: {},
        deliveryInfo: {
          deliverySchedule: { id: 'agenda-1', status: scheduleStatus },
        },
        quotationPayment: {
          billing: 'ON_DELIVERY',
          downPaymentDueDate: null,
          quotationInstallment: [
            { id: 'parcela-1', dueDate: new Date('2026-12-01T15:00:00Z') },
          ],
        },
      });

      beforeEach(() => {
        jest.useFakeTimers().setSystemTime(new Date('2026-12-11T15:00:00Z'));
        Object.values(tx).forEach((model) =>
          Object.values(model).forEach((fn) => (fn as jest.Mock).mockClear()),
        );
        // A primeira transação confere se já há financeiro; a segunda fatura
        prisma.$transaction
          .mockResolvedValueOnce({ receivables: [], payables: [] })
          .mockImplementationOnce((run) => run(tx));
        mockFinancialService.generateReceivableFromQuotation.mockResolvedValue({
          id: 'titulo-1',
        });
        mockFinancialService.generatePayableFromQuotation.mockResolvedValue(
          null,
        );
      });
      afterEach(() => jest.useRealTimers());

      it('faturar antes de entregar não tira o serviço da entrega', async () => {
        prisma.quotation.findUnique.mockResolvedValue(
          sale('DELIVERING', '2026-12-11T12:00:00Z'),
        );

        await service.billQuotation(mockQuotationId);

        expect(tx.deliverySchedule.update).not.toHaveBeenCalled();
        expect(
          mockFinancialService.generateReceivableFromQuotation,
        ).toHaveBeenCalled();
      });

      it('faturar o serviço já entregue encerra (vai a Finalizados)', async () => {
        prisma.quotation.findUnique.mockResolvedValue(
          sale('FINISHED', '2026-12-11T12:00:00Z'),
        );

        await service.billQuotation(mockQuotationId);

        expect(tx.deliverySchedule.update).toHaveBeenCalledWith({
          where: { id: 'agenda-1' },
          data: { status: 'DONE' },
        });
      });

      it('os vencimentos andam os dias passados desde a aprovação', async () => {
        // Aprovada em 01/12, faturada em 11/12: dez dias
        prisma.quotation.findUnique.mockResolvedValue(
          sale('FINISHED', '2026-12-01T12:00:00Z'),
        );

        await service.billQuotation(mockQuotationId);

        expect(tx.quotationInstallment.update).toHaveBeenCalledWith({
          where: { id: 'parcela-1' },
          data: { dueDate: new Date('2026-12-11T15:00:00Z') },
        });
        // O título nasce com a data nova
        const billed =
          mockFinancialService.generateReceivableFromQuotation.mock.calls.at(
            -1,
          )[0];
        expect(billed.quotationPayment.quotationInstallment[0].dueDate).toEqual(
          new Date('2026-12-11T15:00:00Z'),
        );
      });

      it('faturada no dia da aprovação, as datas ficam como estão', async () => {
        prisma.quotation.findUnique.mockResolvedValue(
          sale('FINISHED', '2026-12-11T12:00:00Z'),
        );

        await service.billQuotation(mockQuotationId);

        expect(tx.quotationInstallment.update).not.toHaveBeenCalled();
      });
    });
  });
});
