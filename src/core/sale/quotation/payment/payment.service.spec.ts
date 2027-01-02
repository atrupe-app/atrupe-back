import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { PrismaService } from 'src/config/prisma/prisma.service';
import { PaymentService } from './payment.service';

const quotationId = 'quotation-uuid-3352';
const paymentConditionId = 'f9a23dd3-2e74-41ae-b84b-b57b99894f9f';

const createMockPrismaService = () => {
  const mock: any = {
    // A série do orçamento: por padrão, uma em que o faturamento é da série
    quotation: {
      findUnique: jest.fn().mockResolvedValue({
        companyId: 'company-uuid',
        series: { billing: 'ON_ORDER' },
      }),
    },
    quotationPayment: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    quotationInstallment: {
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    paymentCondition: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    commission: {
      delete: jest.fn(),
      create: jest.fn(),
    },
  };
  // $transaction executa o callback com o mesmo mock (pass-through)
  mock.$transaction = jest.fn((cb: (prisma: any) => Promise<any>) => cb(mock));
  return mock;
};

describe('PaymentService', () => {
  let service: PaymentService;
  let prisma: ReturnType<typeof createMockPrismaService>;

  beforeEach(async () => {
    jest.clearAllMocks();
    prisma = createMockPrismaService();

    const module: TestingModule = await Test.createTestingModule({
      providers: [PaymentService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    service = module.get<PaymentService>(PaymentService);

    prisma.quotationPayment.findUnique.mockResolvedValue({
      id: 'payment-1',
      quotationId,
      commissionId: null,
    });
    prisma.quotationPayment.update.mockResolvedValue({
      id: 'payment-1',
      commissionId: null,
    });
  });

  describe('updatePayment', () => {
    it('grava 0 quando o formulário limpa o desconto e manda null', async () => {
      // Campo numérico apagado devolve null, e as colunas são NOT NULL: sem a
      // conversão, o Prisma recusava e a tela só via "Internal server error".
      await service.updatePayment(quotationId, {
        discount: {
          discountType: 'PERCENT',
          discountValue: null,
          discountTotal: null,
        },
      });

      const { data } = prisma.quotationPayment.update.mock.calls[0][0];
      expect(data.discountValue).toBe(0);
      expect(data.discountTotal).toBe(0);
    });

    it('grava 0 quando a entrada vem com valores nulos', async () => {
      await service.updatePayment(quotationId, {
        hasDownPayment: true,
        downPayment: {
          amount: null,
          additionalFee: null,
          paymentConditionId,
        },
      });

      const { data } = prisma.quotationPayment.update.mock.calls[0][0];
      expect(data.downPayment).toBe(0);
      expect(data.downPaymentAdditionalFee).toBe(0);
    });

    it('recusa entrada com valor e sem data de vencimento', async () => {
      // Deixar passar gravava downPaymentDueDate nulo, e a venda so
      // quebrava na aprovacao, ao criar a parcela da entrada: ficava
      // aprovada, com O.S., e sem nenhum lancamento no financeiro.
      await expect(
        service.updatePayment(quotationId, {
          hasDownPayment: true,
          downPayment: { amount: 2500, paymentConditionId },
        }),
      ).rejects.toThrow('Informe a data de vencimento da entrada.');

      expect(prisma.quotationPayment.update).not.toHaveBeenCalled();
    });

    it('à vista integral: a lista vazia com a entrada cobrindo o total tira as parcelas', async () => {
      // Lista Lite 24/11, item 1: sem crédito livre, "Receber à vista" manda
      // a venda inteira na entrada e nenhuma parcela; a parcela antiga ficava
      await service.updatePayment(quotationId, {
        hasDownPayment: true,
        totalValue: 20000,
        downPayment: {
          amount: 20000,
          dueDate: '2026-11-25T12:00:00.000Z',
          paymentConditionId,
        },
        installments: [],
      });

      expect(prisma.quotationInstallment.deleteMany).toHaveBeenCalledWith({
        where: { quotationPaymentId: 'payment-1' },
      });
      const { data } = prisma.quotationPayment.update.mock.calls[0][0];
      expect(data.installmentQty).toBe(0);
    });

    it('a lista vazia sem a entrada cobrindo o total não mexe nas parcelas', async () => {
      await service.updatePayment(quotationId, {
        hasDownPayment: true,
        totalValue: 20000,
        downPayment: {
          amount: 5000,
          dueDate: '2026-11-25T12:00:00.000Z',
          paymentConditionId,
        },
        installments: [],
      });

      expect(prisma.quotationInstallment.deleteMany).not.toHaveBeenCalled();
    });

    it('aceita entrada zerada sem data de vencimento', async () => {
      await service.updatePayment(quotationId, {
        hasDownPayment: true,
        downPayment: { amount: 0, paymentConditionId },
      });

      expect(prisma.quotationPayment.update).toHaveBeenCalled();
    });

    it('traduz erro de chave estrangeira em mensagem legível', async () => {
      prisma.quotationPayment.update.mockRejectedValue(
        Object.assign(new Error('FK violation'), { code: 'P2003' }),
      );

      await expect(
        service.updatePayment(quotationId, { totalValue: 116373 }),
      ).rejects.toThrow(BadRequestException);
    });

    it('não engole a exceção de negócio lançada dentro da transação', async () => {
      prisma.quotationPayment.update.mockRejectedValue(
        new BadRequestException('Condição de pagamento inválida'),
      );

      await expect(
        service.updatePayment(quotationId, { totalValue: 116373 }),
      ).rejects.toThrow('Condição de pagamento inválida');
    });

    describe('dinheiro gravado é centavo inteiro (01/01/2027)', () => {
      const dueDate = (month: number) => `2027-0${month}-10T03:00:00.000Z`;
      const savedInstallments = () =>
        prisma.quotationInstallment.createMany.mock.calls[0][0].data as {
          value: number;
          additionalFee: number;
        }[];

      it('o desconto em % chega com fração e é gravado inteiro', async () => {
        // 7% de R$ 91,35: o desconto dá R$ 6,3945 e o total, R$ 84,9555
        await service.updatePayment(quotationId, {
          totalValue: 8495.55,
          finalValue: 8495.55,
          discount: {
            discountType: 'PERCENT',
            discountValue: 7,
            discountTotal: 639.45,
          },
        });

        const { data } = prisma.quotationPayment.update.mock.calls[0][0];
        expect(data.totalValue).toBe(8496);
        expect(data.finalValue).toBe(8496);
        expect(data.discountTotal).toBe(639);
        // O percentual fica como foi digitado
        expect(data.discountValue).toBe(7);
      });

      it('a comissão em % é gravada inteira, com o percentual como veio', async () => {
        prisma.commission.create.mockResolvedValue({ id: 'commission-1' });
        await service.updatePayment(quotationId, {
          commission: {
            type: 'SUB',
            supplier: { label: 'Agência', value: 'supplier-1' },
            transferMethod: 'SINGLE',
            commissionType: 'PERCENT',
            commissionValue: 3.5,
            // 3,5% de R$ 84,9555
            totalCommission: 297.34425,
          },
        });

        const { data } = prisma.commission.create.mock.calls[0][0];
        expect(data.totalCommission).toBe(297);
        expect(data.commissionValue).toBe(3.5);
      });

      it('R$ 100,00 em 3 vezes: parcelas inteiras, a diferença na última', async () => {
        await service.updatePayment(quotationId, {
          paymentConditionId,
          totalValue: 10000,
          installments: [1, 2, 3].map((month) => ({
            dueDate: dueDate(month),
            amount: 10000 / 3,
            additionalFee: 0,
          })),
        });

        expect(savedInstallments().map((row) => row.value)).toEqual([
          3333, 3333, 3334,
        ]);
      });

      it('a venda por m² com fração fecha no total arredondado', async () => {
        // 3 × R$ 91,354437 = R$ 274,063311
        await service.updatePayment(quotationId, {
          paymentConditionId,
          totalValue: 27406.3311,
          installments: [1, 2, 3].map((month) => ({
            dueDate: dueDate(month),
            amount: 9135.4437,
            additionalFee: 12.4,
          })),
        });

        const rows = savedInstallments();
        expect(rows.map((row) => row.value)).toEqual([9135, 9135, 9136]);
        expect(rows.map((row) => row.additionalFee)).toEqual([12, 12, 12]);
        const { data } = prisma.quotationPayment.update.mock.calls[0][0];
        expect(data.totalValue).toBe(27406);
      });

      it('a entrada e o acréscimo dela são gravados inteiros', async () => {
        await service.updatePayment(quotationId, {
          hasDownPayment: true,
          totalValue: 27406.3311,
          downPayment: {
            amount: 9135.4437,
            additionalFee: 45.6772,
            dueDate: dueDate(1),
            paymentConditionId,
          },
        });

        const { data } = prisma.quotationPayment.update.mock.calls[0][0];
        expect(data.downPayment).toBe(9135);
        expect(data.downPaymentAdditionalFee).toBe(46);
      });

      it('à vista integral: a entrada de R$ 91,35 cobre a venda de R$ 91,354437', async () => {
        // A tela mostra R$ 91,35 e é esse o valor digitado na entrada: com a
        // fração, a entrada "não cobria" o total e a parcela antiga ficava
        await service.updatePayment(quotationId, {
          hasDownPayment: true,
          totalValue: 9135.4437,
          downPayment: {
            amount: 9135,
            dueDate: dueDate(1),
            paymentConditionId,
          },
          installments: [],
        });

        expect(prisma.quotationInstallment.deleteMany).toHaveBeenCalledWith({
          where: { quotationPaymentId: 'payment-1' },
        });
        const { data } = prisma.quotationPayment.update.mock.calls[0][0];
        expect(data.installmentQty).toBe(0);
        expect(data.totalValue).toBe(9135);
      });
    });

    describe('faturamento definido pelo vendedor (Maicol, 01/12/2026)', () => {
      const billingSaved = () =>
        prisma.quotationPayment.update.mock.calls.at(-1)[0].data.billing;

      it('na série comum, o faturamento que a tela manda é ignorado', async () => {
        await service.updatePayment(quotationId, {
          billing: 'ON_DELIVERY',
        } as any);
        expect(billingSaved()).toBeUndefined();
      });

      it('na série em que o vendedor define, grava a escolha', async () => {
        prisma.quotation.findUnique.mockResolvedValue({
          companyId: 'company-uuid',
          series: { billing: 'SELLER_CHOICE' },
        });
        await service.updatePayment(quotationId, {
          billing: 'ON_DELIVERY',
        } as any);
        expect(billingSaved()).toBe('ON_DELIVERY');
      });

      it('só aceita no pedido ou na entrega', async () => {
        prisma.quotation.findUnique.mockResolvedValue({
          companyId: 'company-uuid',
          series: { billing: 'SELLER_CHOICE' },
        });
        await service.updatePayment(quotationId, {
          billing: 'NO_INVOICE',
        } as any);
        expect(billingSaved()).toBeUndefined();
      });
    });
  });
});
