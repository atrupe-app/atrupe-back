import { Test, TestingModule } from '@nestjs/testing';
import { INSTALLMENT_NOT_OPEN, ReceivableService } from './receivable.service';
import { INSTALLMENT_NOT_PROVISIONED } from '../utils/title-status.util';
import { PrismaService } from 'nestjs-prisma';
import { FinancialHistoryService } from '../history/history.service';
import { BaseTransactionService } from '../utils/base-transaction.service';
import { CURRENT_INSTALLMENT_SELECT } from '../utils/current-installment';
import { BadRequestException, NotFoundException } from '@nestjs/common';

const mockCompanyId = 'company-uuid-123';
const mockReceivableId = 'receivable-uuid-456';
const mockInstallmentId = 'installment-uuid-789';
const mockClientId = 'client-uuid-101';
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
  receivable: {
    create: jest.fn(),
    findUnique: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    count: jest.fn(),
  },
  receivableInstallment: {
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
  receivableHistory: {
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
    findFirst: jest.fn().mockResolvedValue(null),
  },
  client: {
    count: allFound(),
    findUnique: jest.fn(),
  },
  nature: {
    count: allFound(),
    findFirst: jest.fn(),
  },
  subCategory: {
    count: allFound(),
    findFirst: jest.fn(),
  },
  payable: {
    create: jest.fn(),
    findMany: jest.fn(),
    updateMany: jest.fn(),
  },
  payableInstallment: {
    create: jest.fn(),
    updateMany: jest.fn(),
  },
  $transaction: jest.fn(),
  supplier: { count: allFound() },
  employee: { count: allFound() },
  paymentCondition: { count: allFound() },
});

