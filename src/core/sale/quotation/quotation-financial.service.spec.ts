import { Test, TestingModule } from '@nestjs/testing';
import { QuotationFinancialService } from './quotation-financial.service';
import { PrismaService } from 'nestjs-prisma';

const mockCompanyId = 'company-uuid-123';

const mockNature = {
  id: 'nature-uuid',
  name: 'Vendas',
};

const mockSubCategory = {
  id: 'subcategory-uuid',
  name: 'Prestação de Serviços',
};

const createMockPrismaService = () => ({
  nature: {
    findFirst: jest.fn(),
  },
  subCategory: {
    findFirst: jest.fn(),
  },
  bankAccount: {
    findFirst: jest.fn(),
  },
  receivable: {
    create: jest.fn(),
  },
  receivableInstallment: {
    create: jest.fn(),
    createMany: jest.fn(),
  },
  payable: {
    create: jest.fn(),
  },
  payableInstallment: {
    create: jest.fn(),
    createMany: jest.fn(),
  },
  sellerProfile: {
    findFirst: jest.fn(),
  },
  paymentMethod: {
    findMany: jest.fn(),
  },
  paymentCondition: {
    findMany: jest.fn(),
  },
  client: {
    findUnique: jest.fn(),
  },
});

describe('QuotationFinancialService', () => {
  let service: QuotationFinancialService;
  let prisma: ReturnType<typeof createMockPrismaService>;

  beforeEach(async () => {
    jest.clearAllMocks();
    prisma = createMockPrismaService();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        QuotationFinancialService,
        {
          provide: PrismaService,
          useValue: prisma,
        },
      ],
    }).compile();

    service = module.get<QuotationFinancialService>(QuotationFinancialService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('findSalesCategories', () => {
    it('should find sales nature and subcategory', async () => {
      prisma.nature.findFirst.mockResolvedValue(mockNature);
      prisma.subCategory.findFirst.mockResolvedValue(mockSubCategory);

      const result = await service.findSalesCategories(
        mockCompanyId,
        prisma as any,
      );

      expect(result).toEqual({
        natureId: mockNature.id,
        subCategoryId: mockSubCategory.id,
      });
    });

    it('should return null subCategoryId if not found', async () => {
      prisma.nature.findFirst.mockResolvedValue(mockNature);
      prisma.subCategory.findFirst.mockResolvedValue(null);

      const result = await service.findSalesCategories(
        mockCompanyId,
        prisma as any,
      );

      expect(result.subCategoryId).toBeNull();
    });
  });

  describe('findCommissionCategories', () => {
    it('should find commission nature and subcategory', async () => {
      prisma.nature.findFirst.mockResolvedValue({
        id: 'operacional-uuid',
        name: 'Operacional',
      });
      prisma.subCategory.findFirst.mockResolvedValue({
        id: 'commission-subcategory-uuid',
        name: 'Comissão de Venda',
      });

      const result = await service.findCommissionCategories(
        mockCompanyId,
        prisma as any,
      );

      expect(result).toBeDefined();
      expect(result.natureId).toBe('operacional-uuid');
    });
  });

  describe('findDeliveryCategories', () => {
    it('should find delivery nature and subcategory', async () => {
      prisma.nature.findFirst.mockResolvedValue({
        id: 'operacional-uuid',
        name: 'Operacional',
      });
      prisma.subCategory.findFirst.mockResolvedValue({
        id: 'delivery-subcategory-uuid',
        name: 'Frete de Venda',
      });

      const result = await service.findDeliveryCategories(
        mockCompanyId,
        prisma as any,
      );

      expect(result).toBeDefined();
      expect(result.natureId).toBe('operacional-uuid');
    });
  });

  describe('getAvailablePaymentMethods', () => {
    it('should return payment methods for company', async () => {
      prisma.paymentMethod.findMany.mockResolvedValue([
        {
          id: '1',
          name: 'PIX',
          maxInstallments: 1,
          paymentCondition: [{ id: 'pc1', name: 'PIX 1x', maxInstallments: 1 }],
        },
      ]);

      const result = await service.getAvailablePaymentMethods(mockCompanyId);

      expect(result).toBeDefined();
      expect(Array.isArray(result)).toBe(true);
    });

    it('should filter by client payment conditions', async () => {
      prisma.paymentMethod.findMany.mockResolvedValue([
        {
          id: '1',
          name: 'PIX',
          maxInstallments: 1,
          paymentCondition: [{ id: 'pc1', name: 'PIX 1x', maxInstallments: 1 }],
        },
      ]);
      prisma.client.findUnique.mockResolvedValue({
        id: 'client-uuid',
        type: 'J',
        status: 'ACTIVE',
        maxValue: null,
        minValue: null,
        paymentConditions: [
          {
            isActive: true,
            paymentCondition: {
              id: 'pc1',
              name: 'PIX 1x',
              paymentMethod: { id: '1', name: 'PIX' },
            },
          },
        ],
      });

      const result = await service.getAvailablePaymentMethods(
        mockCompanyId,
        'client-uuid',
      );

      expect(result).toBeDefined();
      expect(Array.isArray(result)).toBe(true);
    });
  });

  describe('generateReceivableFromQuotation', () => {
    beforeEach(() => {
      prisma.nature.findFirst.mockResolvedValue(mockNature);
      prisma.subCategory.findFirst.mockResolvedValue(mockSubCategory);
      prisma.bankAccount.findFirst.mockResolvedValue({ id: 'bank-account-id' });
      prisma.receivable.create.mockResolvedValue({ id: 'receivable-id' });
      prisma.receivableInstallment.createMany.mockResolvedValue({ count: 1 });
    });

    it('should preserve quotation payment discount when syncing stale installments', async () => {
      const quotation = {
        id: 'quotation-id',
        companyId: mockCompanyId,
        clientId: 'client-id',
        quotationNumber: 28,
        description: null,
        totalValue: 12000,
        series: { code: 'T1' },
        deliveryInfo: { value: 0 },
        quotationPayment: {
          billing: 'ON_ORDER',
          totalValue: 11000,
          finalValue: 11000,
          discountTotal: 1000,
          quotationInstallment: [
            {
              id: 'installment-id',
              value: 12000,
              additionalFee: 0,
              dueDate: new Date('2026-07-03'),
              paymentConditionId: 'payment-condition-id',
            },
          ],
          commission: null,
          downPayment: 0,
          downPaymentDueDate: null,
          downPaymentAdditionalFee: 0,
          description: '',
          downPaymentConditionId: null,
        },
      };

      await service.generateReceivableFromQuotation(
        quotation as any,
        prisma as any,
      );

      expect(prisma.receivable.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          totalAmount: 11000,
          totalValue: 11000,
        }),
      });
      expect(prisma.receivableInstallment.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            amount: 11000,
          }),
        ],
      });
    });

    it('à vista integral: só o título da entrada, sem título principal vazio', async () => {
      // Lista Lite 24/11, item 1: a venda inteira na entrada, sem parcelas
      prisma.receivable.create.mockResolvedValue({ id: 'down-payment-id' });
      const quotation = {
        id: 'quotation-id',
        companyId: mockCompanyId,
        clientId: 'client-id',
        quotationNumber: 40,
        description: null,
        totalValue: 20000,
        series: { code: 'T1' },
        deliveryInfo: { value: 0 },
        quotationPayment: {
          billing: 'ON_ORDER',
          totalValue: 20000,
          finalValue: 20000,
          discountTotal: 0,
          quotationInstallment: [],
          commission: null,
          downPayment: 20000,
          downPaymentDueDate: new Date('2026-11-25T12:00:00.000Z'),
          downPaymentAdditionalFee: 0,
          description: '',
          downPaymentConditionId: 'payment-condition-id',
        },
      };

      const result = await service.generateReceivableFromQuotation(
        quotation as any,
        prisma as any,
      );

      expect(prisma.receivable.create).toHaveBeenCalledTimes(1);
      expect(prisma.receivable.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ financialType: 'DOWN_PAYMENT' }),
      });
      expect(result).toEqual({ id: 'down-payment-id' });
    });

    it('à vista integral: na liberação da pendência não há mais nada a gerar', async () => {
      const quotation = {
        id: 'quotation-id',
        companyId: mockCompanyId,
        quotationPayment: {
          quotationInstallment: [],
          downPayment: 20000,
          downPaymentDueDate: new Date('2026-11-25T12:00:00.000Z'),
          downPaymentAdditionalFee: 0,
          downPaymentConditionId: 'payment-condition-id',
        },
      };

      const result = await service.generateReceivableFromQuotation(
        quotation as any,
        prisma as any,
        { skipDownPayment: true },
      );

      expect(result).toBeNull();
      expect(prisma.receivable.create).not.toHaveBeenCalled();
    });

    describe('o financeiro nasce em centavos inteiros (01/01/2027)', () => {
      const dueDate = (month: number) => new Date(`2027-0${month}-10`);
      // A venda como era gravada: o preço por m², o desconto e a comissão
      // em % deixavam fração de centavo no total e em cada parcela
      const sale = (payment: Record<string, unknown>, totalValue: number) => ({
        id: 'quotation-id',
        companyId: mockCompanyId,
        clientId: 'client-id',
        quotationNumber: 41,
        description: null,
        totalValue,
        series: { code: 'T1' },
        deliveryInfo: { value: 0 },
        quotationPayment: {
          billing: 'ON_ORDER',
          discountTotal: 0,
          commission: null,
          downPayment: 0,
          downPaymentDueDate: null,
          downPaymentAdditionalFee: 0,
          description: '',
          downPaymentConditionId: null,
          ...payment,
        },
      });
      const parts = (values: number[], additionalFee = 0) =>
        values.map((value, index) => ({
          id: `installment-${index + 1}`,
          value,
          additionalFee,
          dueDate: dueDate(index + 1),
          paymentConditionId: 'payment-condition-id',
        }));
      const createdAmounts = () =>
        (
          prisma.receivableInstallment.createMany.mock.calls[0][0].data as {
            amount: number;
          }[]
        ).map((row) => row.amount);

      it('a venda por m² com fração: parcelas inteiras que somam o total da venda', async () => {
        // 3 × R$ 91,354437 = R$ 274,063311
        await service.generateReceivableFromQuotation(
          sale(
            { quotationInstallment: parts([9135.4437, 9135.4437, 9135.4437]) },
            27406.3311,
          ) as any,
          prisma as any,
        );

        expect(createdAmounts()).toEqual([9135, 9135, 9136]);
        expect(prisma.receivable.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            totalAmount: 27406,
            totalValue: 27406,
          }),
        });
      });

      it('o desconto em % com fração: a soma das parcelas é a venda arredondada', async () => {
        // R$ 100,00 com 3,333333% de desconto: R$ 96,666667 em 3 vezes
        await service.generateReceivableFromQuotation(
          sale(
            {
              discountTotal: 333.3333,
              quotationInstallment: parts([3222.2222, 3222.2222, 3222.2223]),
            },
            10000,
          ) as any,
          prisma as any,
        );

        expect(createdAmounts()).toEqual([3222, 3222, 3223]);
        expect(prisma.receivable.create).toHaveBeenCalledWith({
          data: expect.objectContaining({ totalValue: 9667 }),
        });
      });

      it('com entrada: a entrada e as parcelas, juntas, dão o total da venda', async () => {
        await service.generateReceivableFromQuotation(
          sale(
            {
              downPayment: 9135.4437,
              downPaymentDueDate: dueDate(1),
              downPaymentAdditionalFee: 45.6772,
              downPaymentConditionId: 'payment-condition-id',
              quotationInstallment: parts([9135.4437, 9135.4437]),
            },
            27406.3311,
          ) as any,
          prisma as any,
        );

        // A entrada
        expect(prisma.receivableInstallment.create).toHaveBeenCalledWith({
          data: expect.objectContaining({ amount: 9135, additionalFee: 46 }),
        });
        // As parcelas: 274,06 - 91,35 = 182,71
        expect(createdAmounts()).toEqual([9135, 9136]);
      });

      it('o acréscimo de cada parcela também é inteiro', async () => {
        await service.generateReceivableFromQuotation(
          sale(
            { quotationInstallment: parts([5000, 5000], 45.6772) },
            10000,
          ) as any,
          prisma as any,
        );

        const rows = prisma.receivableInstallment.createMany.mock.calls[0][0]
          .data as { amount: number; additionalFee: number }[];
        expect(rows.map((row) => row.additionalFee)).toEqual([46, 46]);
        expect(prisma.receivable.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            totalValue: 10000,
            mainAdditionalFee: 92,
            totalAmount: 10092,
          }),
        });
      });

      it('a venda já em centavos inteiros sai como está', async () => {
        await service.generateReceivableFromQuotation(
          sale(
            { quotationInstallment: parts([3333, 3333, 3334]) },
            10000,
          ) as any,
          prisma as any,
        );

        expect(createdAmounts()).toEqual([3333, 3333, 3334]);
      });
    });
  });

  describe('createCommissionPayable: centavos inteiros (01/01/2027)', () => {
    const commissionSale = (installments: number) => ({
      id: 'quotation-id',
      companyId: mockCompanyId,
      quotationNumber: 42,
      description: null,
      series: { code: 'T1' },
      quotationPayment: {
        description: '',
        quotationInstallment: Array.from(
          { length: installments },
          (_, index) => ({
            id: `installment-${index + 1}`,
            value: 5000,
            additionalFee: 0,
            dueDate: new Date(`2027-0${index + 1}-10`),
            paymentConditionId: 'payment-condition-id',
          }),
        ),
      },
    });
    const commission = (totalCommission: number, transferMethod: string) => ({
      id: 'commission-id',
      type: 'SUB',
      commissionValue: 3.5,
      totalCommission,
      supplierId: 'supplier-id',
      transferMethod,
    });

    beforeEach(() => {
      prisma.nature.findFirst.mockResolvedValue({ id: 'operacional-uuid' });
      prisma.subCategory.findFirst.mockResolvedValue({ id: 'commission-uuid' });
      prisma.bankAccount.findFirst.mockResolvedValue({ id: 'bank-account-id' });
      prisma.payable.create.mockResolvedValue({ id: 'payable-id' });
    });

    it('a comissão em % com fração vira uma conta a pagar inteira', async () => {
      // 3,5% de R$ 84,9555
      await service.createCommissionPayable(
        commissionSale(1) as any,
        commission(297.34425, 'SINGLE') as any,
        prisma as any,
      );

      expect(prisma.payable.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ totalAmount: 297, totalValue: 297 }),
      });
      expect(prisma.payableInstallment.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ amount: 297 }),
      });
    });

    it('paga conforme as parcelas da venda: parcelas inteiras que somam a comissão', async () => {
      // R$ 100,00 de comissão em 3 vezes: antes, 3 × R$ 33,333333
      await service.createCommissionPayable(
        commissionSale(3) as any,
        commission(10000, 'PAYMENT_BASED') as any,
        prisma as any,
      );

      const rows = prisma.payableInstallment.createMany.mock.calls[0][0]
        .data as { amount: number }[];
      expect(rows.map((row) => row.amount)).toEqual([3333, 3333, 3334]);
    });
  });

  describe('shouldCreateCommissionPayable', () => {
    it('should return false if no commission', async () => {
      const result = await service.shouldCreateCommissionPayable(
        null,
        prisma as any,
      );
      expect(result).toBe(false);
    });

    it('should return false if commission is 0', async () => {
      const result = await service.shouldCreateCommissionPayable(
        0 as any,
        prisma as any,
      );
      expect(result).toBe(false);
    });
  });

  describe('shouldCreateDeliveryPayable', () => {
    it('should return false if no delivery info', () => {
      const result = service.shouldCreateDeliveryPayable(null);
      expect(result).toBe(false);
    });

    it('should return false if cost is 0', () => {
      const result = service.shouldCreateDeliveryPayable({
        cost: 0,
        supplierId: 'supplier-uuid',
      } as any);
      expect(result).toBe(false);
    });

    it('should return true if delivery has cost and supplier', () => {
      const result = service.shouldCreateDeliveryPayable({
        cost: 5000,
        supplierId: 'supplier-uuid',
      } as any);
      expect(result).toBe(true);
    });
  });
});
