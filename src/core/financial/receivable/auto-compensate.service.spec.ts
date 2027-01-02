import { BadRequestException, ConflictException } from '@nestjs/common';
import { AutoCompensateService } from './auto-compensate.service';
import { FEE_SUPPLIER_REQUIRED } from './card-fee';

jest.mock('src/core/sale/quotation/payment-hold', () => ({
  releaseHeldSales: jest.fn().mockResolvedValue(undefined),
}));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { releaseHeldSales } = require('src/core/sale/quotation/payment-hold');

/**
 * "Compensar sozinho na data" (Maicol, 01/01/2027): na data de cada parcela,
 * a provisionada vira paga sozinha, com a taxa cadastrada na forma de
 * pagamento lançada como despesa. Só na regra da conta que tem a opção
 * ligada, e do dia em que foi ligada em diante.
 */
describe('Compensar sozinho na data', () => {
  // 02/02/2027, 03h35 de Brasília: a hora em que a rotina roda
  const NOW = new Date('2027-02-02T06:35:00Z');

  const rule = {
    bankAccountId: 'conta-banco',
    paymentConditionId: 'cond-cartao',
    autoCompensateSince: new Date('2027-01-01T15:00:00Z'),
    bankAccount: { name: 'Banco Sicredi', companyId: 'emp-a' },
  };

  const installment = (over: Record<string, unknown> = {}) => ({
    id: 'parcela-2',
    installmentNumber: 2,
    amount: 25000,
    additionalFee: 0,
    paidAmount: 25000,
    dueDate: new Date('2027-02-01T00:00:00Z'),
    provisionDate: new Date('2027-01-01T15:10:00Z'),
    receivableId: 'titulo-1',
    paymentConditionId: 'cond-cartao',
    receivable: {
      description: 'Venda 120',
      companyId: 'emp-a',
      installmentQty: 4,
      quotationId: null,
    },
    paymentCondition: {
      name: 'Cartão de Crédito',
      costType: 'PERCENT',
      feeSupplierId: 'cielo',
      installments: [
        { installment: 1, operatorFeeRate: 2 },
        { installment: 4, operatorFeeRate: 6 },
      ],
    },
    ...over,
  });

  const build = () => {
    const tx = {
      supplier: { findFirst: jest.fn().mockResolvedValue({ id: 'cielo' }) },
      subCategory: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'sc-cartao',
            description: 'Tarifa de Cartão de Crédito',
            natureId: 'n-fin',
          },
        ]),
      },
      bankAccount: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ cashControl: false, kind: 'BANK' }),
      },
      receivableInstallment: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockResolvedValue({}),
      },
      transaction: { create: jest.fn().mockResolvedValue({ id: 'lanc-1' }) },
      cashRegister: {
        findFirst: jest.fn().mockResolvedValue(null),
        update: jest.fn(),
      },
      payable: { create: jest.fn().mockResolvedValue({ id: 'taxa-1' }) },
      payableInstallment: {
        create: jest.fn().mockResolvedValue({ id: 'taxa-parcela-1' }),
      },
    };
    const prisma = {
      bankAccountCashControl: { findMany: jest.fn().mockResolvedValue([rule]) },
      receivableInstallment: {
        findMany: jest.fn().mockResolvedValue([{ id: 'parcela-2' }]),
        findFirst: jest.fn().mockResolvedValue(installment()),
      },
      receivable: {
        findUnique: jest.fn().mockResolvedValue({ notes: null }),
        update: jest.fn().mockResolvedValue({}),
      },
      receivableHistory: {
        findMany: jest.fn().mockResolvedValue([
          { createdBy: 'user-9', metadata: { installmentNumber: 1 } },
          { createdBy: 'user-7', metadata: { installmentNumber: 2 } },
        ]),
      },
      pendingSale: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn(async (callback: any) => callback(tx)),
    };
    const receivables = {
      updateReceivableStatus: jest.fn().mockResolvedValue(undefined),
    };
    const history = {
      createReceivableHistory: jest.fn().mockResolvedValue(null),
    };
    const planControl = { hasFeature: jest.fn().mockResolvedValue(true) };
    const betaChannel = {
      assertChannel: jest.fn().mockResolvedValue(undefined),
    };
    const service = new AutoCompensateService(
      prisma as any,
      receivables as any,
      history as any,
      planControl as any,
      {} as any,
      betaChannel as any,
    );
    return {
      service,
      prisma,
      tx,
      receivables,
      history,
      planControl,
      betaChannel,
    };
  };

  beforeEach(() => jest.clearAllMocks());

  it('só olha as regras com a opção ligada, que provisionam, em caixa ou banco ativos', async () => {
    const { service, prisma } = build();
    await service.run(NOW);
    expect(prisma.bankAccountCashControl.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          autoCompensate: true,
          acceptIncomes: true,
          incomeType: 'PROVISION',
          bankAccount: { isActive: true, kind: { in: ['BANK', 'CASH'] } },
        },
      }),
    );
  });

  it('procura as provisionadas da conta e da forma que vencem até hoje (o dia de Brasília)', async () => {
    const { service, prisma } = build();
    await service.run(NOW);
    const where = prisma.receivableInstallment.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      status: 'PROVISIONED',
      bankAccountId: 'conta-banco',
      paymentConditionId: 'cond-cartao',
    });
    // Até o fim de 02/02 em Brasília; o vencimento de 03/02 (meia-noite
    // UTC, 21h do dia 02 em Brasília) fica de fora
    expect(where.dueDate.lte).toEqual(new Date('2027-02-03T02:59:59.999Z'));
    expect(where.dueDate.not).toEqual(new Date('2027-02-03T00:00:00.000Z'));
  });

  it('a parcela vira paga no dia do vencimento, o valor cheio entra na conta e a taxa sai como despesa', async () => {
    const { service, tx, planControl } = build();
    const result = await service.run(NOW);
    expect(result).toEqual({ compensated: 1, skipped: 0 });
    expect(planControl.hasFeature).toHaveBeenCalledWith(
      'emp-a',
      'payment_difference',
    );

    const day = new Date('2027-02-01T12:00:00Z');
    // Só a parcela ainda provisionada é tocada
    expect(tx.receivableInstallment.updateMany).toHaveBeenCalledWith({
      where: { id: 'parcela-2', status: 'PROVISIONED' },
      data: { status: 'PAID', paidDate: day, paidAmount: 25000 },
    });
    const [income, fee] = tx.transaction.create.mock.calls.map(
      (call) => call[0].data,
    );
    expect(income).toMatchObject({
      type: 'INCOME',
      amount: 25000,
      description: 'Recebimento da parcela 2 - Venda 120',
      transactionDate: day,
      operationDate: day,
      bankAccountId: 'conta-banco',
      cashRegisterId: null,
      retroactive: false,
    });
    expect(tx.receivableInstallment.update).toHaveBeenCalledWith({
      where: { id: 'parcela-2' },
      data: { transactionId: 'lanc-1' },
    });
    // 6% de R$ 250,00 (título em 4 parcelas): R$ 15,00 de taxa
    expect(tx.payable.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        description: 'Taxa Cartão de Crédito - Venda 120',
        fromInstallmentId: 'parcela-2',
        supplierId: 'cielo',
        totalAmount: 1500,
        status: 'PAID',
      }),
    });
    expect(fee).toMatchObject({ type: 'OUTCOME', amount: 1500 });
  });

  it('depois de compensar: acerta a situação do título, libera a venda presa e explica nas observações e no histórico', async () => {
    const { service, prisma, receivables, history } = build();
    await service.run(NOW);
    expect(receivables.updateReceivableStatus).toHaveBeenCalledWith('titulo-1');
    expect(releaseHeldSales).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      ['parcela-2'],
    );
    const notes = prisma.receivable.update.mock.calls[0][0].data.notes;
    expect(notes).toContain(
      'Parcela 2 compensada sozinha em 01/02/2027: R$\u00a0250,00 na conta Banco Sicredi. A taxa da operadora (R$\u00a015,00) saiu como despesa.',
    );
    // O histórico fica em nome de quem deu a baixa daquela parcela, com o
    // autor "Sistema"
    expect(history.createReceivableHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        receivableId: 'titulo-1',
        action: 'COMPENSATE',
        description: 'Parcela 2 compensada sozinha na data',
        createdBy: 'user-7',
        createdByName: 'Sistema',
        metadata: expect.objectContaining({
          installmentNumber: 2,
          bankAccountName: 'Banco Sicredi',
          paidAmount: 25000,
          fee: 1500,
        }),
      }),
    );
  });

  it('forma sem taxa cadastrada: compensa pelo valor cheio, sem despesa', async () => {
    const { service, prisma, tx } = build();
    prisma.receivableInstallment.findFirst.mockResolvedValue(
      installment({
        paymentCondition: {
          name: 'Pix',
          costType: 'PERCENT',
          feeSupplierId: null,
          installments: [],
        },
      }),
    );
    expect(await service.run(NOW)).toEqual({ compensated: 1, skipped: 0 });
    expect(tx.transaction.create).toHaveBeenCalledTimes(1);
    expect(tx.payable.create).not.toHaveBeenCalled();
    expect(tx.supplier.findFirst).not.toHaveBeenCalled();
  });

  it('plano sem o recurso de lançar a taxa: compensa pelo valor cheio', async () => {
    const { service, tx, planControl } = build();
    planControl.hasFeature.mockResolvedValue(false);
    expect(await service.run(NOW)).toEqual({ compensated: 1, skipped: 0 });
    expect(tx.payable.create).not.toHaveBeenCalled();
  });

  it('na conta com caixa do dia aberto, o recebimento e a taxa entram no caixa', async () => {
    const { service, tx } = build();
    tx.bankAccount.findUnique.mockResolvedValue({
      cashControl: true,
      kind: 'BANK',
    });
    tx.cashRegister.findFirst.mockResolvedValue({
      id: 'caixa-9',
      status: 'OPEN',
      openingDate: new Date('2027-02-01T12:00:00Z'),
    });
    await service.run(NOW);
    expect(tx.transaction.create.mock.calls[0][0].data.cashRegisterId).toBe(
      'caixa-9',
    );
    expect(tx.cashRegister.update).toHaveBeenCalledWith({
      where: { id: 'caixa-9' },
      data: { totalIncomes: { increment: 25000 } },
    });
    expect(tx.cashRegister.update).toHaveBeenCalledWith({
      where: { id: 'caixa-9' },
      data: { totalOutcomes: { increment: 1500 } },
    });
  });

  it('provisionada depois do vencimento: fica paga no dia em que foi provisionada', async () => {
    const { service, prisma, tx } = build();
    prisma.receivableInstallment.findFirst.mockResolvedValue(
      installment({
        dueDate: new Date('2027-01-20T00:00:00Z'),
        // 01/02 às 21h30 de Brasília: o dia de Brasília, não o dia UTC
        provisionDate: new Date('2027-02-02T00:30:00Z'),
      }),
    );
    await service.run(NOW);
    expect(
      tx.receivableInstallment.updateMany.mock.calls[0][0].data.paidDate,
    ).toEqual(new Date('2027-02-01T12:00:00Z'));
  });

  it('a que já tinha vencido antes de a opção ser ligada fica esperando o Compensar', async () => {
    const { service, prisma } = build();
    prisma.receivableInstallment.findFirst.mockResolvedValue(
      installment({
        dueDate: new Date('2026-12-20T00:00:00Z'),
        provisionDate: new Date('2026-12-05T13:00:00Z'),
      }),
    );
    expect(await service.run(NOW)).toEqual({ compensated: 0, skipped: 0 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.receivable.update).not.toHaveBeenCalled();
  });

  it('a que vence no dia em que a opção foi ligada já compensa', async () => {
    const { service, prisma } = build();
    prisma.receivableInstallment.findFirst.mockResolvedValue(
      installment({
        dueDate: new Date('2027-01-01T00:00:00Z'),
        provisionDate: new Date('2026-12-05T13:00:00Z'),
      }),
    );
    expect(await service.run(NOW)).toEqual({ compensated: 1, skipped: 0 });
  });

  it('a opção ligada às 22h vale pelo dia de Brasília: a parcela daquele dia entra', async () => {
    // Ligada em 10/01 às 22h30 de Brasília (11/01 01h30 UTC); a parcela é
    // de 10/01
    const { service, prisma } = build();
    prisma.bankAccountCashControl.findMany.mockResolvedValue([
      { ...rule, autoCompensateSince: new Date('2027-01-11T01:30:00Z') },
    ]);
    prisma.receivableInstallment.findFirst.mockResolvedValue(
      installment({
        dueDate: new Date('2027-01-10T00:00:00Z'),
        provisionDate: new Date('2027-01-05T13:00:00Z'),
      }),
    );
    expect(await service.run(NOW)).toEqual({ compensated: 1, skipped: 0 });
  });

  describe('a linha da taxa: em quantas vezes o cartão foi passado', () => {
    // Venda de R$ 250,00 cobrada no balcão: uma parcela por parte recebida
    const counterSale = (parts: unknown) => {
      const built = build();
      built.prisma.receivableInstallment.findFirst.mockResolvedValue(
        installment({
          receivable: {
            description: 'Venda 300',
            companyId: 'emp-a',
            installmentQty: 1,
            quotationId: 'orc-300',
          },
        }),
      );
      built.prisma.pendingSale.findUnique.mockResolvedValue(
        parts === undefined ? null : { parts },
      );
      return built;
    };
    const feeOf = (tx: { payable: { create: jest.Mock } }) =>
      tx.payable.create.mock.calls[0][0].data.totalAmount;

    it('no título do financeiro, o número de parcelas do título', async () => {
      const { service, prisma, tx } = build();
      await service.run(NOW);
      // Sem venda ligada, a venda do balcão nem é consultada
      expect(prisma.pendingSale.findUnique).not.toHaveBeenCalled();
      expect(feeOf(tx)).toBe(1500); // 6% (4x)
    });

    it('na venda do balcão passada em 4 vezes, a linha de 4x, e não a do número de partes', async () => {
      const { service, prisma, tx } = counterSale([
        { method: 'PIX', paymentConditionId: 'cond-pix', amount: 10000 },
        {
          method: 'CARD',
          paymentConditionId: 'cond-cartao',
          amount: 25000,
          installments: 4,
        },
      ]);
      await service.run(NOW);
      expect(prisma.pendingSale.findUnique).toHaveBeenCalledWith({
        where: { quotationId: 'orc-300' },
        select: { parts: true },
      });
      expect(feeOf(tx)).toBe(1500); // 6% (4x), com o título em 1 parcela
    });

    it('na venda do balcão passada à vista, a linha de 1x', async () => {
      const { service, tx } = counterSale([
        { method: 'CARD', paymentConditionId: 'cond-cartao', amount: 25000 },
      ]);
      await service.run(NOW);
      expect(feeOf(tx)).toBe(500); // 2% (1x)
    });

    it('venda sem a parte desta parcela (faturada no pedido): o número de parcelas do título', async () => {
      const { service, tx } = counterSale([
        { method: 'PIX', paymentConditionId: 'cond-pix', amount: 25000 },
      ]);
      await service.run(NOW);
      expect(feeOf(tx)).toBe(500); // 2%: o título tem 1 parcela
      const other = counterSale(undefined);
      await other.service.run(NOW);
      expect(feeOf(other.tx)).toBe(500);
    });

    // 02/01/2027: o cartão parcelado do balcão entra em uma parcela por mês,
    // e a venda com mais de uma forma tem mais parcelas do que o cartão teve
    describe('cartão parcelado no balcão', () => {
      const rates = [
        { installment: 1, operatorFeeRate: 2 },
        { installment: 2, operatorFeeRate: 3 },
        { installment: 3, operatorFeeRate: 4 },
        { installment: 4, operatorFeeRate: 6 },
        { installment: 5, operatorFeeRate: 8 },
      ];
      const split = (
        over: Record<string, unknown>,
        installmentQty: number,
        parts: unknown,
      ) => {
        const built = build();
        built.prisma.receivableInstallment.findFirst.mockResolvedValue(
          installment({
            ...over,
            receivable: {
              description: 'Venda 300',
              companyId: 'emp-a',
              installmentQty,
              quotationId: 'orc-300',
            },
            paymentCondition: {
              name: 'Cartão de Crédito',
              costType: 'PERCENT',
              feeSupplierId: 'cielo',
              installments: rates,
            },
          }),
        );
        built.prisma.pendingSale.findUnique.mockResolvedValue({ parts });
        return built;
      };

      it('dinheiro mais cartão em 4x: a linha de 4x, e não a das 5 parcelas do título', async () => {
        const { service, tx } = split({}, 5, [
          { method: 'CASH', paymentConditionId: 'cond-din', amount: 40000 },
          {
            method: 'CARD',
            paymentConditionId: 'cond-cartao',
            amount: 100000,
            installments: 4,
            provisioned: true,
          },
        ]);
        await service.run(NOW);
        expect(feeOf(tx)).toBe(1500); // 6% (4x) de R$ 250,00
      });

      it('a última parcela da divisão que não fecha também acha a parte', async () => {
        const { service, tx } = split({ amount: 3334, paidAmount: 3334 }, 4, [
          { method: 'PIX', paymentConditionId: 'cond-pix', amount: 5000 },
          {
            method: 'CARD',
            paymentConditionId: 'cond-cartao',
            amount: 10000,
            installments: 3,
            provisioned: true,
          },
        ]);
        await service.run(NOW);
        expect(feeOf(tx)).toBe(133); // 4% (3x) de R$ 33,34
      });
    });
  });

  it('quem compensou antes ganha: a parcela que já não está provisionada não recebe outro lançamento', async () => {
    const { service, prisma, tx, receivables } = build();
    tx.receivableInstallment.updateMany.mockResolvedValue({ count: 0 });
    expect(await service.run(NOW)).toEqual({ compensated: 0, skipped: 0 });
    expect(tx.transaction.create).not.toHaveBeenCalled();
    expect(tx.payable.create).not.toHaveBeenCalled();
    expect(receivables.updateReceivableStatus).not.toHaveBeenCalled();
    expect(prisma.receivable.update).not.toHaveBeenCalled();

    // E a que sumiu entre a lista e a leitura
    prisma.receivableInstallment.findFirst.mockResolvedValue(null);
    expect(await service.run(NOW)).toEqual({ compensated: 0, skipped: 0 });
  });

  it('forma com taxa e sem o fornecedor dela: a parcela fica provisionada e o motivo vai para as observações, uma vez só', async () => {
    const { service, prisma, tx } = build();
    prisma.receivableInstallment.findFirst.mockResolvedValue(
      installment({
        paymentCondition: {
          name: 'Cartão de Crédito',
          costType: 'PERCENT',
          feeSupplierId: null,
          installments: [{ installment: 1, operatorFeeRate: 6 }],
        },
      }),
    );
    expect(await service.run(NOW)).toEqual({ compensated: 0, skipped: 1 });
    expect(tx.receivableInstallment.updateMany).not.toHaveBeenCalled();
    expect(tx.transaction.create).not.toHaveBeenCalled();
    const notes = prisma.receivable.update.mock.calls[0][0].data.notes;
    expect(notes).toContain('Parcela 2 não foi compensada sozinha');
    expect(notes).toContain(
      'não tem o fornecedor que fica com a taxa (a operadora)',
    );

    // Na madrugada seguinte a nota já está lá: não se repete
    prisma.receivable.update.mockClear();
    prisma.receivable.findUnique.mockResolvedValue({ notes });
    expect(await service.run(NOW)).toEqual({ compensated: 0, skipped: 1 });
    expect(prisma.receivable.update).not.toHaveBeenCalled();
  });

  it('a recusa do lançamento da taxa não deixa nada pela metade', async () => {
    const { service, tx } = build();
    tx.supplier.findFirst.mockResolvedValue(null);
    expect(await service.run(NOW)).toEqual({ compensated: 0, skipped: 1 });
    // A taxa é conferida antes de a parcela mudar
    expect(tx.receivableInstallment.updateMany).not.toHaveBeenCalled();
    expect(tx.transaction.create).not.toHaveBeenCalled();
  });

  it('taxa em R$ maior ou igual à parcela: não compensa sozinha', async () => {
    const { service, prisma } = build();
    prisma.receivableInstallment.findFirst.mockResolvedValue(
      installment({
        amount: 300,
        paidAmount: 300,
        paymentCondition: {
          name: 'Boleto',
          costType: 'VALUE',
          feeSupplierId: 'banco',
          installments: [{ installment: 1, operatorFeeRate: 350 }],
        },
      }),
    );
    expect(await service.run(NOW)).toEqual({ compensated: 0, skipped: 1 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.receivable.update.mock.calls[0][0].data.notes).toContain(
      'a taxa cadastrada na forma de pagamento Boleto é maior ou igual ao valor da parcela',
    );
  });

  it('a conta gravada com fração de centavo compensa em centavos inteiros', async () => {
    const { service, prisma, tx } = build();
    prisma.receivableInstallment.findFirst.mockResolvedValue(
      installment({ amount: 9135.4437, paidAmount: 9135.4437 }),
    );
    await service.run(NOW);
    expect(
      tx.receivableInstallment.updateMany.mock.calls[0][0].data.paidAmount,
    ).toBe(9135);
    expect(tx.transaction.create.mock.calls[0][0].data.amount).toBe(9135);
    // 6% de R$ 91,35 = R$ 5,481 → R$ 5,48
    expect(tx.payable.create.mock.calls[0][0].data.totalAmount).toBe(548);
  });

  it('uma parcela com erro não segura as outras', async () => {
    const { service, prisma } = build();
    prisma.receivableInstallment.findMany.mockResolvedValue([
      { id: 'parcela-1' },
      { id: 'parcela-2' },
    ]);
    prisma.receivableInstallment.findFirst
      .mockRejectedValueOnce(new Error('banco fora do ar'))
      .mockResolvedValueOnce(installment());
    expect(await service.run(NOW)).toEqual({ compensated: 1, skipped: 1 });
  });

  it('o registro depois da compensação falhar não desfaz nem derruba a rotina', async () => {
    const { service, receivables } = build();
    receivables.updateReceivableStatus.mockRejectedValue(new Error('x'));
    expect(await service.run(NOW)).toEqual({ compensated: 1, skipped: 0 });
  });

  it('sem histórico de baixa no título, compensa sem linha no histórico', async () => {
    const { service, prisma, history } = build();
    prisma.receivableHistory.findMany.mockResolvedValue([]);
    expect(await service.run(NOW)).toEqual({ compensated: 1, skipped: 0 });
    expect(history.createReceivableHistory).not.toHaveBeenCalled();
  });

  describe('o beta e a produção no mesmo banco: cada API cuida das suas empresas', () => {
    const ruleOf = (bankAccountId: string, companyId: string) => ({
      ...rule,
      bankAccountId,
      bankAccount: { name: 'Banco Sicredi', companyId },
    });

    it('a empresa da outra API fica de fora, e a desta compensa', async () => {
      const { service, prisma, tx, betaChannel } = build();
      prisma.bankAccountCashControl.findMany.mockResolvedValue([
        ruleOf('conta-de-la', 'emp-de-la'),
        ruleOf('conta-banco', 'emp-a'),
      ]);
      betaChannel.assertChannel.mockImplementation(async (id: string) => {
        if (id === 'emp-de-la') {
          throw new ConflictException({ code: 'WRONG_CHANNEL_STABLE' });
        }
      });
      expect(await service.run(NOW)).toEqual({ compensated: 1, skipped: 0 });
      expect(prisma.receivableInstallment.findMany).toHaveBeenCalledTimes(1);
      expect(
        prisma.receivableInstallment.findMany.mock.calls[0][0].where
          .bankAccountId,
      ).toBe('conta-banco');
      expect(tx.transaction.create.mock.calls[0][0].data.bankAccountId).toBe(
        'conta-banco',
      );
      // Não é pendência: nada se escreve no título da empresa da outra API
      expect(prisma.receivable.update).toHaveBeenCalledTimes(1);
    });

    it('a empresa sai da conta da regra, lida junto com ela', async () => {
      const { service, prisma, betaChannel } = build();
      await service.run(NOW);
      expect(
        prisma.bankAccountCashControl.findMany.mock.calls[0][0].select
          .bankAccount,
      ).toEqual({ select: { name: true, companyId: true } });
      expect(betaChannel.assertChannel).toHaveBeenCalledWith('emp-a');
    });

    it('sem conseguir ler a lista do beta, nada é compensado e o erro aparece', async () => {
      const { service, prisma, betaChannel } = build();
      betaChannel.assertChannel.mockRejectedValue(
        new Error('banco fora do ar'),
      );
      await expect(service.run(NOW)).rejects.toThrow('banco fora do ar');
      expect(prisma.receivableInstallment.findMany).not.toHaveBeenCalled();
    });
  });

  it('a rotina da madrugada nunca derruba o servidor', async () => {
    const { service, prisma } = build();
    prisma.bankAccountCashControl.findMany.mockRejectedValue(
      new Error('banco fora do ar'),
    );
    await expect(service.handleCron()).resolves.toBeUndefined();
  });

  it('a mensagem de regra do servidor vira o motivo da nota', async () => {
    const { service, prisma, tx } = build();
    tx.supplier.findFirst.mockRejectedValue(
      new BadRequestException(FEE_SUPPLIER_REQUIRED),
    );
    expect(await service.run(NOW)).toEqual({ compensated: 0, skipped: 1 });
    expect(prisma.receivable.update.mock.calls[0][0].data.notes).toContain(
      'Cadastre o fornecedor na forma de pagamento',
    );
  });
});