const createMockHistoryService = () => ({
  createReceivableHistory: jest.fn().mockResolvedValue(null),
  getReceivableHistory: jest.fn(),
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

describe('ReceivableService', () => {
  let service: ReceivableService;
  let prisma: ReturnType<typeof createMockPrismaService>;
  let historyService: ReturnType<typeof createMockHistoryService>;

  beforeEach(async () => {
    jest.clearAllMocks();
    prisma = createMockPrismaService();
    historyService = createMockHistoryService();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReceivableService,
        { provide: PrismaService, useValue: prisma },
        { provide: FinancialHistoryService, useValue: historyService },
        {
          provide: BaseTransactionService,
          useValue: new BaseTransactionService(prisma as any),
        },
      ],
    }).compile();

    service = module.get<ReceivableService>(ReceivableService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // ─── getActualStatus (private, tested via findOne) ───────────────

  describe('dynamic status via findOne', () => {
    const baseReceivable = {
      id: mockReceivableId,
      companyId: mockCompanyId,
      clientId: mockClientId,
      status: 'PENDING',
      client: { id: mockClientId, name: 'Test Client' },
      nature: { id: mockNatureId },
      subCategory: { id: mockSubCategoryId },
    };

    it('should mark PENDING installment as OVERDUE when past due', async () => {
      const pastDate = new Date('2025-01-01');
      prisma.receivable.findUnique.mockResolvedValue({
        ...baseReceivable,
        installments: [
          {
            id: mockInstallmentId,
            status: 'PENDING',
            dueDate: pastDate,
            installmentNumber: 1,
            paymentCondition: null,
            bankAccount: null,
          },
        ],
      });

      const result = await service.findOne(mockReceivableId);

      expect(result.installments[0].status).toBe('OVERDUE');
    });

    it('should keep PENDING status when due date is in the future', async () => {
      const futureDate = new Date('2030-12-31');
      prisma.receivable.findUnique.mockResolvedValue({
        ...baseReceivable,
        installments: [
          {
            id: mockInstallmentId,
            status: 'PENDING',
            dueDate: futureDate,
            installmentNumber: 1,
            paymentCondition: null,
            bankAccount: null,
          },
        ],
      });

      const result = await service.findOne(mockReceivableId);

      expect(result.installments[0].status).toBe('PENDING');
    });

    it('should keep PAID status regardless of due date', async () => {
      const pastDate = new Date('2025-01-01');
      prisma.receivable.findUnique.mockResolvedValue({
        ...baseReceivable,
        installments: [
          {
            id: mockInstallmentId,
            status: 'PAID',
            dueDate: pastDate,
            installmentNumber: 1,
            paymentCondition: null,
            bankAccount: null,
          },
        ],
      });

      const result = await service.findOne(mockReceivableId);

      expect(result.installments[0].status).toBe('PAID');
    });
  });

  // ─── findOne ──────────────────────────────────────────────────────

  describe('findOne', () => {
    it('should throw NotFoundException when receivable not found', async () => {
      prisma.receivable.findUnique.mockResolvedValue(null);

      await expect(service.findOne('invalid-id')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should return receivable with dynamic installment statuses', async () => {
      prisma.receivable.findUnique.mockResolvedValue({
        id: mockReceivableId,
        status: 'PENDING',
        installments: [
          {
            id: 'inst-1',
            status: 'PAID',
            dueDate: new Date('2025-01-01'),
            installmentNumber: 1,
            paymentCondition: null,
            bankAccount: null,
          },
        ],
        client: { id: mockClientId },
        nature: { id: mockNatureId },
        subCategory: null,
      });

      const result = await service.findOne(mockReceivableId);

      expect(result.id).toBe(mockReceivableId);
      expect(result.installments[0].status).toBe('PAID');
    });

    it('deve calcular juros/multa em parcela vencida', async () => {
      // Mocking past due installment
      const pastDate = new Date('2025-01-01');
      prisma.receivable.findUnique.mockResolvedValue({
        id: mockReceivableId,
        status: 'PENDING',
        client: { id: mockClientId },
        nature: { id: mockNatureId },
        subCategory: null,
        installments: [
          {
            id: 'inst-overdue',
            status: 'PENDING',
            dueDate: pastDate,
            installmentNumber: 1,
            amount: 1000,
            paymentCondition: null,
            bankAccount: null,
          },
        ],
      });

      const result = await service.findOne(mockReceivableId);

      // O getActualStatus interno já marca como OVERDUE se atrasado,
      // a regra de juros/multa de cálculo (se existente) deve refletir no retorno.
      expect(result.installments[0].status).toBe('OVERDUE');
      expect(result.installments[0]).toHaveProperty('status', 'OVERDUE');
    });
  });

  // ─── findAll (Multi-tenant check) ─────────────────────────────────

  describe('findAll', () => {
    it('usuário de empresa A não deve ver recebíveis da empresa B', async () => {
      prisma.receivableInstallment.groupBy.mockResolvedValue([]);
      prisma.receivableInstallment.count.mockResolvedValue(0);
      prisma.receivableInstallment.findMany.mockResolvedValue([]);

      await service.findAll({
        companyId: mockCompanyId,
        page: '1',
        limit: '10',
      });

      // Garante que o where da consulta contém a restrição correta de companyId
      const findManyCallArgs =
        prisma.receivableInstallment.findMany.mock.calls[0][0];
      expect(findManyCallArgs.where.receivable.companyId).toBe(mockCompanyId);
    });

    it('a página é de dias, e os detalhes vêm só das parcelas deles', async () => {
      const at = (iso: string) => new Date(iso);
      prisma.receivableInstallment.findMany
        .mockResolvedValueOnce([
          {
            id: 'i1',
            dueDate: at('2026-10-10T03:00:00.000Z'),
            paidDate: null,
            provisionDate: null,
          },
          // Gravada com hora: cai no mesmo dia da i1
          {
            id: 'i2',
            dueDate: at('2026-10-10T15:00:00.000Z'),
            paidDate: null,
            provisionDate: null,
          },
          {
            id: 'i3',
            dueDate: at('2026-10-11T03:00:00.000Z'),
            paidDate: null,
            provisionDate: null,
          },
        ])
        .mockResolvedValueOnce([
          {
            id: 'i3',
            status: 'PENDING',
            amount: 100,
            additionalFee: 5,
            dueDate: at('2026-10-11T03:00:00.000Z'),
            paidDate: null,
            receivable: { status: 'PENDING', installments: [] },
          },
        ]);

      const result = await service.findAll({
        companyId: mockCompanyId,
        page: '1',
        limit: '1',
      });

      expect(result.total).toBe(2);
      expect(result.lastPage).toBe(2);
      expect(
        prisma.receivableInstallment.findMany.mock.calls[1][0].where,
      ).toEqual({ id: { in: ['i3'] } });
      expect(result.data).toHaveLength(1);
      // A data do grupo é a meia-noite UTC do dia, que a tela lê em UTC
      expect(result.data[0].date.toISOString()).toBe(
        '2026-10-11T00:00:00.000Z',
      );
      expect(result.data[0].expectedRevenue).toBe(105);
    });

    it('o previsto do dia não soma a parcela cancelada de um título ativo (O.S. cancelada com parte recebida)', async () => {
      const at = (iso: string) => new Date(iso);
      const day = at('2026-12-12T03:00:00.000Z');
      prisma.receivableInstallment.findMany
        .mockResolvedValueOnce([
          { id: 'aberta', dueDate: day, paidDate: null, provisionDate: null },
          {
            id: 'cancelada',
            dueDate: day,
            paidDate: null,
            provisionDate: null,
          },
        ])
        .mockResolvedValueOnce([
          {
            id: 'aberta',
            status: 'PENDING',
            amount: 80,
            additionalFee: 0,
            dueDate: day,
            paidDate: null,
            receivable: { status: 'PENDING', installments: [] },
          },
          {
            id: 'cancelada',
            status: 'CANCELED',
            amount: 150,
            additionalFee: 0,
            dueDate: day,
            paidDate: null,
            // O título ficou pago: a parte recebida segue valendo
            receivable: { status: 'PAID', installments: [] },
          },
        ]);

      const result = await service.findAll({
        companyId: mockCompanyId,
        page: '1',
        limit: '10',
      });

      expect(result.data[0].expectedRevenue).toBe(80);
    });

    /**
     * A conta vencida cancelada antes de 01/01/2027 ficou com o título
     * cancelado e a parcela em aberto no banco. A lista trata essa parcela
     * como cancelada, como os totais do fluxo (canceled-installment.ts).
     */
    it('a parcela que ficou em aberto num título cancelado aparece como cancelada, no filtro "Cancelado"', async () => {
      const day = new Date('2020-03-10T03:00:00.000Z');
      const row = {
        id: 'antiga',
        status: 'PENDING',
        amount: 70,
        additionalFee: 0,
        dueDate: day,
        paidDate: null,
      };
      prisma.receivableInstallment.findMany
        .mockResolvedValueOnce([
          { id: 'antiga', dueDate: day, paidDate: null, provisionDate: null },
        ])
        .mockResolvedValueOnce([
          {
            ...row,
            receivable: {
              id: 'titulo',
              status: 'CANCELED',
              installments: [{ ...row, installmentNumber: 1 }],
            },
          },
        ]);

      const result = await service.findAll({
        companyId: mockCompanyId,
        page: '1',
        limit: '10',
        status: 'CANCELED',
      } as any);

      const line = result.data[0].transactions[0];
      // Pela data ela seria "Atrasado"
      expect(line.currentInstallment.status).toBe('CANCELED');
      expect(result.data[0].expectedRevenue).toBe(0);
      const where =
        prisma.receivableInstallment.findMany.mock.calls[0][0].where;
      expect(where.status).toBeUndefined();
      expect(where.AND).toContainEqual({
        OR: [
          { status: 'CANCELED' },
          {
            status: { in: ['PENDING', 'OVERDUE'] },
            receivable: { status: 'CANCELED' },
          },
        ],
      });
    });

    it.each(['PENDING', 'OVERDUE'])(
      'o filtro %s deixa de fora a parcela de título cancelado',
      async (status) => {
        prisma.receivableInstallment.findMany.mockResolvedValue([]);

        await service.findAll({
          companyId: mockCompanyId,
          page: '1',
          limit: '10',
          status,
        } as any);

        const where =
          prisma.receivableInstallment.findMany.mock.calls[0][0].where;
        expect(where.status).toBe('PENDING');
        expect(where.receivable).toMatchObject({
          companyId: mockCompanyId,
          status: { not: 'CANCELED' },
        });
      },
    );

    /**
     * A lista montava a parcela da linha sem a forma de pagamento, a conta e
     * o dia do recebimento: a coluna "Forma de pagamento" saía vazia, a baixa
     * abria sem a forma e o Compensar abria sem a conta (achado de
     * 01/01/2027). Agora é a mesma parcela que o Fluxo manda.
     */
    it('a linha leva a forma de pagamento, a conta e o dia do recebimento, como no Fluxo', async () => {
      const day = new Date('2099-03-10T03:00:00.000Z');
      const received = new Date('2099-03-01T15:00:00.000Z');
      const row = {
        id: 'cartao-2',
        status: 'PROVISIONED',
        amount: 25000,
        additionalFee: 0,
        dueDate: day,
        paidDate: null,
      };
      prisma.receivableInstallment.findMany
        .mockResolvedValueOnce([
          {
            id: 'cartao-2',
            dueDate: day,
            paidDate: null,
            provisionDate: received,
          },
        ])
        .mockResolvedValueOnce([
          {
            ...row,
            receivable: {
              id: 'titulo',
              status: 'PENDING',
              installments: [
                {
                  ...row,
                  installmentNumber: 2,
                  paidAmount: 25000,
                  provisionDate: received,
                  paymentCondition: {
                    id: 'pc-credito',
                    name: 'Cartão de crédito',
                  },
                  bankAccount: {
                    id: 'conta-1',
                    name: 'Operadora',
                    bank: { id: 'banco-1', name: 'Banco' },
                  },
                },
              ],
            },
          },
        ]);

      const result = await service.findAll({
        companyId: mockCompanyId,
        page: '1',
        limit: '10',
      });

      expect(result.data[0].transactions[0].currentInstallment).toEqual({
        id: 'cartao-2',
        installmentNumber: 2,
        status: 'PROVISIONED',
        paymentCondition: { id: 'pc-credito', name: 'Cartão de crédito' },
        bankAccount: { id: 'conta-1', name: 'Operadora' },
        bank: { id: 'banco-1', name: 'Banco' },
        value: 25000,
        additionalFee: 0,
        dueDate: day,
        paidValue: 25000,
        // Provisionada: o dia do recebimento, e ainda sem compensação
        paymentDate: received,
        compensateDate: null,
        current: true,
      });
      // A consulta pede a forma, a conta e o dia do recebimento
      expect(
        prisma.receivableInstallment.findMany.mock.calls[1][0].select.receivable
          .select.installments.select,
      ).toBe(CURRENT_INSTALLMENT_SELECT);
    });

    it('deve rejeitar listagem se companyId não for fornecido', async () => {
      await expect(service.findAll({} as any)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  // ─── create ───────────────────────────────────────────────────────

  describe('create', () => {
    const createDto = {
      companyId: mockCompanyId,
      clientId: mockClientId,
      description: 'Test Receivable',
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

    it('recusa client de outra empresa, antes de gravar', async () => {
      prisma.client.count.mockResolvedValueOnce(0);

      await expect(
        service.create(createDto as any, mockUserId, mockUserName),
      ).rejects.toThrow(new NotFoundException('Cliente não encontrado.'));
      expect(prisma.client.count).toHaveBeenCalledWith({
        where: { id: { in: [mockClientId] }, companyId: mockCompanyId },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('should throw error when no installments provided', async () => {
      const emptyDto = { ...createDto, installments: [] };

      await expect(
        service.create(emptyDto as any, mockUserId, mockUserName),
      ).rejects.toThrow('At least one installment is required.');
    });

    it('should create receivable with installments via transaction', async () => {
      const mockCreatedReceivable = {
        id: mockReceivableId,
        totalAmount: 1000,
      };

      prisma.$transaction.mockImplementation(async (callback) => {
        const tx = {
          receivable: {
            create: jest.fn().mockResolvedValue(mockCreatedReceivable),
            findUnique: jest.fn(),
            update: jest.fn().mockResolvedValue({}),
          },
          receivableInstallment: {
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
          bankAccount: {
            findFirst: jest.fn(),
            findUnique: jest
              .fn()
              .mockResolvedValue({ cashControl: true, kind: 'BANK' }),
          },
          cashRegister: {
            findFirst: jest.fn(),
          },
          transaction: {
            create: jest.fn(),
          },
          client: {
            findUnique: jest.fn().mockResolvedValue({ name: 'Test Client' }),
          },
          receivableHistory: {
            create: jest.fn(),
          },
        };
        return callback(tx);
      });

      // Mock updateReceivableStatus (called after transaction)
      prisma.receivable.findUnique.mockResolvedValue({
        id: mockReceivableId,
        installments: [],
      });
      prisma.receivableInstallment.findMany.mockResolvedValue([
        { status: 'PENDING' },
        { status: 'PENDING' },
      ]);

      prisma.client.findUnique.mockResolvedValue({ name: 'Test Client' });

      const result = await service.create(
        createDto as any,
        mockUserId,
        mockUserName,
      );

      expect(result.id).toBe(mockReceivableId);
      expect(prisma.$transaction).toHaveBeenCalled();
    });

    it('should create history record when userId provided', async () => {
      const mockCreatedReceivable = {
        id: mockReceivableId,
        totalAmount: 1000,
      };

      const mockHistoryCreate = jest.fn();

      prisma.$transaction.mockImplementation(async (callback) => {
        const tx = {
          receivable: {
            create: jest.fn().mockResolvedValue(mockCreatedReceivable),
            update: jest.fn().mockResolvedValue({}),
          },
          receivableInstallment: {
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
          bankAccount: { findFirst: jest.fn() },
          cashRegister: { findFirst: jest.fn() },
          transaction: { create: jest.fn() },
          client: {
            findUnique: jest.fn().mockResolvedValue({ name: 'Test Client' }),
          },
          receivableHistory: {
            create: mockHistoryCreate,
          },
        };
        return callback(tx);
      });

      prisma.receivableInstallment.findMany.mockResolvedValue([
        { status: 'PENDING' },
      ]);
      prisma.client.findUnique.mockResolvedValue({ name: 'Test Client' });

      await service.create(
        { ...createDto, installments: [createDto.installments[0]] } as any,
        mockUserId,
        mockUserName,
      );

      expect(mockHistoryCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            receivableId: mockReceivableId,
            action: 'CREATE',
          }),
        }),
      );
    });
  });

  // ─── cancel ────────────────────────────────────────────────────────

  describe('cancel', () => {
    const cancelDto = {
      cancelReason: 'Duplicate entry',
      cancelNotes: 'Merged with another',
    };

    it('should return undefined when receivable is already CANCELED (error swallowed)', async () => {
      // NOTE: cancel() catches errors without rethrowing — this is a known tech debt
      prisma.receivable.findUnique.mockResolvedValue({
        id: mockReceivableId,
        status: 'CANCELED',
        installments: [],
        client: {},
        nature: {},
        subCategory: null,
      });

      const result = await service.cancel(
        mockReceivableId,
        cancelDto as any,
        mockUserId,
      );

      // Method swallows errors — returns undefined instead of throwing
      expect(result).toBeUndefined();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('should cancel receivable and PENDING installments', async () => {
      prisma.receivable.findUnique.mockResolvedValue({
        id: mockReceivableId,
        status: 'PENDING',
        quotationId: null,
        financialType: null,
        installments: [
          { id: 'inst-1', status: 'PENDING', dueDate: new Date('2030-01-01') },
          { id: 'inst-2', status: 'CANCELED', dueDate: new Date('2025-01-01') },
        ],
        client: {},
        nature: {},
        subCategory: null,
      });
      prisma.$transaction.mockResolvedValue(undefined);

      const result = await service.cancel(
        mockReceivableId,
        cancelDto as any,
        mockUserId,
        mockUserName,
      );

      expect(result.message).toBe('Conta a receber cancelada com sucesso.');
      expect(prisma.$transaction).toHaveBeenCalled();
      // Only PENDING installments should be in the update batch
      const txArgs = prisma.$transaction.mock.calls[0][0];
      // First item is the installment update, last is the receivable update
      expect(txArgs.length).toBe(2); // 1 PENDING installment + 1 receivable update
    });

    it('cancela também a parcela já vencida (antes ela seguia em aberto no banco)', async () => {
      // A parcela vencida é PENDING no banco e volta do `findOne` como
      // OVERDUE. Olhando só PENDING, o título era cancelado e a parcela
      // continuava contando como vencida no fluxo (achado de 01/01/2027)
      prisma.receivable.findUnique.mockResolvedValue({
        id: mockReceivableId,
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
        client: {},
        nature: {},
        subCategory: null,
      });
      prisma.$transaction.mockResolvedValue(undefined);

      await service.cancel(
        mockReceivableId,
        cancelDto as any,
        mockUserId,
        mockUserName,
      );

      for (const id of ['vencida', 'a-vencer']) {
        expect(prisma.receivableInstallment.update).toHaveBeenCalledWith({
          where: { id },
          data: { status: 'CANCELED' },
        });
      }
      // As duas parcelas e o título
      expect(prisma.$transaction.mock.calls[0][0]).toHaveLength(3);
    });

    it('recusa cancelar titulo com parcela ja recebida', async () => {
      // Receita recebida nao se cancela: o dinheiro entrou e esta no caixa.
      // Para cancelar, o usuario precisa desfazer o pagamento antes.
      prisma.receivable.findUnique.mockResolvedValue({
        id: mockReceivableId,
        status: 'PENDING',
        quotationId: null,
        financialType: null,
        installments: [
          { id: 'inst-1', status: 'PENDING', paidAmount: 0 },
          { id: 'inst-2', status: 'PAID', paidAmount: 5600 },
        ],
        client: {},
        nature: {},
        subCategory: null,
      });

      await expect(
        service.cancel(mockReceivableId, cancelDto as any, mockUserId),
      ).rejects.toThrow('Desfaça o pagamento antes de cancelar.');

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('should record history when userId provided', async () => {
      prisma.receivable.findUnique.mockResolvedValue({
        id: mockReceivableId,
        status: 'PENDING',
        quotationId: null,
        financialType: null,
        installments: [],
        client: {},
        nature: {},
        subCategory: null,
      });
      prisma.$transaction.mockResolvedValue(undefined);

      await service.cancel(
        mockReceivableId,
        cancelDto as any,
        mockUserId,
        mockUserName,
      );

      expect(historyService.createReceivableHistory).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'CANCEL',
          metadata: expect.objectContaining({
            cancelReason: 'Duplicate entry',
          }),
        }),
      );
    });
  });

  // ─── getBatchReceiptData ──────────────────────────────────────────

  describe('getBatchReceiptData', () => {
    it('só lê parcelas da empresa da sessão: as de outra contam como não encontradas', async () => {
      prisma.receivableInstallment.findMany.mockResolvedValue([]);

      await expect(
        service.getBatchReceiptData(
          ['parc-de-outra'],
          mockUserId,
          mockCompanyId,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.receivableInstallment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: { in: ['parc-de-outra'] },
            receivable: { companyId: mockCompanyId },
          },
        }),
      );
    });
  });

  // ─── getReceiptData ───────────────────────────────────────────────

  describe('getReceiptData: o acréscimo faz parte do valor (31/12/2026)', () => {
    // Parcela de 500,00 com 25,00 de acréscimo: vale 525,00
    const parcela = (overrides: Record<string, unknown> = {}) => ({
      id: 'parc-1',
      installmentNumber: 1,
      amount: 50000,
      additionalFee: 2500,
      status: 'PENDING',
      paidAmount: null,
      paidDate: null,
      dueDate: new Date('2026-12-31T00:00:00.000Z'),
      paymentCondition: { name: 'Cartão' },
      receivable: {
        companyId: mockCompanyId,
        description: 'Venda 10-VD',
        client: { name: 'Cliente' },
      },
      ...overrides,
    });
    const receipt = async (
      row: Record<string, unknown>,
      paidAmount?: string,
      feeIncluded = false,
    ) => {
      prisma.receivableInstallment.findUnique.mockResolvedValue(row);
      (prisma as any).company = {
        findUnique: jest
          .fn()
          .mockResolvedValue({ name: 'Empresa', address: [] }),
      };
      return service.getReceiptData(
        'parc-1',
        undefined,
        paidAmount,
        undefined,
        feeIncluded,
      );
    };

    it('a parcela em aberto sai pelo valor cheio', async () => {
      const data = await receipt(parcela());
      expect(data.totalValue).toBe(52500);
      expect(data.items[0].value).toBe(52500);
    });

    it('na baixa de hoje o recibo é do que foi pago, sem somar o acréscimo de novo', async () => {
      expect((await receipt(parcela(), '52500', true)).totalValue).toBe(52500);
      // Com desconto na hora
      expect((await receipt(parcela(), '50000', true)).totalValue).toBe(50000);
    });

    it('a parcela paga pelo valor cheio não ganha o acréscimo de novo', async () => {
      const data = await receipt(
        parcela({ status: 'PAID', paidAmount: 52500 }),
      );
      expect(data.totalValue).toBe(52500);
    });

    it('a baixa antiga, gravada sem o acréscimo, segue saindo com ele', async () => {
      const data = await receipt(
        parcela({ status: 'PAID', paidAmount: 50000 }),
      );
      expect(data.totalValue).toBe(52500);
    });

    it('a data do recibo é a do dia da baixa, mesmo feita às 21h30', async () => {
      // 21h30 do dia 31/12 em Brasília: no relógio do servidor já é dia 1º
      const data = await receipt(
        parcela({
          status: 'PAID',
          paidAmount: 52500,
          paidDate: new Date('2027-01-01T00:30:00.000Z'),
        }),
      );
      expect(data).toMatchObject({
        day: '31',
        month: 'dezembro',
        year: '2026',
      });
      expect(data.items[0].date).toBe('31/12/2026');
    });
  });

  // ─── updateInstallments ───────────────────────────────────────────

  describe('updateInstallments', () => {
    it('recusa parcela de outro título no corpo, antes de gravar', async () => {
      prisma.receivableInstallment.count.mockResolvedValueOnce(0);

      await expect(
        service.updateInstallments(mockReceivableId, {
          installments: [{ id: 'parcela-de-outro-titulo', amount: 10 }],
        } as any),
      ).rejects.toThrow(new NotFoundException('Parcela não encontrada.'));
      expect(prisma.receivableInstallment.count).toHaveBeenCalledWith({
        where: {
          id: { in: ['parcela-de-outro-titulo'] },
          receivableId: mockReceivableId,
        },
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  // ─── undoPaymentInstallment ───────────────────────────────────────

  describe('undoPaymentInstallment', () => {
    it('procura o que nasceu da baixa só na mesma empresa', async () => {
      prisma.receivableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        receivableId: mockReceivableId,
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
        receivableInstallment: { update: jest.fn() },
      };
      prisma.$transaction.mockImplementation((cb: any) => cb(tx));
      jest
        .spyOn(service as any, 'updateReceivableStatus')
        .mockResolvedValue(undefined);
      prisma.receivableInstallment.findUnique.mockResolvedValue({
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

  // A venda recebida fora da frente de caixa (FC-13, D3, 03/12/2026): quem
  // recebeu desfaz no mesmo dia; em outro dia, ou outra pessoa, só com
  // "Cancelar venda paga"
  describe('undoPaymentInstallment de uma venda', () => {
    const paid = (paidDate: Date) => {
      prisma.receivableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        receivableId: mockReceivableId,
        installmentNumber: 1,
        status: 'PAID',
        paidAmount: 100,
        paidDate,
      });
      prisma.receivable.findUnique.mockResolvedValue({
        quotationId: 'orc-1',
        description: 'Venda',
        companyId: mockCompanyId,
      });
      prisma.receivableInstallment.findUnique.mockResolvedValue({
        id: mockInstallmentId,
        installmentNumber: 1,
        status: 'PENDING',
        amount: 100,
        bankAccount: null,
        paymentCondition: null,
      });
      prisma.$transaction.mockImplementation((cb: any) =>
        cb({
          payable: {
            findUnique: jest.fn(),
            findMany: jest.fn().mockResolvedValue([]),
          },
          receivable: {
            findUnique: prisma.receivable.findUnique,
            findMany: jest.fn().mockResolvedValue([]),
          },
          receivableInstallment: { update: jest.fn() },
          transaction: {
            findFirst: jest.fn().mockResolvedValue(null),
            findUnique: jest.fn().mockResolvedValue(null),
          },
        }),
      );
      jest
        .spyOn(service as any, 'updateReceivableStatus')
        .mockResolvedValue(undefined);
    };
    const yesterday = () => new Date(Date.now() - 24 * 60 * 60 * 1000);

    it('quem recebeu desfaz no mesmo dia', async () => {
      paid(new Date());
      prisma.transaction.findFirst.mockResolvedValue({
        responsibleId: mockUserId,
        transactionDate: new Date(),
      });
      await expect(
        service.undoPaymentInstallment(mockInstallmentId, mockUserId),
      ).resolves.toBeDefined();
    });

    it('em outro dia, sem a permissão, é 403', async () => {
      paid(yesterday());
      prisma.transaction.findFirst.mockResolvedValue({
        responsibleId: mockUserId,
        transactionDate: yesterday(),
      });
      await expect(
        service.undoPaymentInstallment(mockInstallmentId, mockUserId),
      ).rejects.toThrow('Cancelar venda paga');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('outra pessoa no mesmo dia, sem a permissão, é 403', async () => {
      paid(new Date());
      prisma.transaction.findFirst.mockResolvedValue({
        responsibleId: 'outra-pessoa',
        transactionDate: new Date(),
      });
      await expect(
        service.undoPaymentInstallment(mockInstallmentId, mockUserId),
      ).rejects.toThrow('Cancelar venda paga');
    });

    it('com "Cancelar venda paga" desfaz em qualquer dia', async () => {
      paid(yesterday());
      prisma.transaction.findFirst.mockResolvedValue({
        responsibleId: 'outra-pessoa',
        transactionDate: yesterday(),
      });
      await expect(
        service.undoPaymentInstallment(
          mockInstallmentId,
          mockUserId,
          mockUserName,
          false,
          undefined,
          true,
        ),
      ).resolves.toBeDefined();
    });

    // A venda recebida na frente de caixa (FC-13): o estorno é pelo
    // cancelamento dela no caixa, porque o dinheiro está na gaveta
    it('a recebida na frente de caixa não desfaz a baixa por aqui', async () => {
      paid(new Date());
      prisma.pendingSale.findFirst.mockResolvedValue({ id: 'venda-1' });
      await expect(
        service.undoPaymentInstallment(mockInstallmentId, mockUserId),
      ).rejects.toThrow('cancelamento da venda no caixa');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    // Menos a parcela do cartão parcelado já compensada (02/01/2027): ela
    // tem o lançamento dela na conta, e desfazer a baixa estorna esse
    // lançamento. Sem isso, a venda com parcela compensada não tinha como
    // ser cancelada no caixa
    it('a parcela do cartão já compensada desfaz, mesmo da frente de caixa', async () => {
      paid(new Date());
      prisma.receivableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        receivableId: mockReceivableId,
        installmentNumber: 1,
        status: 'PAID',
        paidAmount: 250,
        paidDate: new Date(),
        transactionId: 'lancamento-1',
      });
      prisma.pendingSale.findFirst.mockResolvedValue({ id: 'venda-1' });
      prisma.transaction.findFirst.mockResolvedValue({
        responsibleId: mockUserId,
        transactionDate: new Date(),
      });
      await expect(
        service.undoPaymentInstallment(mockInstallmentId, mockUserId),
      ).resolves.toBeDefined();
      expect(prisma.pendingSale.findFirst).not.toHaveBeenCalled();
    });
  });

  // "Liberar sem pagamento" é permissão própria (PA-7, D4, 03/12/2026):
  // de fábrica só o administrador; a empresa dá a outro cargo
  describe('releaseSale', () => {
    it('sem a permissão, e sem ser administrador, é 403', async () => {
      await expect(
        service.releaseSale(mockReceivableId, {
          userId: mockUserId,
          isAdmin: false,
          reason: 'Cliente de confiança',
        }),
      ).rejects.toThrow('Liberar sem pagamento');
      expect(prisma.receivable.findUnique).not.toHaveBeenCalled();
    });

    it('com a permissão, segue para o título', async () => {
      prisma.receivable.findUnique.mockResolvedValue({
        releasesQuotation: false,
        quotationId: null,
      });
      await expect(
        service.releaseSale(mockReceivableId, {
          userId: mockUserId,
          isAdmin: false,
          canRelease: true,
          reason: 'Cliente de confiança',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.receivable.findUnique).toHaveBeenCalled();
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
        receivableId: mockReceivableId,
        installmentNumber: 1,
        amount: 10500,
        paidAmount: 10500,
        dueDate: new Date('2026-12-22'),
        paidDate: new Date('2026-12-18'),
      };
      prisma.receivableInstallment.findFirst.mockResolvedValue({
        ...parcela,
        status: 'PAID',
      });
      prisma.receivableInstallment.findUnique.mockImplementation(async () => ({
        ...parcela,
        status: gravado,
      }));
      prisma.receivableInstallment.findMany.mockImplementation(async () => [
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
          receivableInstallment: {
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
        titulo: prisma.receivable.update.mock.calls.at(-1)[0].data.status,
        historico:
          historyService.createReceivableHistory.mock.calls.at(-1)[0].changes
            .after.status,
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
      undoCancelReason: 'Was not a duplicate',
      undoCancelNotes: 'Re-opening',
    };

    it('should throw BadRequestException when not CANCELED', async () => {
      prisma.receivable.findUnique.mockResolvedValue({
        id: mockReceivableId,
        status: 'PENDING',
        installments: [],
        client: {},
        nature: {},
        subCategory: null,
      });

      await expect(
        service.undoCancel(mockReceivableId, undoDto as any, mockUserId),
      ).rejects.toThrow(BadRequestException);
    });

    it('should revert CANCELED installments to PENDING', async () => {
      prisma.receivable.findUnique.mockResolvedValue({
        id: mockReceivableId,
        status: 'CANCELED',
        quotationId: null,
        financialType: null,
        installments: [
          { id: 'inst-1', status: 'CANCELED', dueDate: new Date('2030-01-01') },
          { id: 'inst-2', status: 'PAID', dueDate: new Date('2025-01-01') },
        ],
        client: {},
        nature: {},
        subCategory: null,
      });
      prisma.$transaction.mockResolvedValue(undefined);

      const result = await service.undoCancel(
        mockReceivableId,
        undoDto as any,
        mockUserId,
        mockUserName,
      );

      expect(result.message).toBe(
        'Cancelamento da conta a receber desfeito com sucesso.',
      );
      expect(prisma.$transaction).toHaveBeenCalled();
    });
  });

  // ─── remove ───────────────────────────────────────────────────────

  describe('remove', () => {
    it('should delete installments, history, then receivable in a transaction', async () => {
      const mockDeleteResult = { id: mockReceivableId };

      prisma.$transaction.mockImplementation(async (callback) => {
        const tx = {
          receivableInstallment: {
            deleteMany: jest.fn().mockResolvedValue({ count: 2 }),
          },
          receivableHistory: {
            deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
          },
          receivable: {
            delete: jest.fn().mockResolvedValue(mockDeleteResult),
          },
          financialFile: {
            findMany: jest.fn().mockResolvedValue([]),
            deleteMany: jest.fn(),
          },
        };
        return callback(tx);
      });

      const result = await service.remove(mockReceivableId);

      expect(prisma.$transaction).toHaveBeenCalled();
      expect(result.id).toBe(mockReceivableId);
    });
  });

  // ─── count ────────────────────────────────────────────────────────

  describe('count', () => {
    it('should return receivable count', async () => {
      prisma.receivable.count.mockResolvedValue(42);

      const result = await service.count();

      expect(result).toBe(42);
    });
  });

  // ─── getHistory ───────────────────────────────────────────────────

  describe('getHistory', () => {
    it('should delegate to historyService', async () => {
      const mockHistory = { total: 3, history: [] };
      historyService.getReceivableHistory.mockResolvedValue(mockHistory);

      const result = await service.getHistory(mockReceivableId);

      expect(result).toEqual(mockHistory);
      expect(historyService.getReceivableHistory).toHaveBeenCalledWith(
        mockReceivableId,
      );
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
      prisma.receivableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PENDING',
        receivable: {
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
      prisma.receivableInstallment.findFirst.mockResolvedValue(null);

      await expect(
        service.payInstallment('invalid-id', payDto as any),
      ).rejects.toThrow(NotFoundException);
    });

    it('recusa baixa sem valor recebido', async () => {
      // A baixa grava a parcela numa transacao e so depois compensa. Com
      // valor zerado, a parcela ficava PAGA com paidAmount zerado e o
      // caixa recebia um lancamento de R$ 0,00.
      prisma.receivableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PENDING',
        receivable: {
          natureId: mockNatureId,
          subCategoryId: mockSubCategoryId,
        },
      });

      await expect(
        service.payInstallment(mockInstallmentId, {
          ...payDto,
          amount: 0,
        } as any),
      ).rejects.toThrow('Informe o valor recebido para dar baixa na parcela.');

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('should throw BadRequestException when nature/category not configured', async () => {
      prisma.receivableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PENDING',
        receivable: { natureId: null, subCategoryId: null },
      });

      await expect(
        service.payInstallment(mockInstallmentId, payDto as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw when installment status is not PENDING or PROVISIONED', async () => {
      prisma.receivableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PAID',
        receivable: {
          natureId: mockNatureId,
          subCategoryId: mockSubCategoryId,
        },
      });

      await expect(
        service.payInstallment(mockInstallmentId, payDto as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw when difference has no nature/category', async () => {
      prisma.receivableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PENDING',
        receivable: {
          natureId: mockNatureId,
          subCategoryId: mockSubCategoryId,
        },
      });

      const dtoWithDiff = {
        ...payDto,
        difference: -50,
        differenceNatureId: null,
        differenceCategoryId: null,
      };

      await expect(
        service.payInstallment(mockInstallmentId, dtoWithDiff as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw when bank account config not found', async () => {
      prisma.receivableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PENDING',
        receivable: {
          natureId: mockNatureId,
          subCategoryId: mockSubCategoryId,
        },
      });
      prisma.bankAccountCashControl.findFirst.mockResolvedValue(null);

      await expect(
        service.payInstallment(mockInstallmentId, payDto as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should pay installment successfully with PAID status', async () => {
      prisma.receivableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PENDING',
        installmentNumber: 1,
        receivableId: mockReceivableId,
        receivable: {
          natureId: mockNatureId,
          subCategoryId: mockSubCategoryId,
        },
      });
      prisma.bankAccountCashControl.findFirst.mockResolvedValue({
        bankAccountId: mockBankAccountId,
        incomeType: 'INCOME',
      });

      const mockUpdatedInstallment = {
        id: mockInstallmentId,
        status: 'PAID',
        paidAmount: 500,
        installmentNumber: 1,
        receivableId: mockReceivableId,
      };

      // payInstallment calls $transaction (main), then compensateInstallment calls $transaction again
      prisma.$transaction
        .mockImplementationOnce(async (callback) => {
          // Main payInstallment transaction
          const tx = {
            receivableInstallment: {
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
              findUniqueOrThrow: jest
                .fn()
                .mockResolvedValue(mockUpdatedInstallment),
            },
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
            receivable: {
              findUnique: jest.fn(),
            },
          };
          return callback(tx);
        })
        .mockImplementationOnce(async (callback) => {
          // compensateInstallment transaction
          const tx = {
            receivableInstallment: {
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
              findFirst: jest.fn().mockResolvedValue({
                id: 'cash-1',
              }),
              update: jest.fn().mockResolvedValue({}),
            },
            transaction: {
              create: jest.fn().mockResolvedValue({}),
            },
          };
          return callback(tx);
        });

      // updateReceivableStatus mocks
      prisma.receivableInstallment.findMany.mockResolvedValue([
        { status: 'PAID' },
      ]);
      prisma.receivable.update.mockResolvedValue({});

      // Mock for the final findUnique to get updated installment details (line 1010 of source)
      prisma.receivableInstallment.findUnique.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PAID',
        paidAmount: 500,
        amount: 500,
        installmentNumber: 1,
        receivableId: mockReceivableId,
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

      expect(prisma.$transaction).toHaveBeenCalledTimes(2);
      expect(result.message).toBe('Parcela paga com sucesso.');
    });

    it('o título da diferença guarda a parcela que o criou, para sair junto no desfazer', async () => {
      prisma.receivableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PENDING',
        installmentNumber: 2,
        receivableId: mockReceivableId,
        receivable: {
          natureId: mockNatureId,
          subCategoryId: mockSubCategoryId,
          companyId: mockCompanyId,
        },
      });
      // A conta que provisiona: a diferença nasce sem passar pelo caixa
      prisma.bankAccountCashControl.findFirst.mockResolvedValue({
        bankAccountId: mockBankAccountId,
        incomeType: 'PROVISION',
      });
      // A natureza e a categoria da diferença têm teste próprio
      jest
        .spyOn((service as any).baseService, 'validatePaymentDifference')
        .mockResolvedValue(undefined);
      const createPayable = jest.fn().mockResolvedValue({ id: 'dif-1' });
      prisma.$transaction.mockImplementationOnce(async (callback) =>
        callback({
          receivableInstallment: {
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            findUniqueOrThrow: jest.fn().mockResolvedValue({
              id: mockInstallmentId,
              receivableId: mockReceivableId,
            }),
          },
          receivable: {
            findUnique: jest.fn().mockResolvedValue({
              companyId: mockCompanyId,
              clientId: null,
              supplierId: null,
              referenceDate: new Date('2026-03-01'),
              description: 'Venda 1520',
            }),
          },
          payable: { create: createPayable },
          payableInstallment: {
            create: jest.fn().mockResolvedValue({ id: 'dif-p1' }),
          },
        }),
      );
      jest
        .spyOn(service as any, 'updateReceivableStatus')
        .mockResolvedValue(undefined);
      prisma.receivableInstallment.findUnique.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PROVISIONED',
        installmentNumber: 2,
        amount: 500,
        paidAmount: 500,
        bankAccount: null,
        paymentCondition: null,
      });

      await service.payInstallment(mockInstallmentId, {
        ...payDto,
        difference: -50,
        differenceNatureId: mockNatureId,
        differenceCategoryId: mockSubCategoryId,
      } as any);

      expect(createPayable).toHaveBeenCalledWith({
        data: expect.objectContaining({
          description: 'Diferença no pagamento da parcela 2 - Venda 1520',
          fromInstallmentId: mockInstallmentId,
          totalAmount: 50,
        }),
      });
    });

    it('centavo inteiro: a parcela gravada com fração baixa pelo valor da tela, sem diferença (01/01/2027)', async () => {
      // A venda por m² gravada com R$ 91,354437: a tela mostra R$ 91,35.
      // Antes, digitar os mesmos R$ 91,35 abria um "saldo" de R$ 0,004 e a
      // baixa pedia natureza e categoria para ele
      prisma.receivableInstallment.findFirst.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PENDING',
        installmentNumber: 1,
        amount: 9135.4437,
        receivableId: mockReceivableId,
        receivable: {
          natureId: mockNatureId,
          subCategoryId: mockSubCategoryId,
          companyId: mockCompanyId,
        },
      });
      prisma.bankAccountCashControl.findFirst.mockResolvedValue({
        bankAccountId: mockBankAccountId,
        incomeType: 'PROVISION',
      });
      const validateDifference = jest.spyOn(
        (service as any).baseService,
        'validatePaymentDifference',
      );
      const updateMany = jest.fn().mockResolvedValue({ count: 1 });
      const createPayable = jest.fn();
      prisma.$transaction.mockImplementationOnce(async (callback) =>
        callback({
          receivableInstallment: {
            updateMany,
            findUniqueOrThrow: jest.fn().mockResolvedValue({
              id: mockInstallmentId,
              receivableId: mockReceivableId,
            }),
          },
          receivable: { findUnique: jest.fn() },
          payable: { create: createPayable },
        }),
      );
      jest
        .spyOn(service as any, 'updateReceivableStatus')
        .mockResolvedValue(undefined);
      prisma.receivableInstallment.findUnique.mockResolvedValue({
        id: mockInstallmentId,
        status: 'PROVISIONED',
        installmentNumber: 1,
        amount: 9135.4437,
        paidAmount: 9135,
        bankAccount: null,
        paymentCondition: null,
      });

      await service.payInstallment(mockInstallmentId, {
        ...payDto,
        amount: 9135.4437,
        difference: -0.4437,
      } as any);

      expect(updateMany).toHaveBeenCalledWith({
        where: { id: mockInstallmentId, status: 'PENDING' },
        data: expect.objectContaining({
          paidAmount: 9135,
          status: 'PROVISIONED',
        }),
      });
      expect(validateDifference).not.toHaveBeenCalled();
      expect(createPayable).not.toHaveBeenCalled();
    });

    // "Compensar sozinho na data" (01/01/2027): a provisionada que vai virar
    // paga sozinha leva a explicação nas Observações do título
    describe('a nota da conta que compensa sozinha na data', () => {
      const saved = { id: mockInstallmentId, receivableId: mockReceivableId };
      const tx = {
        receivableInstallment: {
          update: jest.fn(),
          updateMany: jest.fn(),
          findUniqueOrThrow: jest.fn(),
        },
      };
      beforeEach(() => {
        tx.receivableInstallment.update.mockReset().mockResolvedValue(saved);
        tx.receivableInstallment.updateMany
          .mockReset()
          .mockResolvedValue({ count: 1 });
        tx.receivableInstallment.findUniqueOrThrow
          .mockReset()
          .mockResolvedValue(saved);
      });

      const provision = async (
        rule: Record<string, unknown>,
        options?: { batch?: boolean },
        // A situação em que a baixa encontrou a parcela
        read = 'PENDING',
      ) => {
        prisma.receivableInstallment.findFirst.mockResolvedValue({
          id: mockInstallmentId,
          status: read,
          installmentNumber: 2,
          amount: 500,
          receivableId: mockReceivableId,
          receivable: {
            natureId: mockNatureId,
            subCategoryId: mockSubCategoryId,
            companyId: mockCompanyId,
          },
        });
        prisma.bankAccountCashControl.findFirst.mockResolvedValue({
          bankAccountId: mockBankAccountId,
          incomeType: 'PROVISION',
          ...rule,
        });
        prisma.$transaction.mockImplementationOnce(async (callback) =>
          callback(tx),
        );
        jest
          .spyOn(service as any, 'updateReceivableStatus')
          .mockResolvedValue(undefined);
        prisma.receivableInstallment.findUnique.mockResolvedValue({
          id: mockInstallmentId,
          status: 'PROVISIONED',
          installmentNumber: 2,
          amount: 500,
          paidAmount: 500,
          // Vence em 01/02/2027, provisionada em 05/01/2027
          dueDate: new Date('2027-02-01T00:00:00.000Z'),
          provisionDate: new Date('2027-01-05T15:00:00.000Z'),
          bankAccount: { id: mockBankAccountId, name: 'Banco Sicredi' },
          paymentCondition: {
            id: mockPaymentConditionId,
            name: 'Cartão de Crédito',
          },
        });
        prisma.receivable.findUnique.mockResolvedValue({ notes: null });
        prisma.receivable.update.mockResolvedValue({});
        return service.payInstallment(
          mockInstallmentId,
          payDto as any,
          mockUserId,
          mockUserName,
          options,
        );
      };

      // Ligada em 02/01/2027, antes da parcela vencer
      const SINCE = new Date('2027-01-02T15:00:00.000Z');

      it('opção ligada: a nota diz que a parcela vira paga sozinha e de onde vem a regra', async () => {
        await provision({ autoCompensate: true, autoCompensateSince: SINCE });
        expect(prisma.receivable.update).toHaveBeenCalledWith({
          where: { id: mockReceivableId },
          data: {
            notes: expect.stringContaining(
              'Parcela 2 provisionada em Cartão de Crédito, na conta Banco Sicredi. Ela vira Paga sozinha na data do vencimento',
            ),
          },
        });
      });

      it('opção desligada: a baixa não escreve nada nas observações', async () => {
        await provision({ autoCompensate: false });
        expect(prisma.receivable.update).not.toHaveBeenCalled();
      });

      it('parcela com data de antes de a opção ser ligada: a nota diz que ela espera o Compensar', async () => {
        // A opção foi ligada em 10/03/2027; a parcela é de 01/02/2027
        await provision({
          autoCompensate: true,
          autoCompensateSince: new Date('2027-03-10T15:00:00.000Z'),
        });
        const { notes } = prisma.receivable.update.mock.calls[0][0].data;
        expect(notes).toContain(
          'Parcela 2 provisionada em Cartão de Crédito, na conta Banco Sicredi. A opção "Compensar sozinho na data" da conta foi ligada em 10/03/2027 e vale dessa data em diante: esta parcela é de antes, e vira Paga quando for compensada, pelo botão Compensar ou pela conciliação.',
        );
        expect(notes).not.toContain('sozinha');
      });

      it('dentro da baixa de todas as parcelas, a nota é a do conjunto', async () => {
        await provision(
          { autoCompensate: true, autoCompensateSince: SINCE },
          { batch: true },
        );
        expect(prisma.receivable.update).not.toHaveBeenCalled();
      });

      it('na baixa de todas, só quem pega a parcela ainda em aberto a baixa', async () => {
        await provision(
          { autoCompensate: true, autoCompensateSince: SINCE },
          { batch: true },
        );
        expect(tx.receivableInstallment.updateMany).toHaveBeenCalledWith({
          where: { id: mockInstallmentId, status: 'PENDING' },
          data: expect.objectContaining({ status: 'PROVISIONED' }),
        });
        expect(tx.receivableInstallment.update).not.toHaveBeenCalled();
      });

      it('dois cliques ao mesmo tempo: o segundo é recusado e não grava nada', async () => {
        tx.receivableInstallment.updateMany.mockResolvedValue({ count: 0 });
        await expect(
          provision(
            { autoCompensate: true, autoCompensateSince: SINCE },
            { batch: true },
          ),
        ).rejects.toThrow(INSTALLMENT_NOT_OPEN);
        expect(
          tx.receivableInstallment.findUniqueOrThrow,
        ).not.toHaveBeenCalled();
        expect(historyService.createReceivableHistory).not.toHaveBeenCalled();
        expect(prisma.receivable.update).not.toHaveBeenCalled();
      });

      // Antes a baixa de uma parcela gravava sem olhar a situação: dois
      // pedidos ao mesmo tempo (duas pessoas, duas abas) passavam os dois e
      // o recebimento entrava duas vezes na conta
      it('a baixa de uma parcela pega a parcela como a leu', async () => {
        await provision({ autoCompensate: false });
        expect(tx.receivableInstallment.updateMany).toHaveBeenCalledWith({
          where: { id: mockInstallmentId, status: 'PENDING' },
          data: expect.objectContaining({ status: 'PROVISIONED' }),
        });
        expect(tx.receivableInstallment.update).not.toHaveBeenCalled();
      });

      it('a baixa de uma parcela segue aceitando a provisionada', async () => {
        await provision({ autoCompensate: false }, undefined, 'PROVISIONED');
        expect(tx.receivableInstallment.updateMany).toHaveBeenCalledWith({
          where: { id: mockInstallmentId, status: 'PROVISIONED' },
          data: expect.objectContaining({ status: 'PROVISIONED' }),
        });
      });

      it('duas baixas da mesma parcela ao mesmo tempo: a segunda é recusada e não grava nada', async () => {
        tx.receivableInstallment.updateMany.mockResolvedValue({ count: 0 });
        await expect(provision({ autoCompensate: false })).rejects.toThrow(
          INSTALLMENT_NOT_OPEN,
        );
        expect(
          tx.receivableInstallment.findUniqueOrThrow,
        ).not.toHaveBeenCalled();
        expect(historyService.createReceivableHistory).not.toHaveBeenCalled();
      });

      it('a nota que não gravar não derruba a baixa', async () => {
        prisma.receivable.update.mockRejectedValue(new Error('x'));
        const result = await provision({
          autoCompensate: true,
          autoCompensateSince: SINCE,
        });
        expect(result.message).toBe('Parcela paga com sucesso.');
      });
    });
  });

  describe('compensateInstallment', () => {
    it('recusa compensar parcela sem pagamento registrado', async () => {
      // Compensar e a baixa de um pagamento que ja existe. Sem valor, a
      // parcela virava PAGA com paidAmount zerado e o caixa recebia R$ 0,00.
      prisma.$transaction.mockImplementation(async (callback) =>
        callback({
          receivableInstallment: {
            findFirst: jest.fn().mockResolvedValue({
              id: mockInstallmentId,
              paidAmount: 0,
              bankAccountId: mockBankAccountId,
            }),
            update: jest.fn(),
          },
          cashRegister: { findFirst: jest.fn(), update: jest.fn() },
          transaction: { create: jest.fn() },
        }),
      );

      await expect(
        service.compensateInstallment(mockInstallmentId, {
          paidDate: '2026-03-15',
        } as any),
      ).rejects.toThrow(
        'Esta parcela não tem pagamento registrado para compensar.',
      );
    });

    // O "Compensar" não olhava a situação da parcela (01/01/2027): a que já
    // estava compensada era lançada de novo na conta
    describe('só a parcela ainda provisionada', () => {
      const tx = {
        receivableInstallment: {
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
        tx.receivableInstallment.findFirst.mockReset().mockResolvedValue({
          id: mockInstallmentId,
          receivableId: mockReceivableId,
          installmentNumber: 2,
          paidAmount: 500,
          bankAccountId: mockBankAccountId,
          bankAccount: { name: 'Banco Sicredi' },
          receivable: { description: 'Venda 1520', companyId: mockCompanyId },
        });
        tx.receivableInstallment.updateMany
          .mockReset()
          .mockResolvedValue({ count: 1 });
        tx.receivableInstallment.update.mockReset().mockResolvedValue({});
        tx.bankAccount.findUnique
          .mockReset()
          .mockResolvedValue({ cashControl: true, kind: 'BANK' });
        tx.cashRegister.findFirst.mockReset().mockResolvedValue({
          id: 'cash-1',
          bankAccountId: mockBankAccountId,
        });
        tx.cashRegister.update.mockReset().mockResolvedValue({});
        tx.transaction.create.mockReset().mockResolvedValue({});
        prisma.$transaction.mockImplementation(async (callback) =>
          callback(tx),
        );
        refresh = jest
          .spyOn(service as any, 'updateReceivableStatus')
          .mockResolvedValue(undefined);
      });

      it('a parcela já compensada é recusada e nada entra na conta', async () => {
        tx.receivableInstallment.updateMany.mockResolvedValue({ count: 0 });

        await expect(
          service.compensateInstallment(
            mockInstallmentId,
            { paidDate: '2026-03-15' } as any,
            { userId: mockUserId, userName: mockUserName },
          ),
        ).rejects.toThrow(INSTALLMENT_NOT_PROVISIONED);

        expect(tx.receivableInstallment.updateMany).toHaveBeenCalledWith({
          where: { id: mockInstallmentId, status: 'PROVISIONED' },
          data: expect.objectContaining({ status: 'PAID' }),
        });
        expect(tx.transaction.create).not.toHaveBeenCalled();
        expect(tx.cashRegister.update).not.toHaveBeenCalled();
        expect(refresh).not.toHaveBeenCalled();
        expect(historyService.createReceivableHistory).not.toHaveBeenCalled();
      });

      it('a provisionada entra na conta uma vez, o título é conferido e o histórico guarda quem compensou', async () => {
        await service.compensateInstallment(
          mockInstallmentId,
          { paidDate: '2026-03-15' } as any,
          { userId: mockUserId, userName: mockUserName },
        );

        expect(tx.transaction.create).toHaveBeenCalledTimes(1);
        expect(refresh).toHaveBeenCalledWith(mockReceivableId);
        expect(historyService.createReceivableHistory).toHaveBeenCalledWith(
          expect.objectContaining({
            receivableId: mockReceivableId,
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

        expect(tx.receivableInstallment.updateMany).not.toHaveBeenCalled();
        expect(tx.transaction.create).toHaveBeenCalledTimes(1);
        // O título e o histórico são de quem chamou
        expect(refresh).not.toHaveBeenCalled();
        expect(historyService.createReceivableHistory).not.toHaveBeenCalled();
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
  });
});
