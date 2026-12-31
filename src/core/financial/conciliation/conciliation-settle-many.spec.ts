import { BadRequestException } from '@nestjs/common';
import { ConciliationService } from './conciliation.service';
import { PayableService } from '../payable/payable.service';
import { ReceivableService } from '../receivable/receivable.service';
import { PlanControlService } from '../../plan/plan-control.service';

/**
 * Os dois destinos a mais da baixa pelo extrato (Maicol, 31/12/2026):
 * "Pagar mais de uma conta" e "Ficou devendo". O caminho de sempre (uma
 * conta, com a diferença lançada à parte) está em conciliation-settle.spec.
 */
describe('ConciliationService.settle: mais de uma conta e ficou devendo (31/12/2026)', () => {
  const actor = { id: 'u1', name: 'Ana' } as any;
  const statement = (amount: number) => ({
    id: 'l1',
    companyId: 'c1',
    bankAccountId: 'acc-a',
    importId: 'imp-1',
    date: new Date('2026-12-10T00:00:00Z'),
    amount,
    memo: 'PIX RECEBIDO',
    status: 'UNMATCHED',
  });

  type Row = {
    id: string;
    titleId: string;
    installmentNumber: number;
    amount: number;
    additionalFee: number | null;
    status: string;
    paymentConditionId: string | null;
    bankAccountId: string | null;
    dueDate: Date;
    paidAmount: number | null;
    transactionId: string | null;
  };
  const row = (id: string, amount: number, extra: Partial<Row> = {}): Row => ({
    id,
    titleId: `t-${id}`,
    installmentNumber: 1,
    amount,
    additionalFee: null,
    status: 'PENDING',
    paymentConditionId: null,
    bankAccountId: null,
    dueDate: new Date('2026-12-05T00:00:00Z'),
    paidAmount: null,
    transactionId: null,
    ...extra,
  });

  const build = (
    line: any,
    rows: Row[],
    options: {
      /** A baixa desta conta dá erro, sem gravar nada */
      failOn?: string;
      /** A baixa desta conta volta sem erro e sem pagar (o caixa fechado) */
      silentOn?: string;
      /** A baixa desta conta grava a parcela paga e dá erro depois */
      failAfterPayOn?: string;
      /** O desfazer desta conta é recusado (a venda da frente de caixa) */
      stuckOn?: string;
      payroll?: boolean;
    } = {},
  ) => {
    const store = new Map(rows.map((item) => [item.id, { ...item }]));
    let created = 0;
    // As parcelas, do a pagar e do a receber: o mesmo depósito de mentira
    const installments = (titleKey: 'receivableId' | 'payableId') => ({
      // A parcela com o título dela, que tem natureza e categoria
      findFirst: jest.fn(async ({ where }: any) => {
        const item = store.get(where.id);
        const owner = { natureId: 'n1', subCategoryId: 's1', description: '' };
        return item ? { ...item, payable: owner, receivable: owner } : null;
      }),
      findUnique: jest.fn(async ({ where }: any) => {
        const item = store.get(where.id);
        return item ? { ...item, [titleKey]: item.titleId } : null;
      }),
      findMany: jest.fn().mockResolvedValue([]),
      aggregate: jest.fn(async ({ where }: any) => ({
        _max: {
          installmentNumber: Math.max(
            ...[...store.values()]
              .filter((item) => item.titleId === where[titleKey])
              .map((item) => item.installmentNumber),
          ),
        },
      })),
      count: jest.fn(
        async ({ where }: any) =>
          [...store.values()].filter((item) => item.titleId === where[titleKey])
            .length,
      ),
      update: jest.fn(async ({ where, data }: any) => {
        Object.assign(store.get(where.id)!, data);
        return store.get(where.id);
      }),
      create: jest.fn(async ({ data }: any) => {
        const id = `novo-${++created}`;
        store.set(id, {
          ...row(id, data.amount),
          ...data,
          id,
          titleId: data[titleKey],
        });
        return { id };
      }),
      deleteMany: jest.fn(async ({ where }: any) => {
        store.delete(where.id);
        return { count: 1 };
      }),
    });
    const title = { update: jest.fn().mockResolvedValue({}) };
    const history = { create: jest.fn().mockResolvedValue({}) };
    const prisma: any = {
      creditCardInvoice: { findFirst: jest.fn().mockResolvedValue(null) },
      bankStatementLine: {
        findFirst: jest.fn().mockResolvedValue(line),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
        findUniqueOrThrow: jest.fn().mockResolvedValue(line),
      },
      receivableInstallment: installments('receivableId'),
      payableInstallment: installments('payableId'),
      receivable: title,
      payable: {
        ...title,
        // A conta da folha: o título com colaborador
        findFirst: jest
          .fn()
          .mockResolvedValue(options.payroll ? { id: 'folha' } : null),
      },
      receivableHistory: history,
      payableHistory: history,
      bankAccountCashControl: {
        findMany: jest.fn().mockResolvedValue([
          {
            paymentConditionId: 'pc-pix',
            isDefault: true,
            acceptPayments: true,
            paymentType: 'PAYSOFF',
            acceptIncomes: true,
            incomeType: 'PAYSOFF',
          },
        ]),
      },
      // A categoria escolhida para a diferença: os juros recebidos da empresa
      subCategory: {
        findFirst: jest.fn(async ({ where }: any) =>
          where.id === 'c-juros' ? { nature: { level1: '01' } } : null,
        ),
      },
    };
    prisma.$transaction = jest.fn(async (run: any) => run(prisma));
    // A baixa de mentira: marca a parcela paga e dá um lançamento a ela
    const pay = jest.fn(async (id: string, payment: any) => {
      if (id === options.failOn) {
        throw new BadRequestException('O caixa do dia já foi fechado');
      }
      if (id === options.silentOn) return;
      Object.assign(store.get(id)!, {
        status: 'PAID',
        paidAmount: payment.amount,
        transactionId: `tx-${id}`,
      });
      if (id === options.failAfterPayOn) {
        throw new BadRequestException('A compensação falhou');
      }
    });
    const undo = jest.fn(async (id: string) => {
      if (id === options.stuckOn) {
        throw new BadRequestException('Use "Cancelar venda paga"');
      }
      Object.assign(store.get(id)!, {
        status: 'PENDING',
        paidAmount: null,
        transactionId: null,
      });
    });
    const payable = { payInstallment: pay, undoPaymentInstallment: undo };
    const receivable = { payInstallment: pay, undoPaymentInstallment: undo };
    const plan = { enforceFeature: jest.fn().mockResolvedValue(undefined) };
    const moduleRef: any = {
      get: jest.fn((token) =>
        token === PayableService
          ? payable
          : token === ReceivableService
            ? receivable
            : token === PlanControlService
              ? plan
              : // A liberação da venda pendente: nada a liberar aqui
                { releaseHold: jest.fn() },
      ),
    };
    const service = new ConciliationService(prisma, {} as any, moduleRef);
    return { service, prisma, store, pay, undo, plan, history, title };
  };

  describe('pagar mais de uma conta', () => {
    it('o PIX de R$ 300 baixa as duas contas de R$ 150, sem diferença', async () => {
      const { service, prisma, pay, plan, store } = build(statement(30000), [
        row('a', 15000),
        row('b', 15000),
      ]);
      const result = await service.settle(
        'c1',
        'l1',
        { kind: 'receivable', installmentId: 'a', extraInstallmentIds: ['b'] },
        actor,
      );
      expect(pay).toHaveBeenCalledTimes(2);
      expect(pay.mock.calls.map((call) => [call[0], call[1].amount])).toEqual([
        ['a', 15000],
        ['b', 15000],
      ]);
      // Nenhuma das duas leva diferença
      expect(pay.mock.calls[0][1].difference).toBeUndefined();
      expect(pay.mock.calls[1][1].difference).toBeUndefined();
      expect(plan.enforceFeature).not.toHaveBeenCalled();
      expect(store.get('a')!.status).toBe('PAID');
      expect(store.get('b')!.status).toBe('PAID');
      // A linha fica casada com o lançamento da primeira e guarda o da outra
      expect(prisma.bankStatementLine.update).toHaveBeenCalledWith({
        where: { id: 'l1' },
        data: expect.objectContaining({
          status: 'MATCHED',
          transactionId: 'tx-a',
          receivableInstallmentId: 'a',
          extraTransactionIds: ['tx-b'],
        }),
      });
      expect(result).toMatchObject({ difference: 0, settled: 2, owed: 0 });
    });

    it('todas na data e na conta do extrato', async () => {
      const { service, pay } = build(statement(-25000), [
        row('a', 10000),
        row('b', 15000),
      ]);
      await service.settle(
        'c1',
        'l1',
        { kind: 'payable', installmentId: 'a', extraInstallmentIds: ['b'] },
        actor,
      );
      for (const call of pay.mock.calls) {
        expect(call[1]).toMatchObject({
          paidDate: '2026-12-10T12:00:00.000Z',
          bankAccountId: 'acc-a',
          paymentConditionId: 'pc-pix',
        });
        expect(call.slice(2)).toEqual(['u1', 'Ana']);
      }
    });

    it('o que sobra do extrato vai como diferença, só na última conta', async () => {
      // R$ 305 para duas contas de R$ 150: R$ 5 de juros recebidos
      const { service, pay, plan } = build(statement(30500), [
        row('a', 15000),
        row('b', 15000),
      ]);
      const result = await service.settle(
        'c1',
        'l1',
        {
          kind: 'receivable',
          installmentId: 'a',
          extraInstallmentIds: ['b'],
          differenceNatureId: 'n-juros',
          differenceCategoryId: 'c-juros',
        },
        actor,
      );
      expect(pay.mock.calls[0][1].difference).toBeUndefined();
      expect(pay.mock.calls[1][1]).toMatchObject({
        amount: 15000,
        difference: 500,
        differenceNatureId: 'n-juros',
        differenceCategoryId: 'c-juros',
      });
      expect(plan.enforceFeature).toHaveBeenCalledWith(
        'c1',
        'payment_difference',
      );
      expect(result.difference).toBe(500);
    });

    it('a conta marcada duas vezes é baixada uma vez', async () => {
      const { service, pay } = build(statement(15000), [row('a', 15000)]);
      await service.settle(
        'c1',
        'l1',
        { kind: 'receivable', installmentId: 'a', extraInstallmentIds: ['a'] },
        actor,
      );
      expect(pay).toHaveBeenCalledTimes(1);
    });

    it('uma conta já baixada recusa tudo, antes de baixar qualquer uma', async () => {
      const { service, pay, prisma } = build(statement(30000), [
        row('a', 15000),
        row('b', 15000, { status: 'PAID' }),
      ]);
      await expect(
        service.settle(
          'c1',
          'l1',
          {
            kind: 'receivable',
            installmentId: 'a',
            extraInstallmentIds: ['b'],
          },
          actor,
        ),
      ).rejects.toThrow('Esta conta já foi baixada ou cancelada');
      expect(pay).not.toHaveBeenCalled();
      expect(prisma.bankStatementLine.update).not.toHaveBeenCalled();
    });

    it('a baixa que falha no meio desfaz as que já tinham sido feitas', async () => {
      const { service, pay, undo, store, prisma } = build(
        statement(45000),
        [row('a', 15000), row('b', 15000), row('c', 15000)],
        { failOn: 'c' },
      );
      await expect(
        service.settle(
          'c1',
          'l1',
          {
            kind: 'receivable',
            installmentId: 'a',
            extraInstallmentIds: ['b', 'c'],
          },
          actor,
        ),
      ).rejects.toThrow('O caixa do dia já foi fechado');
      expect(pay).toHaveBeenCalledTimes(3);
      // Da última para a primeira
      expect(undo.mock.calls.map((call) => call[0])).toEqual(['b', 'a']);
      expect(store.get('a')!.status).toBe('PENDING');
      expect(store.get('b')!.status).toBe('PENDING');
      // A linha continua sem casar
      expect(prisma.bankStatementLine.update).not.toHaveBeenCalled();
    });
  });

  describe('a baixa que não termina (31/12/2026)', () => {
    it('a baixa que volta sem pagar não casa a linha e desfaz as anteriores', async () => {
      const { service, undo, store, prisma } = build(
        statement(-30000),
        [row('a', 15000), row('b', 15000)],
        { silentOn: 'b' },
      );
      await expect(
        service.settle(
          'c1',
          'l1',
          { kind: 'payable', installmentId: 'a', extraInstallmentIds: ['b'] },
          actor,
        ),
      ).rejects.toThrow('A baixa da conta não foi concluída');
      expect(undo.mock.calls.map((call) => call[0])).toEqual(['a']);
      expect(store.get('a')!.status).toBe('PENDING');
      expect(store.get('b')!.status).toBe('PENDING');
      expect(prisma.bankStatementLine.update).not.toHaveBeenCalled();
    });

    it('ficou devendo com a baixa que volta sem pagar: a conta volta ao valor inteiro', async () => {
      const { service, store, history, prisma } = build(
        statement(-8000),
        [row('a', 10000)],
        { silentOn: 'a' },
      );
      await expect(
        service.settle(
          'c1',
          'l1',
          { kind: 'payable', installmentId: 'a', owing: true },
          actor,
        ),
      ).rejects.toThrow('A baixa da conta não foi concluída');
      expect(store.get('a')).toMatchObject({
        amount: 10000,
        status: 'PENDING',
      });
      expect(store.has('novo-1')).toBe(false);
      expect(history.create).not.toHaveBeenCalled();
      expect(prisma.bankStatementLine.update).not.toHaveBeenCalled();
    });

    it('a conta que ficou paga e deu erro depois também volta', async () => {
      const { service, undo, store, prisma } = build(
        statement(30000),
        [row('a', 15000), row('b', 15000)],
        { failAfterPayOn: 'b' },
      );
      await expect(
        service.settle(
          'c1',
          'l1',
          {
            kind: 'receivable',
            installmentId: 'a',
            extraInstallmentIds: ['b'],
          },
          actor,
        ),
      ).rejects.toThrow('A compensação falhou');
      // A que parou no meio volta primeiro
      expect(undo.mock.calls.map((call) => call[0])).toEqual(['b', 'a']);
      expect(store.get('a')!.status).toBe('PENDING');
      expect(store.get('b')!.status).toBe('PENDING');
      expect(prisma.bankStatementLine.update).not.toHaveBeenCalled();
    });

    it('ficou devendo, a conta ficou paga e deu erro depois: volta ao valor inteiro', async () => {
      const { service, store } = build(statement(8000), [row('a', 10000)], {
        failAfterPayOn: 'a',
      });
      await expect(
        service.settle(
          'c1',
          'l1',
          { kind: 'receivable', installmentId: 'a', owing: true },
          actor,
        ),
      ).rejects.toThrow('A compensação falhou');
      expect(store.get('a')).toMatchObject({
        amount: 10000,
        status: 'PENDING',
      });
      expect(store.has('novo-1')).toBe(false);
    });

    it('a conta que não voltou a ficar em aberto é avisada no erro', async () => {
      const { service, store } = build(
        statement(30000),
        [row('a', 15000), row('b', 15000)],
        { failOn: 'b', stuckOn: 'a' },
      );
      await expect(
        service.settle(
          'c1',
          'l1',
          {
            kind: 'receivable',
            installmentId: 'a',
            extraInstallmentIds: ['b'],
          },
          actor,
        ),
      ).rejects.toThrow(
        'O caixa do dia já foi fechado. Atenção: uma conta já baixada não voltou a ficar em aberto. Confira em A receber',
      );
      expect(store.get('a')!.status).toBe('PAID');
    });

    it('ficou devendo e o desfazer recusado: a divisão fica, com o histórico', async () => {
      // A conta ficou paga pelos R$ 80 e não voltou: os R$ 20 seguem em aberto
      const { service, store, history } = build(
        statement(8000),
        [row('a', 10000)],
        { failAfterPayOn: 'a', stuckOn: 'a' },
      );
      await expect(
        service.settle(
          'c1',
          'l1',
          { kind: 'receivable', installmentId: 'a', owing: true },
          actor,
        ),
      ).rejects.toThrow('Atenção');
      expect(store.get('a')).toMatchObject({ amount: 8000, status: 'PAID' });
      expect(store.get('novo-1')).toMatchObject({
        amount: 2000,
        status: 'PENDING',
      });
      expect(history.create).toHaveBeenCalledTimes(1);
    });

    it('o título sem natureza e categoria recusa tudo, antes de baixar qualquer uma', async () => {
      const { service, pay, prisma } = build(statement(30000), [
        row('a', 15000),
        row('b', 15000),
      ]);
      prisma.receivableInstallment.findFirst.mockImplementation(
        async ({ where }: any) => ({
          ...row(where.id, 15000),
          receivable: {
            natureId: where.id === 'b' ? null : 'n1',
            subCategoryId: 's1',
            description: 'Placa',
          },
        }),
      );
      await expect(
        service.settle(
          'c1',
          'l1',
          {
            kind: 'receivable',
            installmentId: 'a',
            extraInstallmentIds: ['b'],
          },
          actor,
        ),
      ).rejects.toThrow('A conta "Placa" está sem natureza e categoria');
      expect(pay).not.toHaveBeenCalled();
    });
  });

  describe('ficou devendo', () => {
    it('R$ 80 de uma conta de R$ 100: baixa os R$ 80 e os R$ 20 continuam em aberto', async () => {
      const { service, pay, store, plan, history, prisma } = build(
        statement(8000),
        [row('a', 10000)],
      );
      const result = await service.settle(
        'c1',
        'l1',
        { kind: 'receivable', installmentId: 'a', owing: true },
        actor,
      );
      // A baixa é pelo que foi pago, sem diferença nem desconto
      expect(pay).toHaveBeenCalledTimes(1);
      expect(pay.mock.calls[0][1].amount).toBe(8000);
      expect(pay.mock.calls[0][1].difference).toBeUndefined();
      expect(plan.enforceFeature).not.toHaveBeenCalled();
      // A parcela ficou com os R$ 80 e está paga
      expect(store.get('a')).toMatchObject({ amount: 8000, status: 'PAID' });
      // O resto é uma parcela nova do mesmo título, em aberto, com o mesmo
      // vencimento
      const rest = store.get('novo-1')!;
      expect(rest).toMatchObject({
        titleId: 't-a',
        amount: 2000,
        status: 'PENDING',
        installmentNumber: 2,
      });
      expect(rest.dueDate).toEqual(new Date('2026-12-05T00:00:00Z'));
      // O título passa a ter duas parcelas e o histórico conta o que houve
      expect(prisma.receivable.update).toHaveBeenCalledWith({
        where: { id: 't-a' },
        data: { installmentQty: 2 },
      });
      expect(history.create.mock.calls[0][0].data).toMatchObject({
        receivableId: 't-a',
        action: 'UPDATE_INSTALLMENTS',
        createdBy: 'u1',
      });
      expect(history.create.mock.calls[0][0].data.description).toContain(
        'Pagamento parcial pela conciliação',
      );
      expect(result).toMatchObject({ difference: 0, owed: 2000, settled: 1 });
    });

    it('com mais de uma conta, só a última fica devendo', async () => {
      // R$ 230 para duas contas de R$ 150: a segunda recebe R$ 80
      const { service, pay, store } = build(statement(23000), [
        row('a', 15000),
        row('b', 15000),
      ]);
      await service.settle(
        'c1',
        'l1',
        {
          kind: 'receivable',
          installmentId: 'a',
          extraInstallmentIds: ['b'],
          owing: true,
        },
        actor,
      );
      expect(pay.mock.calls.map((call) => [call[0], call[1].amount])).toEqual([
        ['a', 15000],
        ['b', 8000],
      ]);
      expect(store.get('a')).toMatchObject({ amount: 15000, status: 'PAID' });
      expect(store.get('b')).toMatchObject({ amount: 8000, status: 'PAID' });
      expect(store.get('novo-1')).toMatchObject({
        titleId: 't-b',
        amount: 7000,
        status: 'PENDING',
      });
    });

    it('o acréscimo da parcela conta no valor: o que ficou devendo sai do valor da parcela', async () => {
      // Conta de R$ 100 + R$ 5 de acréscimo; o cliente pagou R$ 80
      const { service, pay, store } = build(statement(8000), [
        row('a', 10000, { additionalFee: 500 }),
      ]);
      await service.settle(
        'c1',
        'l1',
        { kind: 'receivable', installmentId: 'a', owing: true },
        actor,
      );
      expect(pay.mock.calls[0][1].amount).toBe(8000);
      expect(store.get('a')).toMatchObject({
        amount: 7500,
        additionalFee: 500,
      });
      expect(store.get('novo-1')).toMatchObject({ amount: 2500 });
    });

    it('recusa quando o extrato cobre as contas', async () => {
      const { service, pay } = build(statement(10000), [row('a', 10000)]);
      await expect(
        service.settle(
          'c1',
          'l1',
          { kind: 'receivable', installmentId: 'a', owing: true },
          actor,
        ),
      ).rejects.toThrow('não ficou valor devendo');
      expect(pay).not.toHaveBeenCalled();
    });

    it('recusa quando o extrato não chega à última conta marcada', async () => {
      // R$ 150 pagam a primeira inteira: a segunda não recebeu nada
      const { service, pay } = build(statement(15000), [
        row('a', 15000),
        row('b', 15000),
      ]);
      await expect(
        service.settle(
          'c1',
          'l1',
          {
            kind: 'receivable',
            installmentId: 'a',
            extraInstallmentIds: ['b'],
            owing: true,
          },
          actor,
        ),
      ).rejects.toThrow('desmarque-a');
      expect(pay).not.toHaveBeenCalled();
    });

    it('a conta da folha de pagamento não aceita pagamento parcial', async () => {
      const { service, pay } = build(statement(-8000), [row('a', 10000)], {
        payroll: true,
      });
      await expect(
        service.settle(
          'c1',
          'l1',
          { kind: 'payable', installmentId: 'a', owing: true },
          actor,
        ),
      ).rejects.toThrow('folha de pagamento');
      expect(pay).not.toHaveBeenCalled();
    });

    it('a conta a pagar comum aceita: paga R$ 80 de R$ 100 e fica devendo R$ 20', async () => {
      const { service, pay, store, prisma } = build(statement(-8000), [
        row('a', 10000),
      ]);
      await service.settle(
        'c1',
        'l1',
        { kind: 'payable', installmentId: 'a', owing: true },
        actor,
      );
      expect(pay.mock.calls[0][1].amount).toBe(8000);
      expect(store.get('novo-1')).toMatchObject({
        amount: 2000,
        status: 'PENDING',
      });
      expect(prisma.bankStatementLine.update).toHaveBeenCalledWith({
        where: { id: 'l1' },
        data: expect.objectContaining({
          status: 'MATCHED',
          payableInstallmentId: 'a',
        }),
      });
    });

    it('a baixa que falha devolve a conta ao valor inteiro', async () => {
      const { service, store, prisma, history } = build(
        statement(8000),
        [row('a', 10000)],
        { failOn: 'a' },
      );
      await expect(
        service.settle(
          'c1',
          'l1',
          { kind: 'receivable', installmentId: 'a', owing: true },
          actor,
        ),
      ).rejects.toThrow('O caixa do dia já foi fechado');
      expect(store.get('a')).toMatchObject({
        amount: 10000,
        status: 'PENDING',
      });
      expect(store.has('novo-1')).toBe(false);
      expect(history.create).not.toHaveBeenCalled();
      expect(prisma.bankStatementLine.update).not.toHaveBeenCalled();
    });
  });

  describe('a linha que baixou mais de uma conta', () => {
    it('desfazer o casamento solta também as outras contas', async () => {
      const { service, prisma } = build(
        { ...statement(30000), status: 'MATCHED' },
        [],
      );
      await service.unmatch('c1', 'l1');
      expect(
        prisma.bankStatementLine.update.mock.calls[0][0].data,
      ).toMatchObject({
        status: 'UNMATCHED',
        transactionId: null,
        extraTransactionIds: [],
      });
    });
  });
});
