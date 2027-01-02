import { Test, TestingModule } from '@nestjs/testing';
import { PayableService } from './payable.service';
import { PrismaService } from 'nestjs-prisma';
import { FinancialHistoryService } from '../history/history.service';
import { BaseTransactionService } from '../utils/base-transaction.service';
import { CURRENT_INSTALLMENT_SELECT } from '../utils/current-installment';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  INSTALLMENT_NOT_OPEN,
  INSTALLMENT_NOT_PROVISIONED,
} from '../utils/title-status.util';

const mockCompanyId = 'company-uuid-123';
const mockPayableId = 'payable-uuid-456';
const mockInstallmentId = 'installment-uuid-789';
const mockSupplierId = 'supplier-uuid-101';
const mockUserId = 'user-uuid-202';
const mockUserName = 'Test User';
const mockBankAccountId = 'bank-uuid-303';
const mockNatureId = 'nature-uuid-404';
const mockSubCategoryId = 'subcategory-uuid-505';
const mockPaymentConditionId = 'payment-cond-uuid-606';

// Os cadastros citados no corpo são da empresa, salvo quando o teste diz
// o contrário: o count responde quantos ids foram consultados
const allFound = () =>
  jest.fn(async ({ where }: any) => where?.id?.in?.length ?? 0);

const createMockPrismaService = () => ({
  pendingSale: { findFirst: jest.fn().mockResolvedValue(null) },
  payable: {
    create: jest.fn(),
    findUnique: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    count: jest.fn(),
  },
  payableInstallment: {
    create: jest.fn(),
    createMany: jest.fn(),
    findMany: jest.fn(),
    findFirst: jest.fn(),
    findUnique: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
    deleteMany: jest.fn(),
    groupBy: jest.fn(),
    count: jest.fn(),
  },
  payableHistory: {
    create: jest.fn(),
    deleteMany: jest.fn(),
  },
  bankAccount: {
    count: allFound(),
    findFirst: jest.fn(),
  },
  bankAccountCashControl: {
    findFirst: jest.fn(),
  },
  cashRegister: {
    findFirst: jest.fn(),
    update: jest.fn(),
  },
  transaction: {
    create: jest.fn(),
  },
  supplier: {
    count: allFound(),
    findUnique: jest.fn(),
  },
  employee: {
    count: allFound(),
    findUnique: jest.fn(),
  },
  $transaction: jest.fn(),
  client: { count: allFound() },
  nature: { count: allFound() },
  subCategory: { count: allFound() },
  paymentCondition: { count: allFound() },
});

const createMockHistoryService = () => ({
  createPayableHistory: jest.fn().mockResolvedValue(null),
  getPayableHistory: jest.fn(),
  getCreateDescription: jest.fn().mockReturnValue('Título criado'),
  getUpdateTitleDescription: jest.fn().mockReturnValue('Título atualizado'),
  getCancelDescription: jest.fn().mockReturnValue('Título cancelado'),
  getUndoCancelDescription: jest
    .fn()
    .mockReturnValue('Cancelamento desfeito - título reativado'),
  getPayInstallmentDescription: jest.fn().mockReturnValue('Parcela 1 paga'),
  getCompensateDescription: jest.fn().mockReturnValue('Parcela 1 compensada'),
  getUndoPaymentDescription: jest
    .fn()
    .mockReturnValue('Pagamento da parcela 1 desfeito'),
  getUpdateInstallmentsDescription: jest
    .fn()
    .mockReturnValue('Parcelas alteradas'),
});

const createMockBaseService = () => ({
  getActualStatus: jest.fn((inst) => inst.status),
  applyDynamicStatus: jest.fn((inst) => inst),
  cancelRelatedFinancials: jest.fn(),
  reactivateRelatedFinancials: jest.fn(),
  validatePaymentDifference: jest.fn(),
});

