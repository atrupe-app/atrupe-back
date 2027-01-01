import { Logger } from '@nestjs/common';
import { ConciliationService } from './conciliation.service';
import { PayableService } from '../payable/payable.service';
import { ReceivableService } from '../receivable/receivable.service';
import { FinancialHistoryService } from '../history/history.service';

/**
 * A conciliação realiza a parcela provisionada que o extrato confirmou
 * (CX-6.4). Até 01/01/2027 ela parava aí: o título seguia Pendente mesmo com
 * a última parcela paga, e o histórico do título não mostrava quem
 * compensou.
 */
describe('ConciliationService: depois de realizar a parcela provisionada (01/01/2027)', () => {
  const actor = { id: 'u1', name: 'Ana' };
  const compensated = new Date('2027-01-10T12:00:00Z');
  const line = (overrides: Record<string, unknown> = {}) => ({
    id: 'l1',
    companyId: 'c1',
    bankAccountId: 'acc-a',
    importId: 'imp-1',
    date: new Date('2027-01-10T00:00:00Z'),
    amount: 10000,
    memo: 'PIX RECEBIDO',
    status: 'SUGGESTED',
    transactionId: null,
    receivableInstallmentId: null,
    payableInstallmentId: null,
    ...overrides,
  });
  // A parcela provisionada que aparece para casar à mão
  const candidate = (id: string) => ({
    id,
    amount: 10000,
    paidAmount: 10000,
    provisionDate: new Date('2027-01-08T15:00:00Z'),
    dueDate: new Date('2027-01-10T03:00:00Z'),
    receivable: { description: 'Venda', client: null },
    payable: { description: 'Compra', supplier: null },
  });

  const build = (
    statement: any,
    options: {
      receivables?: any[];
      payables?: any[];
      transactions?: any[];
      statusFails?: boolean;
    } = {},
  ) => {
    const installment = {
      id: 'i1',
      amount: 10000,
      paidAmount: 10000,
      installmentNumber: 2,
      receivable: { description: 'Venda' },
      payable: { description: 'Compra' },
    };
    // Como a parcela fica depois de realizada
    const realized = {
      receivableId: 'titulo-r',
      payableId: 'titulo-p',
      installmentNumber: 2,
      amount: 10000,
      paidAmount: 10000,
      paidDate: compensated,
      bankAccount: { name: 'Conta corrente' },
    };
    const installments = (provisioned: any[] = []) => ({
      findFirst: jest.fn().mockResolvedValue(installment),
      // As provisionadas da conta; a liberação de venda pendente não acha nada
      findMany: jest.fn(({ where }) =>
        Promise.resolve(where?.status === 'PROVISIONED' ? provisioned : []),
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue(installment),
      findUnique: jest.fn().mockResolvedValue(realized),
      update: jest.fn().mockResolvedValue({}),
    });
    const prisma: any = {
      creditCardInvoice: { findFirst: jest.fn().mockResolvedValue(null) },
      bankAccount: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ cashControl: false, kind: 'BANK' }),
      },
      bankStatementLine: {
        findFirst: jest.fn().mockResolvedValue(statement),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockResolvedValue({}),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          ...statement,
          status: 'MATCHED',
          transactionId: 'lanc-1',
        }),
      },
      transaction: {
        create: jest.fn().mockResolvedValue({ id: 'lanc-1' }),
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue(options.transactions ?? []),
      },
      receivableInstallment: installments(options.receivables),
      payableInstallment: installments(options.payables),
      receivableHistory: { create: jest.fn().mockResolvedValue({}) },
      payableHistory: { create: jest.fn().mockResolvedValue({}) },
    };
    prisma.$transaction = jest.fn((run) => run(prisma));
    const receivables = {
      updateReceivableStatus: options.statusFails
        ? jest.fn().mockRejectedValue(new Error('o banco caiu'))
        : jest.fn().mockResolvedValue(undefined),
    };
    const payables = {
      updatePayableStatus: jest.fn().mockResolvedValue(undefined),
    };
    const history = new FinancialHistoryService(prisma);
    const moduleRef: any = {
      get: jest.fn((token) =>
        token === ReceivableService
          ? receivables
          : token === PayableService
            ? payables
            : token === FinancialHistoryService
              ? history
              : undefined,
      ),
    };
    const service = new ConciliationService(prisma, {} as any, moduleRef);
    return { service, prisma, receivables, payables };
  };

  const historyOf = (title: Record<string, string>) => ({
    data: {
      ...title,
      action: 'COMPENSATE',
      description: 'Parcela 2 compensada pela conciliação',
      changes: null,
      metadata: {
        installmentNumber: 2,
        bankAccountName: 'Conta corrente',
        paidAmount: 10000,
        paidDate: compensated,
        conciliation: true,
      },
      createdBy: 'u1',
      createdByName: 'Ana',
    },
  });

  describe('confirmar a sugestão', () => {
    it('recebimento: o título é conferido de novo e o histórico guarda quem conciliou', async () => {
      const { service, prisma, receivables, payables } = build(
        line({ receivableInstallmentId: 'i1' }),
      );

      const view = await service.confirm('c1', 'l1', actor);

      expect(view).toMatchObject({ id: 'l1', status: 'MATCHED' });
      // A parcela foi realizada uma vez, enquanto estava provisionada
      expect(prisma.receivableInstallment.updateMany).toHaveBeenCalledWith({
        where: { id: 'i1', status: 'PROVISIONED' },
        data: { status: 'PAID', paidDate: compensated },
      });
      expect(prisma.transaction.create).toHaveBeenCalledTimes(1);
      // O que faltava: o título passa a Pago se esta era a última parcela
      expect(receivables.updateReceivableStatus).toHaveBeenCalledWith(
        'titulo-r',
      );
      expect(prisma.receivableHistory.create).toHaveBeenCalledWith(
        historyOf({ receivableId: 'titulo-r' }),
      );
      expect(payables.updatePayableStatus).not.toHaveBeenCalled();
      expect(prisma.payableHistory.create).not.toHaveBeenCalled();
    });

    it('pagamento: o mesmo, no título a pagar', async () => {
      const { service, prisma, receivables, payables } = build(
        line({ amount: -10000, payableInstallmentId: 'i1' }),
      );

      await service.confirm('c1', 'l1', actor);

      expect(payables.updatePayableStatus).toHaveBeenCalledWith('titulo-p');
      expect(prisma.payableHistory.create).toHaveBeenCalledWith(
        historyOf({ payableId: 'titulo-p' }),
      );
      expect(receivables.updateReceivableStatus).not.toHaveBeenCalled();
      expect(prisma.receivableHistory.create).not.toHaveBeenCalled();
    });

    it('a sugestão de um lançamento já realizado não mexe em título nenhum', async () => {
      const { service, prisma, receivables, payables } = build(
        line({ transactionId: 'lanc-antigo' }),
      );

      await service.confirm('c1', 'l1', actor);

      expect(prisma.transaction.create).not.toHaveBeenCalled();
      expect(receivables.updateReceivableStatus).not.toHaveBeenCalled();
      expect(payables.updatePayableStatus).not.toHaveBeenCalled();
      expect(prisma.receivableHistory.create).not.toHaveBeenCalled();
      expect(prisma.payableHistory.create).not.toHaveBeenCalled();
    });

    it('a falha depois da conciliação não devolve erro: a parcela já está realizada', async () => {
      const logged = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const { service, prisma } = build(
        line({ receivableInstallmentId: 'i1' }),
        { statusFails: true },
      );

      await expect(service.confirm('c1', 'l1', actor)).resolves.toMatchObject({
        status: 'MATCHED',
      });

      expect(prisma.transaction.create).toHaveBeenCalledTimes(1);
      expect(logged).toHaveBeenCalledWith(
        expect.stringContaining('Parcela i1 realizada pela conciliação'),
      );
      logged.mockRestore();
    });

    it('sem usuário para assinar, o título é conferido e o histórico fica de fora', async () => {
      const { service, prisma, receivables } = build(
        line({ receivableInstallmentId: 'i1' }),
      );

      await service.confirm('c1', 'l1', { id: null, name: 'Usuário' });

      expect(receivables.updateReceivableStatus).toHaveBeenCalledWith(
        'titulo-r',
      );
      expect(prisma.receivableHistory.create).not.toHaveBeenCalled();
    });
  });

  describe('casar à mão', () => {
    it('com a parcela provisionada a pagar: título conferido e histórico gravado', async () => {
      const { service, prisma, payables } = build(
        line({ status: 'UNMATCHED', amount: -10000 }),
        { payables: [candidate('p1')] },
      );

      await service.match('c1', 'l1', { targetId: 'p1' } as any, actor);

      expect(prisma.payableInstallment.updateMany).toHaveBeenCalledWith({
        where: { id: 'p1', status: 'PROVISIONED' },
        data: { status: 'PAID', paidDate: compensated },
      });
      expect(payables.updatePayableStatus).toHaveBeenCalledWith('titulo-p');
      expect(prisma.payableHistory.create).toHaveBeenCalledWith(
        historyOf({ payableId: 'titulo-p' }),
      );
    });

    it('com a parcela provisionada a receber: título conferido e histórico gravado', async () => {
      const { service, prisma, receivables } = build(
        line({ status: 'UNMATCHED' }),
        { receivables: [candidate('r1')] },
      );

      await service.match('c1', 'l1', { targetId: 'r1' } as any, actor);

      expect(receivables.updateReceivableStatus).toHaveBeenCalledWith(
        'titulo-r',
      );
      expect(prisma.receivableHistory.create).toHaveBeenCalledWith(
        historyOf({ receivableId: 'titulo-r' }),
      );
    });

    it('com um lançamento já realizado: nenhum título muda', async () => {
      const { service, prisma, receivables, payables } = build(
        line({ status: 'UNMATCHED' }),
        {
          transactions: [
            {
              id: 'lanc-antigo',
              type: 'INCOME',
              amount: 10000,
              description: 'Recebimento',
              operationDate: new Date('2027-01-10T12:00:00Z'),
              transactionDate: new Date('2027-01-10T12:00:00Z'),
              receivableInstallment: [],
              payableInstallment: [],
            },
          ],
        },
      );

      await service.match(
        'c1',
        'l1',
        { targetId: 'lanc-antigo' } as any,
        actor,
      );

      expect(prisma.transaction.create).not.toHaveBeenCalled();
      expect(receivables.updateReceivableStatus).not.toHaveBeenCalled();
      expect(payables.updatePayableStatus).not.toHaveBeenCalled();
      expect(prisma.receivableHistory.create).not.toHaveBeenCalled();
      expect(prisma.payableHistory.create).not.toHaveBeenCalled();
    });
  });
});
