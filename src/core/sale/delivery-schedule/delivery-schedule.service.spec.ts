import { Test, TestingModule } from '@nestjs/testing';
import { DeliveryScheduleService } from './delivery-schedule.service';
import { PrismaService } from 'src/config/prisma/prisma.service';
import {
  NotFoundException,
  InternalServerErrorException,
} from '@nestjs/common';

const mockCompanyId = 'company-uuid-123';
const mockDeliveryId = 'delivery-uuid-456';
const mockOrderId = 'order-uuid-789';
const mockQuotationId = 'quotation-uuid-101';
/** O título da venda 785-V1 como a carga do sistema antigo o grava. */
const oldTitle = { id: 'importado-1', reference: 'Venda 785-V1 - FACHADA' };

const createMockPrismaService = () => ({
  deliverySchedule: {
    create: jest.fn(),
    findUnique: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    groupBy: jest.fn(),
    count: jest.fn(),
  },
  order: {
    update: jest.fn(),
  },
  quotation: {
    findUnique: jest.fn(),
  },
  receivable: {
    findMany: jest.fn(),
  },
  payable: {
    findMany: jest.fn(),
  },
  $transaction: jest.fn(),
});

describe('DeliveryScheduleService', () => {
  let service: DeliveryScheduleService;
  let prisma: ReturnType<typeof createMockPrismaService>;

  beforeEach(async () => {
    jest.clearAllMocks();
    prisma = createMockPrismaService();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DeliveryScheduleService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();

    service = module.get<DeliveryScheduleService>(DeliveryScheduleService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('create', () => {
    it('should create a delivery schedule', async () => {
      const dto = {
        quotationId: mockQuotationId,
        companyId: mockCompanyId,
        orderId: mockOrderId,
        status: 'IN_PRODUCTION' as const,
      };
      const mockDelivery = { id: mockDeliveryId, ...dto };
      prisma.deliverySchedule.create.mockResolvedValue(mockDelivery);

      const result = await service.create(
        { ...dto, companyId: 'empresa-forjada' } as any,
        mockCompanyId,
      );

      expect(result.id).toBe(mockDeliveryId);
      // A agenda nasce com a empresa da sessão, mesmo que o corpo traga outra
      expect(prisma.deliverySchedule.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ companyId: mockCompanyId }),
      });
    });
  });

  describe('findOne', () => {
    it('should return a delivery schedule by id', async () => {
      const mockDelivery = { id: mockDeliveryId, status: 'IN_PRODUCTION' };
      prisma.deliverySchedule.findUnique.mockResolvedValue(mockDelivery);

      const result = await service.findOne(mockDeliveryId);

      expect(result.id).toBe(mockDeliveryId);
    });
  });

  describe('update', () => {
    it('should update a delivery schedule', async () => {
      const dto = { status: 'DELIVERING' as const };
      prisma.deliverySchedule.update.mockResolvedValue({
        id: mockDeliveryId,
        status: 'DELIVERING',
      });

      const result = await service.update(mockDeliveryId, dto as any);

      expect(result.status).toBe('DELIVERING');
      expect(prisma.deliverySchedule.update).toHaveBeenCalledWith({
        where: { id: mockDeliveryId },
        data: dto,
      });
    });
  });

  describe('remove', () => {
    it('should soft-delete by setting isActive to false', async () => {
      prisma.deliverySchedule.update.mockResolvedValue({
        id: mockDeliveryId,
        isActive: false,
      });

      await service.remove(mockDeliveryId);

      expect(prisma.deliverySchedule.update).toHaveBeenCalledWith({
        where: { id: mockDeliveryId },
        data: { isActive: false },
      });
    });
  });

  describe('findAll', () => {
    const query = { companyId: mockCompanyId, page: '1', limit: '10' };

    it('o filtro por setor pega a entrega com etapa aberta daquele setor', async () => {
      prisma.deliverySchedule.findMany.mockResolvedValue([]);
      prisma.deliverySchedule.count.mockResolvedValue(0);

      await service.findAll({ ...query, stageId: 'sector-1' } as any);

      const { where } = prisma.deliverySchedule.findMany.mock.calls[0][0];
      expect(where).toEqual({
        companyId: mockCompanyId,
        isActive: true,
        productionStages: {
          some: {
            stageId: 'sector-1',
            status: { notIn: ['DONE', 'CANCELED'] },
          },
        },
      });
      expect(prisma.deliverySchedule.count).toHaveBeenCalledWith({ where });
    });

    it('a medida do item conta as peças como a composição (5.1)', async () => {
      const product = (
        id: string,
        quantity: number,
        items: {
          quantity: number;
          width: number | null;
          height: number | null;
        }[],
      ) => ({ id, description: id, quantity, items });
      prisma.deliverySchedule.findMany.mockResolvedValue([
        {
          id: mockDeliveryId,
          createdAt: new Date('2026-10-30T12:00:00Z'),
          productionStages: [],
          order: {
            id: mockOrderId,
            quotation: {
              id: mockQuotationId,
              receivable: [],
              quotationProduct: [
                // Um item só: as peças da linha, sem multiplicar pelo produto
                product('adesivo', 2, [
                  { quantity: 4, width: 1000, height: 500 },
                ]),
                // Vários itens: as peças da primeira linha por unidade
                product('kit', 2, [
                  { quantity: 3, width: 300, height: null },
                  { quantity: 1, width: null, height: null },
                ]),
                // Sem linha: a quantidade do produto
                product('caneca', 5, []),
              ],
            },
          },
        },
      ]);
      prisma.deliverySchedule.count.mockResolvedValue(1);

      const result = await service.findAll(query as any);

      // O tipo do grupo é o DeliverySchedule do Prisma, sem os itens
      const [delivery] = result.data[0].deliveries as any[];
      expect(delivery.items.map((item) => item.measure)).toEqual([
        '4 un · 1 × 0,5 m',
        '6 un · 0,3 m',
        '5 un',
      ]);
    });

    it('a venda faturada traz as parcelas, buscadas pelo orçamento', async () => {
      prisma.deliverySchedule.findMany.mockResolvedValue([
        {
          id: mockDeliveryId,
          createdAt: new Date('2026-12-01T12:00:00Z'),
          productionStages: [],
          order: {
            id: mockOrderId,
            quotation: {
              id: mockQuotationId,
              receivable: [{ id: 'titulo-1' }],
              quotationProduct: [],
            },
          },
        },
      ]);
      prisma.deliverySchedule.count.mockResolvedValue(1);
      const financial = jest
        .spyOn(service, 'getFinancialDataById')
        .mockResolvedValue({ id: 'titulo-1' } as any);

      const result = await service.findAll(query as any);

      // Pelo id do orçamento: com o id do título a busca voltava vazia e o
      // "Editar parcelas" da agenda não abria
      expect(financial).toHaveBeenCalledWith(mockQuotationId);
      const [delivery] = result.data[0].deliveries as any[];
      expect(delivery.financial).toEqual({
        billed: true,
        data: { id: 'titulo-1' },
      });
    });

    // Sem isso a agenda oferecia "Faturar" na venda que já veio cobrada
    it.each([
      ['mostra o título de lá', [oldTitle], [], true],
      [
        'mostra o de lá, e não a cobrança repetida aqui',
        [oldTitle],
        [{ id: 'repetida' }],
        true,
      ],
      ['sem título lá, está por faturar', [], [], false],
    ])(
      'a O.S. do sistema antigo: %s',
      async (_, titles, receivable, billed) => {
        const order = { id: mockOrderId, isImported: true };
        prisma.deliverySchedule.findMany.mockResolvedValue([
          {
            id: mockDeliveryId,
            createdAt: new Date('2026-12-24T12:00:00Z'),
            productionStages: [],
            order: {
              ...order,
              quotation: {
                id: mockQuotationId,
                receivable,
                quotationProduct: [],
              },
            },
          },
        ]);
        prisma.deliverySchedule.count.mockResolvedValue(1);
        prisma.quotation.findUnique.mockResolvedValue({
          companyId: mockCompanyId,
          quotationNumber: 785,
          series: { code: 'V1' },
          order,
        });
        prisma.receivable.findMany.mockImplementation(async ({ where }) => {
          if (where.OR) return titles;
          // As parcelas: as dos títulos achados ou as do que está ligado à venda
          const asked = where.id
            ? titles.filter(({ id }) => where.id.in.includes(id))
            : receivable;
          return asked.map(({ id }) => ({
            id,
            totalAmount: 1000,
            installments: [],
          }));
        });

        const result = await service.findAll(query as any);

        const [delivery] = result.data[0].deliveries as any[];
        expect(delivery.financial.billed).toBe(billed);
        expect(delivery.financial.data?.id).toBe(titles[0]?.id);
      },
    );

    it('agrupa e ordena pela data marcada da entrega, e filtra o período por ela', async () => {
      const delivery = (id: string, scheduledDate: string) => ({
        id,
        createdAt: new Date('2026-11-20T12:00:00Z'),
        scheduledDate: new Date(scheduledDate),
        productionStages: [],
        order: {
          id: `ordem-${id}`,
          quotation: { id: `orc-${id}`, receivable: [], quotationProduct: [] },
        },
      });
      prisma.deliverySchedule.findMany.mockResolvedValue([
        // 01:30 UTC do dia 11 ainda é dia 10 em São Paulo
        delivery('a', '2026-12-10T15:00:00Z'),
        delivery('b', '2026-12-11T01:30:00Z'),
        delivery('c', '2026-12-12T15:00:00Z'),
      ]);
      prisma.deliverySchedule.count.mockResolvedValue(3);

      const result = await service.findAll({
        ...query,
        startDate: '2026-12-10',
        endDate: '2026-12-12',
      } as any);

      expect(result.data.map((group) => group.date)).toEqual([
        '2026-12-10',
        '2026-12-12',
      ]);
      expect(result.data[0].deliveries).toHaveLength(2);

      const args = prisma.deliverySchedule.findMany.mock.calls[0][0];
      expect(args.where.scheduledDate).toEqual({
        gte: new Date('2026-12-10T03:00:00.000Z'),
        lte: new Date('2026-12-13T02:59:59.999Z'),
      });
      // Por entregar: da mais próxima para a mais distante
      expect(args.orderBy[0]).toEqual({ scheduledDate: 'asc' });
    });

    it('o que já foi entregue vem do mais recente para trás', async () => {
      prisma.deliverySchedule.findMany.mockResolvedValue([]);
      prisma.deliverySchedule.count.mockResolvedValue(0);
      await service.findAll({ ...query, status: 'DONE' } as any);
      expect(
        prisma.deliverySchedule.findMany.mock.calls[0][0].orderBy[0],
      ).toEqual({ scheduledDate: 'desc' });
    });

    it('sem setor, não filtra pelas etapas', async () => {
      prisma.deliverySchedule.findMany.mockResolvedValue([]);
      prisma.deliverySchedule.count.mockResolvedValue(0);

      await service.findAll(query as any);

      const { where } = prisma.deliverySchedule.findMany.mock.calls[0][0];
      expect(where).toEqual({ companyId: mockCompanyId, isActive: true });
    });
  });

  describe('findAllQuantity', () => {
    it('should return grouped status counts with ACTIVE total', async () => {
      prisma.deliverySchedule.groupBy.mockResolvedValue([
        { status: 'IN_PRODUCTION', _count: 5 },
        { status: 'DELIVERING', _count: 3 },
        { status: 'FINISHED', _count: 8 },
        { status: 'DONE', _count: 2 },
      ]);

      const result = await service.findAllQuantity(mockCompanyId);

      expect(result.IN_PRODUCTION).toBe(5);
      expect(result.DELIVERING).toBe(3);
      expect(result.FINISHED).toBe(8);
      expect(result.DONE).toBe(2);
      expect(result.ACTIVE).toBe(8); // IN_PRODUCTION + DELIVERING
      expect(result.TOTAL).toBe(18);
    });

    it('should handle empty results', async () => {
      prisma.deliverySchedule.groupBy.mockResolvedValue([]);

      const result = await service.findAllQuantity(mockCompanyId);

      expect(result.IN_PRODUCTION).toBe(0);
      expect(result.DELIVERING).toBe(0);
      expect(result.ACTIVE).toBe(0);
      expect(result.TOTAL).toBe(0);
    });
  });

  describe('só a agenda ativa (09/12/2026)', () => {
    it('a lista não traz a agenda tirada da lista', async () => {
      prisma.deliverySchedule.findMany.mockResolvedValue([]);
      prisma.deliverySchedule.count.mockResolvedValue(0);

      await service.findAll({ companyId: mockCompanyId } as any);

      expect(
        prisma.deliverySchedule.findMany.mock.calls[0][0].where.isActive,
      ).toBe(true);
    });

    it('a contagem das abas também não conta', async () => {
      prisma.deliverySchedule.groupBy.mockResolvedValue([]);

      await service.findAllQuantity(mockCompanyId);

      expect(prisma.deliverySchedule.groupBy.mock.calls[0][0].where).toEqual(
        expect.objectContaining({ companyId: mockCompanyId, isActive: true }),
      );
    });
  });

  describe('finishMany', () => {
    it('conclui as que estão por entregar e pula as já entregues', async () => {
      prisma.deliverySchedule.findMany.mockResolvedValue([
        { id: 'a', status: 'DELIVERING' },
        { id: 'b', status: 'IN_PRODUCTION' },
        { id: 'c', status: 'DONE' },
      ]);
      const finish = jest
        .spyOn(service, 'finishDeliverySchedule')
        .mockResolvedValue(undefined as any);

      const result = await service.finishMany(
        ['a', 'b', 'c', 'de-outra-empresa'],
        mockCompanyId,
      );

      expect(finish.mock.calls.map(([id]) => id)).toEqual(['a', 'b']);
      expect(result).toEqual({ finished: 2, skipped: 2 });
      expect(prisma.deliverySchedule.findMany.mock.calls[0][0].where).toEqual(
        expect.objectContaining({
          isActive: true,
          OR: [
            { companyId: mockCompanyId },
            {
              companyId: null,
              order: { quotation: { companyId: mockCompanyId } },
            },
          ],
        }),
      );
    });
  });

  describe('finishDeliverySchedule', () => {
    it('should finish with DONE status when receivables exist', async () => {
      prisma.deliverySchedule.findUnique.mockResolvedValue({
        id: mockDeliveryId,
        order: { id: mockOrderId },
        quotation: {
          id: mockQuotationId,
          receivable: [{ id: 'recv-1' }],
        },
      });

      prisma.$transaction.mockImplementation(async (callback) => {
        const tx = {
          deliverySchedule: { update: jest.fn().mockResolvedValue({}) },
          order: { update: jest.fn().mockResolvedValue({}) },
        };
        return callback(tx);
      });

      await service.finishDeliverySchedule(mockDeliveryId);

      expect(prisma.$transaction).toHaveBeenCalled();
    });

    it('should finish with FINISHED status when no receivables', async () => {
      prisma.deliverySchedule.findUnique.mockResolvedValue({
        id: mockDeliveryId,
        order: { id: mockOrderId },
        quotation: {
          id: mockQuotationId,
          receivable: [],
        },
      });

      let capturedStatus: string | undefined;
      let orderData: Record<string, unknown> | undefined;
      prisma.$transaction.mockImplementation(async (callback) => {
        const tx = {
          deliverySchedule: {
            update: jest.fn().mockImplementation(({ data }) => {
              capturedStatus = data.status;
              return Promise.resolve({});
            }),
          },
          order: {
            update: jest.fn().mockImplementation(({ data }) => {
              orderData = data;
              return Promise.resolve({});
            }),
          },
        };
        return callback(tx);
      });

      await service.finishDeliverySchedule(mockDeliveryId);

      expect(capturedStatus).toBe('FINISHED');
      // A data da entrega, que o painel da versão beta conta
      expect(orderData).toEqual({
        status: 'FINISHED',
        deliveredAt: expect.any(Date),
      });
    });

    // No Start não há a aba "A faturar": sem ir direto a Finalizados, a O.S.
    // já cobrada no sistema antigo sumia da agenda (24/12/2026)
    it.each([
      ['já cobrada lá, vai a Finalizados', [oldTitle], 'DONE'],
      ['sem cobrança lá, fica a faturar', [], 'FINISHED'],
    ])('a O.S. do sistema antigo: %s', async (_, titles, status) => {
      prisma.deliverySchedule.findUnique.mockResolvedValue({
        id: mockDeliveryId,
        order: { id: mockOrderId },
        quotation: { id: mockQuotationId, receivable: [] },
      });
      prisma.quotation.findUnique.mockResolvedValue({
        companyId: mockCompanyId,
        quotationNumber: 785,
        series: { code: 'V1' },
        order: { isImported: true },
      });
      prisma.receivable.findMany.mockResolvedValue(titles);
      prisma.$transaction.mockImplementation((run) => run(prisma));

      await service.finishDeliverySchedule(mockDeliveryId);

      expect(prisma.deliverySchedule.update).toHaveBeenCalledWith({
        where: { id: mockDeliveryId },
        data: { status },
      });
    });

    it('grava na venda a data da entrega, que o painel inicial conta', async () => {
      prisma.deliverySchedule.findUnique.mockResolvedValue({
        id: mockDeliveryId,
        order: { id: mockOrderId },
        quotation: { id: mockQuotationId, receivable: [] },
      });

      const orderUpdate = jest.fn().mockResolvedValue({});
      prisma.$transaction.mockImplementation(async (callback) =>
        callback({
          deliverySchedule: { update: jest.fn().mockResolvedValue({}) },
          order: { update: orderUpdate },
        }),
      );

      const before = Date.now();
      await service.finishDeliverySchedule(mockDeliveryId);

      const { where, data } = orderUpdate.mock.calls[0][0];
      expect(where).toEqual({ id: mockOrderId });
      expect(data.status).toBe('FINISHED');
      expect(data.deliveredAt).toBeInstanceOf(Date);
      expect(data.deliveredAt.getTime()).toBeGreaterThanOrEqual(before);
    });

    it('should throw NotFoundException when delivery schedule not found', async () => {
      prisma.deliverySchedule.findUnique.mockResolvedValue(null);

      await expect(
        service.finishDeliverySchedule('invalid-id'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw InternalServerErrorException on transaction failure', async () => {
      prisma.deliverySchedule.findUnique.mockResolvedValue({
        id: mockDeliveryId,
        order: { id: mockOrderId },
        quotation: {
          id: mockQuotationId,
          receivable: [],
        },
      });

      prisma.$transaction.mockImplementation(async (callback) => {
        const tx = {
          deliverySchedule: {
            update: jest.fn().mockRejectedValue(new Error('DB error')),
          },
          order: { update: jest.fn() },
        };
        return callback(tx);
      });

      await expect(
        service.finishDeliverySchedule(mockDeliveryId),
      ).rejects.toThrow(InternalServerErrorException);
    });
  });

  describe('getFinancialDataById', () => {
    it('should return null when no receivables found', async () => {
      prisma.receivable.findMany.mockResolvedValue([]);

      const result = await service.getFinancialDataById(mockQuotationId);

      expect(result).toBeNull();
      expect(prisma.receivable.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { quotationId: mockQuotationId },
        }),
      );
    });

    it('should aggregate amounts from multiple receivables', async () => {
      prisma.receivable.findMany.mockResolvedValue([
        {
          id: 'recv-1',
          totalAmount: 10000,
          description: 'Produto principal',
          notes: 'Nota A',
          status: 'ACTIVE',
          referenceDate: new Date('2026-03-01'),
          client: { id: 'c1', name: 'Cliente Teste' },
          nature: { id: 'n1', description: 'Vendas' },
          subCategory: { id: 'sc1', description: 'Produtos' },
          installments: [
            {
              id: 'inst-1',
              status: 'PAID',
              amount: 5000,
              paidAmount: 5000,
              additionalFee: 0,
              dueDate: new Date('2026-03-01'),
              paidDate: new Date('2026-03-01'),
              installmentNumber: 1,
            },
            {
              id: 'inst-2',
              status: 'PENDING',
              amount: 5000,
              paidAmount: 0,
              additionalFee: 100,
              dueDate: new Date('2026-04-01'),
              paidDate: null,
              installmentNumber: 2,
              paymentCondition: { id: 'pc-pix', name: 'Pix' },
            },
          ],
        },
        {
          id: 'recv-2',
          totalAmount: 3000,
          description: 'Entrada',
          notes: null,
          status: 'PAID',
          referenceDate: new Date('2026-03-01'),
          client: { id: 'c1', name: 'Cliente Teste' },
          nature: { id: 'n1', description: 'Vendas' },
          subCategory: { id: 'sc1', description: 'Produtos' },
          installments: [
            {
              id: 'inst-3',
              status: 'PAID',
              amount: 3000,
              paidAmount: 3000,
              additionalFee: 0,
              dueDate: new Date('2026-02-15'),
              paidDate: new Date('2026-02-15'),
              installmentNumber: 1,
            },
          ],
        },
      ]);

      const result = await service.getFinancialDataById(mockQuotationId);

      expect(result).not.toBeNull();
      expect(result.totalValue).toBe(13000); // 10000 + 3000
      expect(result.totalPaid).toBe(8000); // 5000 + 3000
      expect(result.installmentsQuantity).toBe(3);
      expect(result.id).toBe('recv-1');
      // Description should prefer non-"Entrada" receivable
      expect(result.description).toBe('Produto principal');
      // Installments sorted by dueDate
      expect(result.installments[0].id).toBe('inst-3'); // earliest dueDate
      expect(result.installments[2].id).toBe('inst-2'); // latest dueDate
      // A forma da parcela vai junto: o "Receber" da agenda começa por ela
      expect(result.installments[2].paymentCondition).toEqual({
        id: 'pc-pix',
        name: 'Pix',
      });
    });

    it('should handle receivables with null amounts', async () => {
      prisma.receivable.findMany.mockResolvedValue([
        {
          id: 'recv-1',
          totalAmount: null,
          description: 'Test',
          notes: null,
          status: 'ACTIVE',
          referenceDate: new Date(),
          client: { id: 'c1', name: 'Test' },
          nature: { id: 'n1', description: 'N' },
          subCategory: { id: 'sc1', description: 'SC' },
          installments: [
            {
              id: 'inst-1',
              status: 'PENDING',
              amount: null,
              paidAmount: null,
              additionalFee: null,
              dueDate: new Date(),
              paidDate: null,
              installmentNumber: 1,
            },
          ],
        },
      ]);

      const result = await service.getFinancialDataById(mockQuotationId);

      expect(result.totalValue).toBe(0);
      expect(result.totalPaid).toBe(0);
      expect(result.installments[0].value).toBe(0);
    });
  });
});