describe('PayableService', () => {
  let service: PayableService;
  let prisma: ReturnType<typeof createMockPrismaService>;
  let historyService: ReturnType<typeof createMockHistoryService>;
  let baseService: ReturnType<typeof createMockBaseService>;

  beforeEach(async () => {
    jest.clearAllMocks();
    prisma = createMockPrismaService();
    historyService = createMockHistoryService();
    baseService = createMockBaseService();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PayableService,
        { provide: PrismaService, useValue: prisma },
        { provide: FinancialHistoryService, useValue: historyService },
        { provide: BaseTransactionService, useValue: baseService },
      ],
    }).compile();

    service = module.get<PayableService>(PayableService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // ─── create ───────────────────────────────────────────────────────

  describe('create', () => {
    const createDto = {
      companyId: mockCompanyId,
      supplierId: mockSupplierId,
      description: 'Test Payable',
      referenceDate: '2026-03-01',
      natureId: mockNatureId,
      subCategoryId: mockSubCategoryId,
      bankAccountId: mockBankAccountId,
      installments: [
        {
          amount: 500,
          dueDate: '2026-04-01',
          additionalFee: 0,
          status: 'PENDING',
        },
        {
          amount: 500,
          dueDate: '2026-05-01',
          additionalFee: 0,
          status: 'PENDING',
        },
      ],
    };

    it('recusa supplier de outra empresa, antes de gravar', async () => {
      prisma.supplier.count.mockResolvedValueOnce(0);

      await expect(
        service.create(createDto as any, mockUserId, mockUserName),
      ).rejects.toThrow(new NotFoundException('Fornecedor não encontrado.'));
      expect(prisma.supplier.count).toHaveBeenCalledWith({
        where: { id: { in: [mockSupplierId] }, companyId: mockCompanyId },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('should throw error when no installments provided', async () => {
      const emptyDto = { ...createDto, installments: [] };

      await expect(
        service.create(emptyDto as any, mockUserId, mockUserName),
      ).rejects.toThrow('At least one installment is required.');
    });

    it('should create payable with installments via transaction', async () => {
      const mockCreatedPayable = {
        id: mockPayableId,
        totalAmount: 1000,
      };

      prisma.$transaction.mockImplementation(async (callback) => {
        const tx = {
          payable: {
            create: jest.fn().mockResolvedValue(mockCreatedPayable),
            update: jest
              .fn()
              .mockResolvedValue({ ...mockCreatedPayable, status: 'PENDING' }),
          },
          payableInstallment: {
            createMany: jest.fn().mockResolvedValue({ count: 2 }),
            findMany: jest.fn().mockResolvedValue([
              {
                id: 'inst-1',
                installmentNumber: 1,
                status: 'PENDING',
                bankAccountId: mockBankAccountId,
              },
              {
                id: 'inst-2',
                installmentNumber: 2,
                status: 'PENDING',
                bankAccountId: mockBankAccountId,
              },
            ]),
          },
          payableHistory: { create: jest.fn() },
          bankAccount: { findFirst: jest.fn() },
          cashRegister: { findFirst: jest.fn() },
          transaction: { create: jest.fn() },
          supplier: {
            findUnique: jest.fn().mockResolvedValue({ name: 'Test Supplier' }),
          },
          employee: { findUnique: jest.fn().mockResolvedValue(null) },
        };
        return callback(tx);
      });

      prisma.payableInstallment.findMany.mockResolvedValue([
        { status: 'PENDING' },
        { status: 'PENDING' },
      ]);
      prisma.supplier.findUnique.mockResolvedValue({ name: 'Test Supplier' });

      const result = await service.create(
        createDto as any,
        mockUserId,
        mockUserName,
      );

      expect(result.id).toBe(mockPayableId);
      expect(prisma.$transaction).toHaveBeenCalled();
    });

    it('should create history record when userId provided', async () => {
      const mockCreatedPayable = {
        id: mockPayableId,
        totalAmount: 1000,
      };

      let capturedHistory: any;
      prisma.$transaction.mockImplementation(async (callback) => {
        const tx = {
          payable: {
            create: jest.fn().mockResolvedValue(mockCreatedPayable),
            update: jest
              .fn()
              .mockResolvedValue({ ...mockCreatedPayable, status: 'PENDING' }),
          },
          payableInstallment: {
            createMany: jest.fn().mockResolvedValue({ count: 1 }),
            findMany: jest.fn().mockResolvedValue([
              {
                id: 'inst-1',
                installmentNumber: 1,
                status: 'PENDING',
                bankAccountId: mockBankAccountId,
              },
            ]),
          },
          payableHistory: {
            create: jest.fn().mockImplementation((args) => {
              capturedHistory = args.data;
              return { id: 'history-1' };
            }),
          },
          bankAccount: { findFirst: jest.fn() },
          cashRegister: { findFirst: jest.fn() },
          transaction: { create: jest.fn() },
          supplier: {
            findUnique: jest.fn().mockResolvedValue({ name: 'Test Supplier' }),
          },
          employee: { findUnique: jest.fn().mockResolvedValue(null) },
        };
        return callback(tx);
      });

      prisma.payableInstallment.findMany.mockResolvedValue([
        { status: 'PENDING' },
      ]);
      prisma.supplier.findUnique.mockResolvedValue({ name: 'Test Supplier' });

      await service.create(
        { ...createDto, installments: [createDto.installments[0]] } as any,
        mockUserId,
        mockUserName,
      );

      expect(capturedHistory).toBeDefined();
      expect(capturedHistory).toEqual(
        expect.objectContaining({
          payableId: mockPayableId,
          action: 'CREATE',
          createdBy: mockUserId,
        }),
      );
    });

    it('should sanitize empty supplierId to null', async () => {
      const dtoWithEmptySupplier = {
        ...createDto,
        supplierId: '',
        installments: [createDto.installments[0]],
      };

      let capturedData: any;
      prisma.$transaction.mockImplementation(async (callback) => {
        const tx = {
          payable: {
            create: jest.fn().mockImplementation((args) => {
              capturedData = args.data;
              return { id: mockPayableId, totalAmount: 500 };
            }),
            update: jest
              .fn()
              .mockResolvedValue({ id: mockPayableId, status: 'PENDING' }),
          },
          payableInstallment: {
            createMany: jest.fn().mockResolvedValue({ count: 1 }),
            findMany: jest.fn().mockResolvedValue([
              {
                id: 'inst-1',
                installmentNumber: 1,
                status: 'PENDING',
                bankAccountId: mockBankAccountId,
              },
            ]),
          },
          payableHistory: { create: jest.fn() },
          bankAccount: { findFirst: jest.fn() },
          cashRegister: { findFirst: jest.fn() },
          transaction: { create: jest.fn() },
          supplier: { findUnique: jest.fn().mockResolvedValue(null) },
          employee: { findUnique: jest.fn().mockResolvedValue(null) },
        };
        return callback(tx);
      });

      prisma.payableInstallment.findMany.mockResolvedValue([
        { status: 'PENDING' },
      ]);

      await service.create(
        dtoWithEmptySupplier as any,
        mockUserId,
        mockUserName,
      );

      expect(capturedData.supplierId).toBeNull();
    });
  });

  // ─── findOne ──────────────────────────────────────────────────────

  describe('findOne', () => {
    it('should throw NotFoundException when payable not found', async () => {
      prisma.payable.findUnique.mockResolvedValue(null);

      await expect(service.findOne('invalid-id')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should return payable with dynamic installment statuses', async () => {
      const mockPayable = {
        id: mockPayableId,
        status: 'PENDING',
        installments: [
          {
            id: 'inst-1',
            status: 'PENDING',
            dueDate: new Date('2025-01-01'),
            installmentNumber: 1,
          },
        ],
        supplier: { id: mockSupplierId },
        nature: { id: mockNatureId },
        subCategory: null,
      };
      prisma.payable.findUnique.mockResolvedValue(mockPayable);

      const result = await service.findOne(mockPayableId);

      expect(result.id).toBe(mockPayableId);
      expect(baseService.applyDynamicStatus).toHaveBeenCalled();
    });
  });

  // ─── findAll ───────────────────────────────────────────────────────

  /**
   * A conta vencida cancelada antes de 01/01/2027 ficou com o título
   * cancelado e a parcela em aberto no banco. A lista trata essa parcela
   * como cancelada, como os totais do fluxo (canceled-installment.ts).
   */
  /**
   * A lista montava a parcela da linha sem a forma de pagamento, a conta e o
   * dia do pagamento: a coluna "Forma de pagamento" saía vazia, a baixa abria
   * sem a forma e o Compensar abria sem a conta (achado de 01/01/2027). Agora
   * é a mesma parcela que o Fluxo manda.
   */
  describe('findAll: a parcela da linha', () => {
    it('leva a forma de pagamento, a conta e o dia do pagamento, como no Fluxo', async () => {
      const day = new Date('2099-03-10T03:00:00.000Z');
      const paid = new Date('2099-03-01T15:00:00.000Z');
      const compensated = new Date('2099-03-04T12:00:00.000Z');
      const row = {
        id: 'cheque-1',
        status: 'PAID',
        amount: 40000,
        additionalFee: 0,
        dueDate: day,
        paidDate: compensated,
      };
      prisma.payableInstallment.findMany
        .mockResolvedValueOnce([
          {
            id: 'cheque-1',
            dueDate: day,
            paidDate: compensated,
            provisionDate: paid,
          },
        ])
        .mockResolvedValueOnce([
          {
            ...row,
            payable: {
              id: 'titulo',
              status: 'PAID',
              installments: [
                {
                  ...row,
                  installmentNumber: 1,
                  paidAmount: 40000,
                  provisionDate: paid,
                  paymentCondition: { id: 'pc-cheque', name: 'Cheque' },
                  bankAccount: {
                    id: 'conta-1',
                    name: 'Conta corrente',
                    bank: { id: 'banco-1', name: 'Banco' },
                  },
                },
              ],
            },
          },
        ]);

      const result: any = await service.findAll({
        companyId: mockCompanyId,
        page: '1',
        limit: '10',
      } as any);

      expect(result.data[0].transactions[0].currentInstallment).toEqual({
        id: 'cheque-1',
        installmentNumber: 1,
        status: 'PAID',
        paymentCondition: { id: 'pc-cheque', name: 'Cheque' },
        bankAccount: { id: 'conta-1', name: 'Conta corrente' },
        bank: { id: 'banco-1', name: 'Banco' },
        value: 40000,
        additionalFee: 0,
        dueDate: day,
        paidValue: 40000,
        // O dia do pagamento e o dia em que compensou na conta
        paymentDate: paid,
        compensateDate: compensated,
        current: true,
      });
      // A consulta pede a forma, a conta e o dia do pagamento
      expect(
        prisma.payableInstallment.findMany.mock.calls[1][0].select.payable
          .select.installments.select,
      ).toBe(CURRENT_INSTALLMENT_SELECT);
    });
  });

  describe('findAll: a parcela em aberto de um título cancelado', () => {
    it('aparece como cancelada, no filtro "Cancelado"', async () => {
      const day = new Date('2020-03-10T03:00:00.000Z');
      const row = {
        id: 'antiga',
        status: 'PENDING',
        amount: 70,
        additionalFee: 0,
        dueDate: day,
        paidDate: null,
      };
      // Pela data ela seria "Atrasado"
      baseService.getActualStatus.mockReturnValue('OVERDUE');
      prisma.payableInstallment.findMany
        .mockResolvedValueOnce([
          { id: 'antiga', dueDate: day, paidDate: null, provisionDate: null },
        ])
        .mockResolvedValueOnce([
          {
            ...row,
            payable: {
              id: 'titulo',
              status: 'CANCELED',
              installments: [{ ...row, installmentNumber: 1 }],
            },
          },
        ]);

      const result: any = await service.findAll({
        companyId: mockCompanyId,
        page: '1',
        limit: '10',
        status: 'CANCELED',
      } as any);

      const line = result.data[0].transactions[0];
      expect(line.currentInstallment.status).toBe('CANCELED');
      const where = prisma.payableInstallment.findMany.mock.calls[0][0].where;
      expect(where.status).toBeUndefined();
      expect(where.AND).toContainEqual({
        OR: [
          { status: 'CANCELED' },
          {
            status: { in: ['PENDING', 'OVERDUE'] },
            payable: { status: 'CANCELED' },
          },
        ],
      });
    });

    it.each(['PENDING', 'OVERDUE'])(
      'fica de fora do filtro %s',
      async (status) => {
        prisma.payableInstallment.findMany.mockResolvedValue([]);

        await service.findAll({
          companyId: mockCompanyId,
          page: '1',
          limit: '10',
          status,
        } as any);

        const where = prisma.payableInstallment.findMany.mock.calls[0][0].where;
        expect(where.status).toBe('PENDING');
        expect(where.payable).toMatchObject({
          companyId: mockCompanyId,
          status: { not: 'CANCELED' },
        });
      },
    );
  });

  // ─── cancel ────────────────────────────────────────────────────────

  describe('cancel', () => {
    const cancelDto = {
      cancelReason: 'Fornecedor duplicado',
      cancelNotes: 'Merged duplicates',
    };

    it('should throw when payable is already CANCELED', async () => {
      prisma.payable.findUnique.mockResolvedValue({
        id: mockPayableId,
        status: 'CANCELED',
        installments: [],
        supplier: {},
        nature: {},
        subCategory: null,
      });

      await expect(
        service.cancel(mockPayableId, cancelDto as any, mockUserId),
      ).rejects.toThrow('A conta a pagar já foi cancelada.');
    });

    it('should cancel payable and PENDING installments', async () => {
      prisma.payable.findUnique.mockResolvedValue({
        id: mockPayableId,
        status: 'PENDING',
        quotationId: null,
        financialType: null,
        installments: [
          { id: 'inst-1', status: 'PENDING', dueDate: new Date('2030-01-01') },
          { id: 'inst-2', status: 'CANCELED', dueDate: new Date('2025-01-01') },
        ],
        supplier: {},
        nature: {},
        subCategory: null,
      });
      prisma.$transaction.mockResolvedValue(undefined);

      const result = await service.cancel(
        mockPayableId,
        cancelDto as any,
        mockUserId,
        mockUserName,
      );

      expect(result.message).toBe('Conta a pagar cancelada com sucesso.');
      expect(prisma.$transaction).toHaveBeenCalled();
    });

    it('cancela também a parcela já vencida (antes ela seguia em aberto no banco)', async () => {
      // O `findOne` devolve a parcela vencida como OVERDUE. Olhando só
      // PENDING, o título era cancelado e a parcela continuava contando
      // como vencida no fluxo (achado de 01/01/2027)
      baseService.applyDynamicStatus.mockImplementation((inst: any) =>
        inst.id === 'vencida' ? { ...inst, status: 'OVERDUE' } : inst,
      );
      prisma.payable.findUnique.mockResolvedValue({
        id: mockPayableId,
        status: 'PENDING',
        quotationId: null,
        financialType: null,
        installments: [
          { id: 'vencida', status: 'PENDING', dueDate: new Date('2020-01-10') },
          {
            id: 'a-vencer',
            status: 'PENDING',
            dueDate: new Date('2090-01-10'),
          },
        ],
        supplier: {},
        nature: {},
        subCategory: null,
      });
      prisma.$transaction.mockResolvedValue(undefined);

      await service.cancel(
        mockPayableId,
        cancelDto as any,
        mockUserId,
        mockUserName,
      );

      for (const id of ['vencida', 'a-vencer']) {
        expect(prisma.payableInstallment.update).toHaveBeenCalledWith({
          where: { id },
          data: { status: 'CANCELED' },
        });
      }
      // As duas parcelas e o título
      expect(prisma.$transaction.mock.calls[0][0]).toHaveLength(3);
    });

    it('recusa cancelar titulo com parcela ja paga', async () => {
      // Despesa paga nao se cancela: o dinheiro saiu e esta no caixa.
      prisma.payable.findUnique.mockResolvedValue({
        id: mockPayableId,
        status: 'PENDING',
        quotationId: null,
        financialType: null,
        installments: [
          { id: 'inst-1', status: 'PENDING', paidAmount: 0 },
          { id: 'inst-2', status: 'PAID', paidAmount: 8000 },
        ],
        supplier: {},
        nature: {},
        subCategory: null,
      });

      await expect(
        service.cancel(mockPayableId, cancelDto as any, mockUserId),
      ).rejects.toThrow('Desfaça o pagamento antes de cancelar.');

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('should cancel related financials when MAIN type with quotationId', async () => {
      prisma.payable.findUnique.mockResolvedValue({
        id: mockPayableId,
        status: 'PENDING',
        quotationId: 'quot-123',
        financialType: 'MAIN',
        installments: [],
        supplier: {},
        nature: {},
        subCategory: null,
      });
      prisma.$transaction.mockResolvedValue(undefined);

      await service.cancel(
        mockPayableId,
        cancelDto as any,
        mockUserId,
        mockUserName,
      );

      expect(baseService.cancelRelatedFinancials).toHaveBeenCalledWith(
        'quot-123',
      );
    });

    it('should record history when userId provided', async () => {
      prisma.payable.findUnique.mockResolvedValue({
        id: mockPayableId,
        status: 'PENDING',
        quotationId: null,
        financialType: null,
        installments: [],
        supplier: {},
        nature: {},
        subCategory: null,
      });
      prisma.$transaction.mockResolvedValue(undefined);

      await service.cancel(
        mockPayableId,
        cancelDto as any,
        mockUserId,
        mockUserName,
      );

      expect(historyService.createPayableHistory).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'CANCEL',
          metadata: expect.objectContaining({
            cancelReason: 'Fornecedor duplicado',
          }),
        }),
      );
    });
  });

  // ─── updateInstallments ───────────────────────────────────────────

  describe('updateInstallments', () => {
    it('recusa parcela de outro título no corpo, antes de gravar', async () => {
      prisma.payableInstallment.count.mockResolvedValueOnce(0);

      await expect(
        service.updateInstallments(mockPayableId, {
          installments: [{ id: 'parcela-de-outro-titulo', amount: 10 }],
        } as any),
      ).rejects.toThrow(new NotFoundException('Parcela não encontrada.'));
      expect(prisma.payableInstallment.count).toHaveBeenCalledWith({
        where: {
          id: { in: ['parcela-de-outro-titulo'] },
          payableId: mockPayableId,
        },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  // ─── undoPaymentInstallment ───────────────────────────────────────

  describe('undoPaymentInstallment', () => {
    it('procura o que nasceu da baixa só na mesma empresa', async () => {
      prisma.payableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        payableId: mockPayableId,
        installmentNumber: 1,
        status: 'PROVISIONED',
        paidAmount: 100,
        paidDate: null,
      });
      // O registro de origem é lido no lado da parcela; o que nasceu da
      // baixa (diferença e taxa) é procurado nos dois lados
      const findOriginal = jest.fn().mockResolvedValue({
        description: 'Aluguel',
        companyId: mockCompanyId,
      });
      const tx = {
        payable: {
          findUnique: findOriginal,
          findMany: jest.fn().mockResolvedValue([]),
        },
        receivable: {
          findUnique: findOriginal,
          findMany: jest.fn().mockResolvedValue([]),
        },
        payableInstallment: { update: jest.fn() },
      };
      prisma.$transaction.mockImplementation((cb: any) => cb(tx));
      jest
        .spyOn(service as any, 'updatePayableStatus')
        .mockResolvedValue(undefined);
      prisma.payableInstallment.findUnique.mockResolvedValue({
        id: mockInstallmentId,
        installmentNumber: 1,
        status: 'PENDING',
        amount: 100,
        paidAmount: null,
        dueDate: new Date('2030-01-01'),
        paidDate: null,
        bankAccount: null,
        paymentCondition: null,
      });

      await service.undoPaymentInstallment(mockInstallmentId);

      // O que nasceu da baixa é procurado pela parcela; o título antigo,
      // pela descrição da diferença. Nos dois casos, só na empresa
      const where = {
        companyId: mockCompanyId,
        status: { not: 'CANCELED' },
        OR: [
          { fromInstallmentId: mockInstallmentId },
          {
            fromInstallmentId: null,
            description: 'Diferença no pagamento da parcela 1 - Aluguel',
          },
        ],
      };
      expect(tx.payable.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where }),
      );
      expect(tx.receivable.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where }),
      );
    });
  });

  describe('undoPaymentInstallment de venda cancelada', () => {
    const motivo =
      'Cancelado automaticamente pelo cancelamento da ordem de serviço';

    // Desfaz o pagamento da única parcela e devolve o que ficou gravado
    const desfazer = async (titulo: Record<string, unknown>) => {
      let gravado = 'PAID';
      const parcela = {
        id: mockInstallmentId,
        payableId: mockPayableId,
        installmentNumber: 1,
        amount: 10500,
        paidAmount: 10500,
        dueDate: new Date('2026-12-22'),
        paidDate: new Date('2026-12-18'),
      };
      prisma.payableInstallment.findFirst.mockResolvedValue({
        ...parcela,
        status: 'PAID',
      });
      prisma.payableInstallment.findUnique.mockImplementation(async () => ({
        ...parcela,
        status: gravado,
      }));
      prisma.payableInstallment.findMany.mockImplementation(async () => [
        { status: gravado, dueDate: parcela.dueDate },
      ]);
      const findUnique = jest.fn().mockResolvedValue({
        description: 'Venda 374-V1',
        companyId: mockCompanyId,
        ...titulo,
      });
      prisma.$transaction.mockImplementation((cb: any) =>
        cb({
          payable: { findUnique, findMany: jest.fn().mockResolvedValue([]) },
          receivable: { findUnique, findMany: jest.fn().mockResolvedValue([]) },
          payableInstallment: {
            update: jest.fn(async ({ data }) => {
              gravado = data.status;
            }),
          },
          transaction: { findFirst: jest.fn().mockResolvedValue(null) },
        }),
      );

      const { installment } = await service.undoPaymentInstallment(
        mockInstallmentId,
        mockUserId,
        mockUserName,
        true,
      );

      return {
        parcela: installment.status,
        titulo: prisma.payable.update.mock.calls.at(-1)[0].data.status,
        historico:
          historyService.createPayableHistory.mock.calls.at(-1)[0].changes.after
            .status,
      };
    };

    it('a parcela é cancelada, e não volta a ficar em aberto', async () => {
      await expect(
        desfazer({
          cancelReason: motivo,
          quotation: { order: { status: 'CANCELED' } },
        }),
      ).resolves.toEqual({
        parcela: 'CANCELED',
        titulo: 'CANCELED',
        historico: 'CANCELED',
      });
    });

    it('a do título reativado depois do cancelamento reabre', async () => {
      await expect(
        desfazer({
          cancelReason: null,
          quotation: { order: { status: 'CANCELED' } },
        }),
      ).resolves.toEqual({
        parcela: 'PENDING',
        titulo: 'PENDING',
        historico: 'PENDING',
      });
    });

    it('a da O.S. que segue de pé reabre', async () => {
      await expect(
        desfazer({
          cancelReason: null,
          quotation: { order: { status: 'IN_PRODUCTION' } },
        }),
      ).resolves.toEqual({
        parcela: 'PENDING',
        titulo: 'PENDING',
        historico: 'PENDING',
      });
    });
  });

  // ─── undoCancel ───────────────────────────────────────────────────

  describe('undoCancel', () => {
    const undoDto = {
      undoCancelReason: 'Wrong supplier cancelled',
      undoCancelNotes: 'Re-opening',
    };

    it('should throw BadRequestException when not CANCELED', async () => {
      prisma.payable.findUnique.mockResolvedValue({
        id: mockPayableId,
        status: 'PENDING',
        installments: [],
        supplier: {},
        nature: {},
        subCategory: null,
      });

      await expect(
        service.undoCancel(mockPayableId, undoDto as any, mockUserId),
      ).rejects.toThrow(BadRequestException);
    });

    it('should revert CANCELED installments to PENDING', async () => {
      prisma.payable.findUnique.mockResolvedValue({
        id: mockPayableId,
        status: 'CANCELED',
        quotationId: null,
        financialType: null,
        installments: [
          { id: 'inst-1', status: 'CANCELED', dueDate: new Date('2030-01-01') },
        ],
        supplier: {},
        nature: {},
        subCategory: null,
      });
      prisma.$transaction.mockResolvedValue(undefined);

      const result = await service.undoCancel(
        mockPayableId,
        undoDto as any,
        mockUserId,
        mockUserName,
      );

      expect(result.message).toBe(
        'Cancelamento da conta a pagar desfeito com sucesso.',
      );
      expect(prisma.$transaction).toHaveBeenCalled();
    });

    it('should reactivate related financials when MAIN type', async () => {
      prisma.payable.findUnique.mockResolvedValue({
        id: mockPayableId,
        status: 'CANCELED',
        quotationId: 'quot-123',
        financialType: 'MAIN',
        installments: [],
        supplier: {},
        nature: {},
        subCategory: null,
      });
      prisma.$transaction.mockResolvedValue(undefined);

      await service.undoCancel(
        mockPayableId,
        undoDto as any,
        mockUserId,
        mockUserName,
      );

      expect(baseService.reactivateRelatedFinancials).toHaveBeenCalledWith(
        'quot-123',
      );
    });
  });

  // ─── remove ───────────────────────────────────────────────────────

  describe('remove', () => {
    it('should delete installments, history, then payable in a transaction', async () => {
      const mockDeleteResult = { id: mockPayableId };

      prisma.$transaction.mockImplementation(async (callback) => {
        const tx = {
          payableInstallment: {
            deleteMany: jest.fn().mockResolvedValue({ count: 2 }),
          },
          payableHistory: {
            deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
          },
          payable: {
            delete: jest.fn().mockResolvedValue(mockDeleteResult),
          },
          financialFile: {
            findMany: jest.fn().mockResolvedValue([]),
            deleteMany: jest.fn(),
          },
        };
        return callback(tx);
      });

      const result = await service.remove(mockPayableId);

      expect(prisma.$transaction).toHaveBeenCalled();
      expect(result.id).toBe(mockPayableId);
    });
  });

  // ─── count ────────────────────────────────────────────────────────

  describe('count', () => {
    it('should return payable count with companyId filter', async () => {
      prisma.payable.count.mockResolvedValue(15);

      const result = await service.count(mockCompanyId);

      expect(result).toBe(15);
      expect(prisma.payable.count).toHaveBeenCalledWith({
        where: { companyId: mockCompanyId },
      });
    });

    it('should return count without filter when no companyId', async () => {
      prisma.payable.count.mockResolvedValue(42);

      const result = await service.count();

      expect(result).toBe(42);
    });
  });

  // ─── payInstallment ───────────────────────────────────────────────

  describe('payInstallment', () => {
    const payDto = {
      paymentConditionId: mockPaymentConditionId,
      bankAccountId: mockBankAccountId,
      amount: 500,
      paidDate: '2026-03-15',
      difference: 0,
      differenceNatureId: null,
      differenceCategoryId: null,
    };

    it('recusa conta bancária de outra empresa: o pagamento cairia no caixa dela', async () => {
      prisma.payableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PENDING',
        payable: {
          natureId: mockNatureId,
          subCategoryId: mockSubCategoryId,
          companyId: mockCompanyId,
        },
      });
      prisma.bankAccount.count.mockResolvedValueOnce(0);

      await expect(
        service.payInstallment(mockInstallmentId, payDto as any),
      ).rejects.toThrow(
        new NotFoundException('Conta bancária não encontrada.'),
      );
      expect(prisma.bankAccount.count).toHaveBeenCalledWith({
        where: { id: { in: [mockBankAccountId] }, companyId: mockCompanyId },
      });
      expect(prisma.bankAccountCashControl.findFirst).not.toHaveBeenCalled();
    });

    it('should throw NotFoundException when installment not found', async () => {
      prisma.payableInstallment.findFirst.mockResolvedValue(null);

      await expect(
        service.payInstallment('invalid-id', payDto as any),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw BadRequestException when nature/category not configured', async () => {
      prisma.payableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PENDING',
        payable: { natureId: null, subCategoryId: null },
      });

      await expect(
        service.payInstallment(mockInstallmentId, payDto as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw when installment status is not PENDING or PROVISIONED', async () => {
      prisma.payableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PAID',
        payable: {
          natureId: mockNatureId,
          subCategoryId: mockSubCategoryId,
        },
      });

      await expect(
        service.payInstallment(mockInstallmentId, payDto as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw when bank account config not found', async () => {
      prisma.payableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PENDING',
        payable: {
          natureId: mockNatureId,
          subCategoryId: mockSubCategoryId,
        },
      });
      prisma.bankAccountCashControl.findFirst.mockResolvedValue(null);

      await expect(
        service.payInstallment(mockInstallmentId, payDto as any),
      ).rejects.toThrow(BadRequestException);
    });

    // 31/12/2026: o erro era engolido. A tela dizia "Pagamento confirmado!"
    // com a parcela em aberto, e a conciliação casava a linha do extrato
    it('o erro da baixa chega a quem pediu: o caixa fechado recusa o pagamento', async () => {
      prisma.payableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PENDING',
        payable: {
          natureId: mockNatureId,
          subCategoryId: mockSubCategoryId,
        },
      });
      prisma.bankAccountCashControl.findFirst.mockResolvedValue({
        bankAccountId: mockBankAccountId,
        paymentType: 'PAYMENT',
      });
      prisma.$transaction.mockRejectedValueOnce(
        new BadRequestException('Abra o caixa desta conta para dar baixa.'),
      );

      await expect(
        service.payInstallment(mockInstallmentId, payDto as any),
      ).rejects.toThrow('Abra o caixa desta conta para dar baixa.');
    });

    it('o erro que não é de regra vira um aviso simples, sem detalhe técnico', async () => {
      prisma.payableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PENDING',
        payable: {
          natureId: mockNatureId,
          subCategoryId: mockSubCategoryId,
        },
      });
      prisma.bankAccountCashControl.findFirst.mockResolvedValue({
        bankAccountId: mockBankAccountId,
        paymentType: 'PAYMENT',
      });
      prisma.$transaction.mockRejectedValueOnce(
        new Error('connect ECONNREFUSED 10.0.0.1:5432'),
      );

      await expect(
        service.payInstallment(mockInstallmentId, payDto as any),
      ).rejects.toThrow(
        new BadRequestException(
          'Não foi possível dar baixa na parcela. Tente de novo.',
        ),
      );
    });

    it('should validate difference when provided', async () => {
      prisma.payableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PENDING',
        payable: {
          natureId: mockNatureId,
          subCategoryId: mockSubCategoryId,
        },
      });

      const dtoWithDiff = {
        ...payDto,
        difference: -50,
        differenceNatureId: 'diff-nature',
        differenceCategoryId: 'diff-cat',
      };

      prisma.bankAccountCashControl.findFirst.mockResolvedValue({
        bankAccountId: mockBankAccountId,
        paymentType: 'PAYMENT',
      });

      prisma.$transaction.mockImplementation(async (callback) => {
        const tx = {
          payableInstallment: {
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            findUniqueOrThrow: jest.fn().mockResolvedValue({
              id: mockInstallmentId,
              status: 'PAID',
              paidAmount: 450,
            }),
            update: jest.fn().mockResolvedValue({}),
            findFirst: jest.fn().mockResolvedValue({
              id: mockInstallmentId,
              paidAmount: 450,
              bankAccountId: mockBankAccountId,
            }),
          },
          payable: {
            findUnique: jest.fn().mockResolvedValue({
              companyId: 'comp-1',
              clientId: 'client-1',
              supplierId: 'supp-1',
              referenceDate: new Date(),
              description: 'Original Payable',
            }),
            create: jest.fn().mockResolvedValue({ id: 'new-pay-1' }),
          },
          receivable: {
            create: jest.fn().mockResolvedValue({ id: 'new-rec-1' }),
          },
          receivableInstallment: {
            create: jest
              .fn()
              .mockResolvedValue({ id: 'new-rec-inst-1', paidAmount: 50 }),
          },
          bankAccount: {
            findUnique: jest
              .fn()
              .mockResolvedValue({ cashControl: true, kind: 'BANK' }),
          },
          cashRegister: {
            findFirst: jest.fn().mockResolvedValue({ id: 'cash-1' }),
            update: jest.fn(),
          },
          transaction: { create: jest.fn() },
        };
        return callback(tx);
      });

      prisma.payableInstallment.findMany.mockResolvedValue([
        { status: 'PAID' },
      ]);
      prisma.payable.update.mockResolvedValue({});
      prisma.payableInstallment.findUnique.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PAID',
        paidAmount: 450,
        amount: 500,
        installmentNumber: 1,
        payableId: mockPayableId,
        dueDate: new Date(),
        paidDate: new Date(),
        paymentCondition: { id: mockPaymentConditionId },
        bankAccount: { id: mockBankAccountId },
      });

      await service.payInstallment(
        mockInstallmentId,
        dtoWithDiff as any,
        mockUserId,
        mockUserName,
      );

      expect(baseService.validatePaymentDifference).toHaveBeenCalledWith(
        -50,
        'diff-nature',
        'diff-cat',
        'payable',
      );
    });

    it('should pay installment successfully with PAID status', async () => {
      prisma.payableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PENDING',
        installmentNumber: 1,
        payableId: mockPayableId,
        payable: {
          natureId: mockNatureId,
          subCategoryId: mockSubCategoryId,
        },
      });
      prisma.bankAccountCashControl.findFirst.mockResolvedValue({
        bankAccountId: mockBankAccountId,
        paymentType: 'PAYMENT',
      });

      const mockUpdatedInstallment = {
        id: mockInstallmentId,
        status: 'PAID',
        paidAmount: 500,
        installmentNumber: 1,
        payableId: mockPayableId,
      };

      // Main payInstallment transaction
      prisma.$transaction
        .mockImplementationOnce(async (callback) => {
          const tx = {
            payableInstallment: {
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
              findUniqueOrThrow: jest
                .fn()
                .mockResolvedValue(mockUpdatedInstallment),
            },
            payable: { findUnique: jest.fn() },
            bankAccount: {
              findUnique: jest
                .fn()
                .mockResolvedValue({ cashControl: true, kind: 'BANK' }),
            },
            cashRegister: {
              findFirst: jest.fn().mockResolvedValue({
                id: 'cash-1',
                bankAccountId: mockBankAccountId,
              }),
              update: jest.fn().mockResolvedValue({}),
            },
            transaction: {
              create: jest.fn().mockResolvedValue({}),
            },
            receivable: { create: jest.fn() },
            receivableInstallment: { create: jest.fn() },
          };
          return callback(tx);
        })
        // compensateInstallment transaction
        .mockImplementationOnce(async (callback) => {
          const tx = {
            payableInstallment: {
              findFirst: jest.fn().mockResolvedValue({
                id: mockInstallmentId,
                paidAmount: 500,
                bankAccountId: mockBankAccountId,
              }),
              update: jest.fn().mockResolvedValue({}),
            },
            bankAccount: {
              findUnique: jest
                .fn()
                .mockResolvedValue({ cashControl: true, kind: 'BANK' }),
            },
            cashRegister: {
              findFirst: jest.fn().mockResolvedValue({ id: 'cash-1' }),
              update: jest.fn().mockResolvedValue({}),
            },
            transaction: {
              create: jest.fn().mockResolvedValue({}),
            },
          };
          return callback(tx);
        });

      // updatePayableStatus mocks
      prisma.payableInstallment.findMany.mockResolvedValue([
        { status: 'PAID' },
      ]);
      prisma.payable.update.mockResolvedValue({});

      // Payroll lookup (expenseSource check)
      prisma.payable.findUnique.mockResolvedValue({
        expenseSource: 'SUPPLIER',
        financialType: 'MAIN',
        employeeId: null,
        referenceDate: new Date(),
      });

      // Final findUnique for installment details
      prisma.payableInstallment.findUnique.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PAID',
        paidAmount: 500,
        amount: 500,
        installmentNumber: 1,
        payableId: mockPayableId,
        dueDate: new Date('2026-04-01'),
        paidDate: new Date('2026-03-15'),
        paymentConditionId: mockPaymentConditionId,
        paymentCondition: { id: mockPaymentConditionId, name: 'PIX' },
        bankAccountId: mockBankAccountId,
        bankAccount: { id: mockBankAccountId, name: 'Main Account' },
      });

      const result = await service.payInstallment(
        mockInstallmentId,
        payDto as any,
        mockUserId,
        mockUserName,
      );

      expect(prisma.$transaction).toHaveBeenCalled();
      expect(result.message).toBe('Parcela paga com sucesso.');
    });

    it('centavo inteiro: a conta gravada com fração baixa pelo valor da tela, sem diferença (01/01/2027)', async () => {
      // A comissão em % gravada com R$ 2,9734425: a tela mostra R$ 2,97
      prisma.payableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PENDING',
        installmentNumber: 1,
        amount: 297.34425,
        payableId: mockPayableId,
        payable: {
          natureId: mockNatureId,
          subCategoryId: mockSubCategoryId,
        },
      });
      prisma.bankAccountCashControl.findFirst.mockResolvedValue({
        bankAccountId: mockBankAccountId,
        paymentType: 'PAYMENT',
      });
      const updateMany = jest.fn().mockResolvedValue({ count: 1 });
      const findUniqueOrThrow = jest.fn().mockResolvedValue({
        id: mockInstallmentId,
        status: 'PAID',
        paidAmount: 297,
        installmentNumber: 1,
        payableId: mockPayableId,
      });
      const cash = {
        bankAccount: {
          findUnique: jest
            .fn()
            .mockResolvedValue({ cashControl: true, kind: 'BANK' }),
        },
        cashRegister: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'cash-1',
            bankAccountId: mockBankAccountId,
          }),
          update: jest.fn().mockResolvedValue({}),
        },
        transaction: { create: jest.fn().mockResolvedValue({}) },
      };
      const createReceivable = jest.fn();
      prisma.$transaction
        .mockImplementationOnce(async (callback) =>
          callback({
            ...cash,
            payableInstallment: { updateMany, findUniqueOrThrow },
            payable: { findUnique: jest.fn() },
            receivable: { create: createReceivable },
            receivableInstallment: { create: jest.fn() },
          }),
        )
        .mockImplementationOnce(async (callback) =>
          callback({
            ...cash,
            payableInstallment: {
              findFirst: jest.fn().mockResolvedValue({
                id: mockInstallmentId,
                paidAmount: 297,
                bankAccountId: mockBankAccountId,
              }),
              update: jest.fn().mockResolvedValue({}),
            },
          }),
        );
      prisma.payableInstallment.findMany.mockResolvedValue([
        { status: 'PAID' },
      ]);
      prisma.payable.update.mockResolvedValue({});
      prisma.payable.findUnique.mockResolvedValue({
        expenseSource: 'SUPPLIER',
        financialType: 'MAIN',
        employeeId: null,
        referenceDate: new Date(),
      });
      prisma.payableInstallment.findUnique.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PAID',
        paidAmount: 297,
        amount: 297.34425,
        installmentNumber: 1,
        payableId: mockPayableId,
        dueDate: new Date('2026-04-01'),
        paidDate: new Date('2026-03-15'),
        paymentCondition: { id: mockPaymentConditionId, name: 'PIX' },
        bankAccount: { id: mockBankAccountId, name: 'Main Account' },
      });
      baseService.validatePaymentDifference.mockClear();

      await service.payInstallment(mockInstallmentId, {
        ...payDto,
        amount: 297.34425,
        difference: -0.34425,
      } as any);

      expect(updateMany).toHaveBeenCalledWith({
        where: { id: mockInstallmentId, status: 'PENDING' },
        data: expect.objectContaining({ paidAmount: 297, status: 'PAID' }),
      });
      expect(baseService.validatePaymentDifference).not.toHaveBeenCalled();
      expect(createReceivable).not.toHaveBeenCalled();
    });

    // Antes a baixa gravava sem olhar a situação: dois pedidos ao mesmo
    // tempo (duas pessoas, duas abas) passavam os dois e o pagamento saía
    // duas vezes da conta (01/01/2027)
    it('duas baixas da mesma parcela ao mesmo tempo: a segunda é recusada e não sai nada da conta', async () => {
      prisma.payableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PENDING',
        installmentNumber: 1,
        amount: 500,
        payableId: mockPayableId,
        payable: {
          natureId: mockNatureId,
          subCategoryId: mockSubCategoryId,
        },
      });
      prisma.bankAccountCashControl.findFirst.mockResolvedValue({
        bankAccountId: mockBankAccountId,
        paymentType: 'PAYMENT',
      });
      const updateMany = jest.fn().mockResolvedValue({ count: 0 });
      const findUniqueOrThrow = jest.fn();
      const createTransaction = jest.fn();
      prisma.$transaction.mockImplementation(async (callback) =>
        callback({
          payableInstallment: { updateMany, findUniqueOrThrow },
          bankAccount: {
            findUnique: jest
              .fn()
              .mockResolvedValue({ cashControl: true, kind: 'BANK' }),
          },
          cashRegister: {
            findFirst: jest.fn().mockResolvedValue({
              id: 'cash-1',
              bankAccountId: mockBankAccountId,
            }),
            update: jest.fn(),
          },
          transaction: { create: createTransaction },
        }),
      );
      historyService.createPayableHistory.mockClear();

      await expect(
        service.payInstallment(
          mockInstallmentId,
          payDto as any,
          mockUserId,
          mockUserName,
        ),
      ).rejects.toThrow(INSTALLMENT_NOT_OPEN);

      expect(updateMany).toHaveBeenCalledWith({
        where: { id: mockInstallmentId, status: 'PENDING' },
        data: expect.objectContaining({ status: 'PAID' }),
      });
      expect(findUniqueOrThrow).not.toHaveBeenCalled();
      // Só a transação da baixa rodou: a compensação não chegou a ser chamada
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(createTransaction).not.toHaveBeenCalled();
      expect(historyService.createPayableHistory).not.toHaveBeenCalled();
    });
  });

  // ─── compensateInstallment ────────────────────────────────────────

  // O "Compensar" não olhava a situação da parcela (01/01/2027): a que já
  // estava compensada saía de novo da conta
  describe('compensateInstallment', () => {
    const tx = {
      payableInstallment: {
        findFirst: jest.fn(),
        updateMany: jest.fn(),
        update: jest.fn(),
      },
      bankAccount: { findUnique: jest.fn() },
      cashRegister: { findFirst: jest.fn(), update: jest.fn() },
      transaction: { create: jest.fn() },
    };
    let refresh: jest.SpyInstance;
    beforeEach(() => {
      tx.payableInstallment.findFirst.mockReset().mockResolvedValue({
        id: mockInstallmentId,
        payableId: mockPayableId,
        installmentNumber: 2,
        paidAmount: 500,
        bankAccountId: mockBankAccountId,
        bankAccount: { name: 'Banco Sicredi' },
        payable: { description: 'Aluguel' },
      });
      tx.payableInstallment.updateMany
        .mockReset()
        .mockResolvedValue({ count: 1 });
      tx.payableInstallment.update.mockReset().mockResolvedValue({});
      tx.bankAccount.findUnique
        .mockReset()
        .mockResolvedValue({ cashControl: true, kind: 'BANK' });
      tx.cashRegister.findFirst.mockReset().mockResolvedValue({
        id: 'cash-1',
        bankAccountId: mockBankAccountId,
      });
      tx.cashRegister.update.mockReset().mockResolvedValue({});
      tx.transaction.create.mockReset().mockResolvedValue({});
      prisma.$transaction.mockImplementation(async (callback) => callback(tx));
      refresh = jest
        .spyOn(service as any, 'updatePayableStatus')
        .mockResolvedValue(undefined);
      historyService.createPayableHistory.mockClear();
    });

    it('a parcela já compensada é recusada e nada sai da conta', async () => {
      tx.payableInstallment.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.compensateInstallment(
          mockInstallmentId,
          { paidDate: '2026-03-15' } as any,
          { userId: mockUserId, userName: mockUserName },
        ),
      ).rejects.toThrow(INSTALLMENT_NOT_PROVISIONED);

      expect(tx.payableInstallment.updateMany).toHaveBeenCalledWith({
        where: { id: mockInstallmentId, status: 'PROVISIONED' },
        data: expect.objectContaining({ status: 'PAID' }),
      });
      expect(tx.transaction.create).not.toHaveBeenCalled();
      expect(tx.cashRegister.update).not.toHaveBeenCalled();
      expect(refresh).not.toHaveBeenCalled();
      expect(historyService.createPayableHistory).not.toHaveBeenCalled();
    });

    it('a provisionada sai da conta uma vez, o título é conferido e o histórico guarda quem compensou', async () => {
      await service.compensateInstallment(
        mockInstallmentId,
        { paidDate: '2026-03-15' } as any,
        { userId: mockUserId, userName: mockUserName },
      );

      expect(tx.transaction.create).toHaveBeenCalledTimes(1);
      expect(refresh).toHaveBeenCalledWith(mockPayableId);
      expect(historyService.createPayableHistory).toHaveBeenCalledWith(
        expect.objectContaining({
          payableId: mockPayableId,
          action: 'COMPENSATE',
          createdBy: mockUserId,
          createdByName: mockUserName,
          metadata: expect.objectContaining({
            installmentNumber: 2,
            bankAccountName: 'Banco Sicredi',
            paidAmount: 500,
          }),
        }),
      );
    });

    it('chamado pela baixa, lança na conta sem conferir de novo: a baixa já pegou a parcela', async () => {
      await service.compensateInstallment(
        mockInstallmentId,
        { paidDate: '2026-03-15' } as any,
        { afterBaixa: true },
      );

      expect(tx.payableInstallment.updateMany).not.toHaveBeenCalled();
      expect(tx.transaction.create).toHaveBeenCalledTimes(1);
      // O título e o histórico são de quem chamou
      expect(refresh).not.toHaveBeenCalled();
      expect(historyService.createPayableHistory).not.toHaveBeenCalled();
    });

    it('recusa compensar parcela sem pagamento registrado, antes de mexer nela', async () => {
      tx.payableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        payableId: mockPayableId,
        paidAmount: 0,
        bankAccountId: mockBankAccountId,
      });

      await expect(
        service.compensateInstallment(mockInstallmentId, {
          paidDate: '2026-03-15',
        } as any),
      ).rejects.toThrow(
        'Esta parcela não tem pagamento registrado para compensar.',
      );
      expect(tx.payableInstallment.updateMany).not.toHaveBeenCalled();
    });

    it('o registro que falhar depois não desfaz a compensação nem devolve erro', async () => {
      refresh.mockRejectedValue(new Error('x'));

      await expect(
        service.compensateInstallment(
          mockInstallmentId,
          { paidDate: '2026-03-15' } as any,
          { userId: mockUserId, userName: mockUserName },
        ),
      ).resolves.toBeUndefined();
      expect(tx.transaction.create).toHaveBeenCalledTimes(1);
    });
  });

  // ─── getHistory ───────────────────────────────────────────────────

  describe('getHistory', () => {
    it('should delegate to historyService', async () => {
      const mockHistory = { total: 3, history: [] };
      historyService.getPayableHistory.mockResolvedValue(mockHistory);

      const result = await service.getHistory(mockPayableId);

      expect(result).toEqual(mockHistory);
      expect(historyService.getPayableHistory).toHaveBeenCalledWith(
        mockPayableId,
      );
    });
  });
});
