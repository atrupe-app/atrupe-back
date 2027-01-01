import { Test, TestingModule } from '@nestjs/testing';
import { FlowService } from './flow.service';
import { PrismaService } from 'nestjs-prisma';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  payableSearchWhere,
  receivableSearchWhere,
} from '../utils/installment-list-filter';
import { calendarDayWhere } from '../utils/calendar-day';

describe('FlowService', () => {
  let service: FlowService;
  let prismaMock: any;

  beforeEach(async () => {
    prismaMock = {
      receivableInstallment: {
        findMany: jest.fn(),
      },
      payableInstallment: {
        findMany: jest.fn(),
      },
      receivable: {
        findUnique: jest.fn(),
      },
      payable: {
        findUnique: jest.fn(),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FlowService,
        { provide: PrismaService, useValue: prismaMock },
      ],
    }).compile();

    service = module.get<FlowService>(FlowService);
  });

  const receivableRow = (iso: string, overrides: any = {}) => ({
    id: 'r-' + iso,
    amount: 0,
    additionalFee: 0,
    paidAmount: 0,
    status: 'PENDING',
    dueDate: new Date(iso),
    paidDate: null,
    provisionDate: null,
    ...overrides,
    receivable: {
      id: 'rec-' + iso,
      description: '',
      status: 'PENDING',
      installmentQty: 1,
      installments: [],
    },
  });

  const payableRow = (iso: string, overrides: any = {}) => ({
    id: 'p-' + iso,
    amount: 0,
    additionalFee: 0,
    paidAmount: 0,
    status: 'PENDING',
    dueDate: new Date(iso),
    paidDate: null,
    provisionDate: null,
    ...overrides,
    payable: {
      id: 'pay-' + iso,
      description: '',
      status: 'PENDING',
      installmentQty: 1,
      installments: [],
    },
  });

  describe('findAllTotals', () => {
    it('should return combined totals for receivables and payables', async () => {
      prismaMock.receivableInstallment.findMany.mockResolvedValue([
        { amount: 100, additionalFee: 10, paidAmount: 50, status: 'PENDING' },
        { amount: 50, additionalFee: 0, paidAmount: 0, status: 'CANCELED' },
      ]);

      prismaMock.payableInstallment.findMany.mockResolvedValue([
        { amount: 200, additionalFee: 20, paidAmount: 100, status: 'PENDING' },
      ]);

      const result = await service.findAllTotals({
        companyId: 'comp-1',
        page: '1',
        limit: '10',
      });

      expect(result).toEqual({
        receivables: expect.objectContaining({
          expected: 110,
          totalPaid: 50,
          open: 60,
          paidCount: 1,
        }),
        payables: expect.objectContaining({
          expected: 220,
          totalPaid: 100,
          open: 120,
          paidCount: 1,
        }),
      });
    });

    it('should not leave a residue in `open` when a settled installment was paid short', async () => {
      prismaMock.receivableInstallment.findMany.mockResolvedValue([
        { amount: 1858, additionalFee: 0, paidAmount: 1815, status: 'PAID' },
        {
          amount: 500,
          additionalFee: 0,
          paidAmount: 500,
          status: 'PROVISIONED',
        },
      ]);
      prismaMock.payableInstallment.findMany.mockResolvedValue([]);

      const result = await service.findAllTotals({
        companyId: 'comp-1',
        dateType: 'paidDate',
        page: '1',
        limit: '10',
      });

      expect(result.receivables.open).toBe(0);
      expect(result.receivables.totalPaid).toBe(2315);
    });

    it('should report overdue as the slice of `open` already past due', async () => {
      const past = new Date();
      past.setUTCDate(past.getUTCDate() - 10);
      past.setUTCHours(0, 0, 0, 0);
      const future = new Date();
      future.setUTCDate(future.getUTCDate() + 10);
      future.setUTCHours(0, 0, 0, 0);

      prismaMock.receivableInstallment.findMany.mockResolvedValue([
        {
          amount: 300,
          additionalFee: 0,
          paidAmount: null,
          status: 'PENDING',
          dueDate: past,
        },
        {
          amount: 700,
          additionalFee: 0,
          paidAmount: null,
          status: 'PENDING',
          dueDate: future,
        },
        {
          amount: 500,
          additionalFee: 0,
          paidAmount: 500,
          status: 'PAID',
          dueDate: past,
        },
      ]);
      prismaMock.payableInstallment.findMany.mockResolvedValue([]);

      const result = await service.findAllTotals({
        companyId: 'comp-1',
        page: '1',
        limit: '10',
      });

      expect(result.receivables.open).toBe(1000);
      expect(result.receivables.overdue).toBe(300);
      expect(result.receivables.overdueCount).toBe(1);
      expect(result.receivables.paidCount).toBe(1);
    });

    /**
     * A conta vencida cancelada antes de 01/01/2027 ficou com o título
     * cancelado e a parcela em aberto no banco, e seguia somando em
     * "A receber", "A pagar" e "Vencido" (canceled-installment.ts).
     */
    it('a parcela que ficou em aberto num título cancelado não é prevista, em aberto nem vencida', async () => {
      const past = new Date();
      past.setUTCDate(past.getUTCDate() - 10);
      past.setUTCHours(0, 0, 0, 0);
      const open = (
        amount: number,
        side: 'receivable' | 'payable',
        titleStatus: string,
      ) => ({
        amount,
        additionalFee: 0,
        paidAmount: null,
        status: 'PENDING',
        dueDate: past,
        [side]: { status: titleStatus },
      });
      prismaMock.receivableInstallment.findMany.mockResolvedValue([
        open(300, 'receivable', 'CANCELED'),
        open(700, 'receivable', 'PENDING'),
      ]);
      prismaMock.payableInstallment.findMany.mockResolvedValue([
        open(400, 'payable', 'CANCELED'),
        open(900, 'payable', 'PENDING'),
      ]);

      const result = await service.findAllTotals({
        companyId: 'comp-1',
        page: '1',
        limit: '10',
      });

      expect(result.receivables).toMatchObject({
        expected: 700,
        open: 700,
        overdue: 700,
        overdueCount: 1,
      });
      expect(result.payables).toMatchObject({
        expected: 900,
        open: 900,
        overdue: 900,
        overdueCount: 1,
      });
      // O título vem junto, para a soma saber se ele foi cancelado
      expect(
        prismaMock.receivableInstallment.findMany.mock.calls[0][0].include,
      ).toEqual({ receivable: { select: { status: true } } });
      expect(
        prismaMock.payableInstallment.findMany.mock.calls[0][0].include,
      ).toEqual({ payable: { select: { status: true } } });
    });

    it('o filtro "Cancelado" traz também a parcela em aberto de título cancelado', async () => {
      prismaMock.receivableInstallment.findMany.mockResolvedValue([]);
      prismaMock.payableInstallment.findMany.mockResolvedValue([]);

      await service.findAllTotals({
        companyId: 'comp-1',
        status: 'CANCELED',
        page: '1',
        limit: '10',
      } as any);

      const receivables =
        prismaMock.receivableInstallment.findMany.mock.calls[0][0].where;
      const payables =
        prismaMock.payableInstallment.findMany.mock.calls[0][0].where;
      expect(receivables.status).toBeUndefined();
      expect(receivables.AND).toContainEqual({
        OR: [
          { status: 'CANCELED' },
          {
            status: { in: ['PENDING', 'OVERDUE'] },
            receivable: { status: 'CANCELED' },
          },
        ],
      });
      expect(payables.AND).toContainEqual({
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
      'o filtro %s deixa de fora a parcela de título cancelado',
      async (status) => {
        prismaMock.receivableInstallment.findMany.mockResolvedValue([]);
        prismaMock.payableInstallment.findMany.mockResolvedValue([]);

        await service.findAllTotals({
          companyId: 'comp-1',
          status,
          page: '1',
          limit: '10',
        } as any);

        const receivables =
          prismaMock.receivableInstallment.findMany.mock.calls[0][0].where;
        const payables =
          prismaMock.payableInstallment.findMany.mock.calls[0][0].where;
        expect(receivables.status).toBe('PENDING');
        expect(receivables.AND).toContainEqual({
          receivable: { status: { not: 'CANCELED' } },
        });
        expect(payables.AND).toContainEqual({
          payable: { status: { not: 'CANCELED' } },
        });
      },
    );

    it('should correctly filter by clientId', async () => {
      prismaMock.receivableInstallment.findMany.mockResolvedValue([]);
      prismaMock.payableInstallment.findMany.mockResolvedValue([]);

      await service.findAllTotals({
        companyId: 'comp-1',
        clientId: 'client-1',
        page: '1',
        limit: '10',
      });

      expect(prismaMock.receivableInstallment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            receivable: expect.objectContaining({ clientId: 'client-1' }),
          }),
        }),
      );
    });

    it('os totais procuram nos mesmos campos da lista: natureza, categoria e número da venda entram', async () => {
      prismaMock.receivableInstallment.findMany.mockResolvedValue([]);
      prismaMock.payableInstallment.findMany.mockResolvedValue([]);

      await service.findAllTotals({
        companyId: 'comp-1',
        search: '1520',
        page: '1',
        limit: '10',
      });

      const receivables =
        prismaMock.receivableInstallment.findMany.mock.calls[0][0].where;
      const payables =
        prismaMock.payableInstallment.findMany.mock.calls[0][0].where;
      expect(receivables.AND).toContainEqual({
        receivable: { OR: receivableSearchWhere('1520') },
      });
      expect(payables.AND).toContainEqual({
        payable: { OR: payableSearchWhere('1520') },
      });
      // A busca não toma o lugar do filtro da empresa
      expect(receivables.receivable.companyId).toBe('comp-1');
      expect(payables.payable.companyId).toBe('comp-1');
    });

    it('should match provisionDate or paidDate when filtering by payment date', async () => {
      prismaMock.receivableInstallment.findMany.mockResolvedValue([]);
      prismaMock.payableInstallment.findMany.mockResolvedValue([]);

      await service.findAllTotals({
        companyId: 'comp-1',
        dateType: 'paidDate',
        startDate: new Date('2026-09-01T00:00:00.000Z'),
        endDate: new Date('2026-10-31T00:00:00.000Z'),
        page: '1',
        limit: '10',
      });

      const where =
        prismaMock.receivableInstallment.findMany.mock.calls[0][0].where;

      // O período em dias de calendário (calendar-day.ts)
      const range = { start: '2026-09-01', end: '2026-10-31' };
      expect(where.AND[0].OR).toEqual([
        calendarDayWhere('provisionDate', range),
        {
          AND: [{ provisionDate: null }, calendarDayWhere('paidDate', range)],
        },
      ]);
    });
  });

  describe('findAll', () => {
    it('should throw BadRequestException if dateType is invalid', async () => {
      await expect(
        service.findAll({
          companyId: 'comp-1',
          dateType: 'invalidDate' as any,
          page: '1',
          limit: '10',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should fetch data grouped by due date', async () => {
      prismaMock.receivableInstallment.findMany.mockResolvedValue([
        receivableRow('2026-08-05T00:00:00.000Z'),
      ]);
      prismaMock.payableInstallment.findMany.mockResolvedValue([]);

      const result = await service.findAll({
        companyId: 'comp-1',
        dateType: 'dueDate',
        page: '1',
        limit: '10',
      });

      expect(result.data).toHaveLength(1);
      expect(result.data[0].transactions).toHaveLength(1);
    });

    it('o total do dia soma cada parcela uma vez, mesmo com duas do mesmo título no dia (venda do balcão com duas formas)', async () => {
      // Uma venda de 100,00 recebida em duas formas no mesmo dia: 60 já
      // recebidos e 40 em aberto. O título leva as duas parcelas
      const first: any = receivableRow('2026-12-10T15:00:00.000Z', {
        id: 'i-dinheiro',
        amount: 6000,
        paidAmount: 6000,
        status: 'PAID',
      });
      const second: any = receivableRow('2026-12-10T15:00:00.000Z', {
        id: 'i-cartao',
        amount: 4000,
        additionalFee: 100,
      });
      const cancelada: any = receivableRow('2026-12-10T15:00:00.000Z', {
        id: 'i-cancelada',
        amount: 9000,
        status: 'CANCELED',
      });
      const installments = [first, second, cancelada].map((row) => ({
        ...row,
        receivable: undefined,
      }));
      for (const row of [first, second, cancelada]) {
        row.receivable = { ...row.receivable, id: 'rec-venda', installments };
      }
      prismaMock.receivableInstallment.findMany.mockResolvedValue([
        first,
        second,
        cancelada,
      ]);
      prismaMock.payableInstallment.findMany.mockResolvedValue([]);

      const result: any = await service.findAll({
        companyId: 'comp-1',
        dateType: 'dueDate',
        page: '1',
        limit: '10',
        showValues: 'on',
      });

      expect(result.data).toHaveLength(1);
      // Antes: cada linha somava as parcelas do título no dia, e o
      // cabeçalho mostrava 303,00 previstos e 180,00 recebidos
      expect(result.data[0].expectedRevenue).toBe(10100);
      expect(result.data[0].realizedRevenue).toBe(6000);
      expect(
        result.data[0].transactions.map((row: any) => row.expectedRevenue),
      ).toEqual([6000, 4100, 0]);
    });

    it('a linha da parcela que ficou em aberto num título cancelado sai como cancelada e sem previsto', async () => {
      const receivable: any = receivableRow('2026-12-10T03:00:00.000Z', {
        id: 'i-receber',
        amount: 5000,
      });
      receivable.receivable = {
        ...receivable.receivable,
        status: 'CANCELED',
        installments: [{ ...receivable, receivable: undefined }],
      };
      const payable: any = payableRow('2026-12-10T03:00:00.000Z', {
        id: 'i-pagar',
        amount: 3000,
      });
      payable.payable = {
        ...payable.payable,
        status: 'CANCELED',
        installments: [{ ...payable, payable: undefined }],
      };
      prismaMock.receivableInstallment.findMany.mockResolvedValue([receivable]);
      prismaMock.payableInstallment.findMany.mockResolvedValue([payable]);

      const result: any = await service.findAll({
        companyId: 'comp-1',
        dateType: 'dueDate',
        page: '1',
        limit: '10',
        showValues: 'on',
      });

      expect(result.data[0].expectedRevenue).toBe(0);
      expect(result.data[0].expectedExpense).toBe(0);
      expect(
        result.data[0].transactions.map(
          (row: any) => row.currentInstallment.status,
        ),
      ).toEqual(['CANCELED', 'CANCELED']);
    });

    it('should group an installment with a time component on its own day', async () => {
      prismaMock.receivableInstallment.findMany.mockResolvedValue([
        receivableRow('2026-08-05T03:00:00.000Z'),
      ]);
      prismaMock.payableInstallment.findMany.mockResolvedValue([]);

      const result = await service.findAll({
        companyId: 'comp-1',
        dateType: 'dueDate',
        page: '1',
        limit: '10',
      });

      expect(result.data[0].date.toISOString()).toBe(
        '2026-08-05T00:00:00.000Z',
      );
      expect(result.data[0].transactions).toHaveLength(1);
    });

    it('should place a provisioned installment by provisionDate when grouping by payment date', async () => {
      prismaMock.receivableInstallment.findMany.mockResolvedValue([
        receivableRow('2026-08-30T00:00:00.000Z', {
          status: 'PROVISIONED',
          paidDate: null,
          provisionDate: new Date('2026-08-05T00:00:00.000Z'),
        }),
      ]);
      prismaMock.payableInstallment.findMany.mockResolvedValue([]);

      const result = await service.findAll({
        companyId: 'comp-1',
        dateType: 'paidDate',
        page: '1',
        limit: '10',
      });

      expect(result.data).toHaveLength(1);
      expect(result.data[0].date.toISOString()).toBe(
        '2026-08-05T00:00:00.000Z',
      );
    });

    it('a baixa feita às 21h30 fica no dia em que foi feita, não no dia seguinte', async () => {
      // 21h30 do dia 5 em Brasília já é dia 6 no relógio do servidor
      prismaMock.receivableInstallment.findMany.mockResolvedValue([
        receivableRow('2026-08-05T00:00:00.000Z', {
          status: 'PAID',
          paidDate: new Date('2026-08-06T00:30:00.000Z'),
        }),
      ]);
      prismaMock.payableInstallment.findMany.mockResolvedValue([
        payableRow('2026-08-05T00:00:00.000Z', {
          status: 'PAID',
          paidDate: new Date('2026-08-05T15:00:00.000Z'),
        }),
      ]);

      const result = await service.findAll({
        companyId: 'comp-1',
        dateType: 'paidDate',
        page: '1',
        limit: '10',
      });

      expect(result.data).toHaveLength(1);
      expect(result.data[0].date.toISOString()).toBe(
        '2026-08-05T00:00:00.000Z',
      );
      expect(result.data[0].transactions).toHaveLength(2);
    });

    it('should order groups by date even when a date exists only in payables', async () => {
      prismaMock.receivableInstallment.findMany.mockResolvedValue([
        receivableRow('2026-08-19T00:00:00.000Z'),
        receivableRow('2026-08-09T00:00:00.000Z'),
        receivableRow('2026-08-01T00:00:00.000Z'),
      ]);
      prismaMock.payableInstallment.findMany.mockResolvedValue([
        payableRow('2026-08-05T00:00:00.000Z'),
      ]);

      const result = await service.findAll({
        companyId: 'comp-1',
        dateType: 'dueDate',
        page: '1',
        limit: '10',
      });

      expect(result.data.map((group) => group.date.toISOString())).toEqual([
        '2026-08-19T00:00:00.000Z',
        '2026-08-09T00:00:00.000Z',
        '2026-08-05T00:00:00.000Z',
        '2026-08-01T00:00:00.000Z',
      ]);
    });

    it('should order groups ascending when sort is asc', async () => {
      prismaMock.receivableInstallment.findMany.mockResolvedValue([
        receivableRow('2026-08-01T00:00:00.000Z'),
        receivableRow('2026-08-19T00:00:00.000Z'),
      ]);
      prismaMock.payableInstallment.findMany.mockResolvedValue([
        payableRow('2026-08-05T00:00:00.000Z'),
      ]);

      const result = await service.findAll({
        companyId: 'comp-1',
        dateType: 'dueDate',
        sort: 'asc',
        page: '1',
        limit: '10',
      });

      expect(result.data.map((group) => group.date.toISOString())).toEqual([
        '2026-08-01T00:00:00.000Z',
        '2026-08-05T00:00:00.000Z',
        '2026-08-19T00:00:00.000Z',
      ]);
    });
  });

  describe('getReceivableDetails', () => {
    it('should return receivable if found', async () => {
      prismaMock.receivable.findUnique.mockResolvedValue({ id: 'rec-1' });
      const result = await service.getReceivableDetails('rec-1');
      expect(result).toEqual({
        id: 'rec-1',
        invoiceType: null,
        pendency: null,
      });
    });

    it('should throw NotFoundException if receivable not found', async () => {
      prismaMock.receivable.findUnique.mockResolvedValue(null);
      await expect(service.getReceivableDetails('rec-1')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('getPayableDetails', () => {
    it('should return payable if found', async () => {
      prismaMock.payable.findUnique.mockResolvedValue({ id: 'pay-1' });
      const result = await service.getPayableDetails('pay-1');
      expect(result).toEqual({ id: 'pay-1' });
    });

    it('should throw NotFoundException if payable not found', async () => {
      prismaMock.payable.findUnique.mockResolvedValue(null);
      await expect(service.getPayableDetails('pay-1')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('getOverdueAccountsLast7Days', () => {
    it('should return overdue accounts ordered by due date', async () => {
      const pastDate = new Date();
      pastDate.setDate(pastDate.getDate() - 1);
      prismaMock.receivableInstallment.findMany.mockResolvedValue([
        { dueDate: pastDate },
      ]);
      prismaMock.payableInstallment.findMany.mockResolvedValue([
        { dueDate: pastDate },
      ]);

      const result = await service.getOverdueAccountsLast7Days('comp-1');

      expect(prismaMock.receivableInstallment.findMany).toHaveBeenCalled();
      expect(result.hasOverdue).toBe(true);
      expect(result.count).toBe(2);
    });
  });
});
