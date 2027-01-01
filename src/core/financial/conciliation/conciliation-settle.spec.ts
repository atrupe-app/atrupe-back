import { BadRequestException } from '@nestjs/common';
import { ConciliationService } from './conciliation.service';
import { PayableService } from '../payable/payable.service';
import { ReceivableService } from '../receivable/receivable.service';
import { PlanControlService } from '../../plan/plan-control.service';

describe('ConciliationService.settle (conta em aberto pelo extrato, 11/12/2026)', () => {
  const actor = { id: 'u1', name: 'Ana' } as any;
  const line = (amount: number, status = 'UNMATCHED') => ({
    id: 'l1',
    companyId: 'c1',
    bankAccountId: 'acc-a',
    date: new Date('2026-12-10T00:00:00Z'),
    amount,
    memo: 'TARIFA MENSAL',
    status,
  });
  // O título da conta, com a natureza e a categoria que a baixa exige
  const title = { natureId: 'n1', subCategoryId: 's1', description: 'Conta' };
  // As categorias da empresa: '01' é receita e '02' é despesa
  const levels: Record<string, string> = {
    'c-juros': '02',
    'c-desc': '02',
    'c-juros-recebidos': '01',
  };
  const build = (
    statement: any,
    open: any = {
      amount: 10000,
      status: 'PENDING',
      paymentConditionId: 'pc-boleto',
    },
    configs: any[] = [
      {
        paymentConditionId: 'pc-debito',
        isDefault: true,
        acceptPayments: true,
        paymentType: 'PAYSOFF',
        acceptIncomes: true,
        incomeType: 'PAYSOFF',
      },
    ],
    category: any = null,
    // Como a parcela fica depois da baixa
    after = 'PAID',
  ) => {
    const installment = { payable: title, receivable: title, ...open };
    const prisma: any = {
      // O extrato do banco não tem fatura de cartão (CX-7.7)
      creditCardInvoice: { findFirst: jest.fn().mockResolvedValue(null) },
      bankStatementLine: {
        findFirst: jest.fn().mockResolvedValue(statement),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
        findUniqueOrThrow: jest.fn().mockResolvedValue(statement),
      },
      payableInstallment: {
        findFirst: jest.fn().mockResolvedValue(installment),
        findUnique: jest
          .fn()
          .mockResolvedValue({ transactionId: 'tx-1', status: after }),
      },
      receivableInstallment: {
        findFirst: jest.fn().mockResolvedValue(installment),
        findUnique: jest
          .fn()
          .mockResolvedValue({ transactionId: 'tx-2', status: after }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      bankAccountCashControl: {
        findMany: jest.fn().mockResolvedValue(configs),
      },
      // A categoria que a empresa tem para a diferença (juros ou desconto).
      // Com o id, é a conferência da categoria escolhida, antes da baixa
      subCategory: {
        findFirst: jest.fn(({ where }) =>
          Promise.resolve(
            where.id
              ? levels[where.id]
                ? { nature: { level1: levels[where.id] } }
                : null
              : category,
          ),
        ),
      },
    };
    const payable = { payInstallment: jest.fn().mockResolvedValue({}) };
    const receivable = { payInstallment: jest.fn().mockResolvedValue({}) };
    const plan = { enforceFeature: jest.fn().mockResolvedValue(undefined) };
    const moduleRef: any = {
      get: jest.fn((token) =>
        token === PayableService
          ? payable
          : token === ReceivableService
            ? receivable
            : token === PlanControlService
              ? plan
              : undefined,
      ),
    };
    const service = new ConciliationService(prisma, {} as any, moduleRef);
    return { service, prisma, payable, receivable, plan };
  };

  it('mesmo valor: baixa a conta na data e no banco do extrato', async () => {
    const { service, prisma, payable, plan } = build(line(-10000));
    await service.settle(
      'c1',
      'l1',
      { kind: 'payable', installmentId: 'i1' },
      actor,
    );
    expect(payable.payInstallment).toHaveBeenCalledWith(
      'i1',
      {
        amount: 10000,
        // O meio do dia do extrato: a data sem hora caía na véspera no
        // horário do Brasil
        paidDate: '2026-12-10T12:00:00.000Z',
        paymentConditionId: 'pc-debito',
        bankAccountId: 'acc-a',
      },
      'u1',
      'Ana',
    );
    expect(plan.enforceFeature).not.toHaveBeenCalled();
    expect(prisma.bankStatementLine.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: expect.objectContaining({
        status: 'MATCHED',
        transactionId: 'tx-1',
        payableInstallmentId: 'i1',
      }),
    });
  });

  it('valor diferente: a conta baixa pelo valor dela e a diferença vai à parte', async () => {
    const { service, payable, plan } = build(line(-10200));
    const result = await service.settle(
      'c1',
      'l1',
      {
        kind: 'payable',
        installmentId: 'i1',
        differenceNatureId: 'n-juros',
        differenceCategoryId: 'c-juros',
      },
      actor,
    );
    // O banco: 100,00 da conta + 2,00 de diferença = 102,00 do extrato
    expect(payable.payInstallment.mock.calls[0][1]).toMatchObject({
      amount: 10000,
      difference: 200,
      differenceNatureId: 'n-juros',
      differenceCategoryId: 'c-juros',
    });
    expect(plan.enforceFeature).toHaveBeenCalledWith(
      'c1',
      'payment_difference',
    );
    expect(result.difference).toBe(200);
  });

  it('o acréscimo da parcela faz parte do valor da conta: extrato igual não tem diferença', async () => {
    const { service, receivable, plan } = build(line(10300), {
      amount: 10000,
      additionalFee: 300,
      status: 'PENDING',
      paymentConditionId: null,
    });
    const result = await service.settle(
      'c1',
      'l1',
      { kind: 'receivable', installmentId: 'i2' },
      actor,
    );
    const payment = receivable.payInstallment.mock.calls[0][1];
    expect(payment.amount).toBe(10300);
    expect(payment.difference).toBeUndefined();
    expect(plan.enforceFeature).not.toHaveBeenCalled();
    expect(result.difference).toBe(0);
    expect(result.differenceLabel).toBeNull();
  });

  it('diferença sem natureza informada: o sistema identifica e usa a categoria da empresa', async () => {
    const categoria = {
      id: 'c-juros-recebidos',
      description: 'Juros Recebidos',
      natureId: 'n-vendas',
      nature: { description: 'Vendas' },
    };
    const { service, prisma, receivable } = build(
      line(10250),
      undefined,
      undefined,
      categoria,
    );
    const result = await service.settle(
      'c1',
      'l1',
      { kind: 'receivable', installmentId: 'i2' },
      actor,
    );
    // Recebeu a mais: juros recebidos, uma receita, na categoria da base
    expect(prisma.subCategory.findFirst.mock.calls[0][0].where).toMatchObject({
      companyId: 'c1',
      isActive: true,
      description: { equals: 'Juros Recebidos', mode: 'insensitive' },
      nature: { isActive: true, level1: '01' },
    });
    expect(receivable.payInstallment.mock.calls[0][1]).toMatchObject({
      amount: 10000,
      difference: 250,
      differenceNatureId: 'n-vendas',
      differenceCategoryId: 'c-juros-recebidos',
    });
    expect(result.differenceLabel).toBe('Juros recebidos');
  });

  it('recebeu menos: diferença negativa, pelo a receber', async () => {
    const { service, receivable } = build(line(9500));
    await service.settle(
      'c1',
      'l1',
      {
        kind: 'receivable',
        installmentId: 'i2',
        differenceNatureId: 'n-desc',
        differenceCategoryId: 'c-desc',
      },
      actor,
    );
    expect(receivable.payInstallment.mock.calls[0][1]).toMatchObject({
      amount: 10000,
      difference: -500,
    });
  });

  it('a forma da própria conta vale quando o banco a aceita', async () => {
    const { service, payable } = build(line(-10000), undefined, [
      {
        paymentConditionId: 'pc-debito',
        isDefault: true,
        acceptPayments: true,
        paymentType: 'PAYSOFF',
      },
      {
        paymentConditionId: 'pc-boleto',
        isDefault: false,
        acceptPayments: true,
        paymentType: 'PAYSOFF',
      },
    ]);
    await service.settle(
      'c1',
      'l1',
      { kind: 'payable', installmentId: 'i1' },
      actor,
    );
    expect(payable.payInstallment.mock.calls[0][1].paymentConditionId).toBe(
      'pc-boleto',
    );
  });

  it('recusa: diferença sem natureza, débito com conta a receber, conta já paga, banco sem forma', async () => {
    await expect(
      build(line(-10200)).service.settle(
        'c1',
        'l1',
        { kind: 'payable', installmentId: 'i1' },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      build(line(-10000)).service.settle(
        'c1',
        'l1',
        { kind: 'receivable', installmentId: 'i1' },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      build(line(-10000), {
        amount: 10000,
        status: 'PAID',
        paymentConditionId: null,
      }).service.settle(
        'c1',
        'l1',
        { kind: 'payable', installmentId: 'i1' },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      build(line(-10000), undefined, [
        {
          paymentConditionId: 'pc',
          isDefault: true,
          acceptPayments: true,
          paymentType: 'PROVISION',
        },
      ]).service.settle(
        'c1',
        'l1',
        { kind: 'payable', installmentId: 'i1' },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('ConciliationService.settle: conferido antes da baixa (31/12/2026)', () => {
  const actor = { id: 'u1', name: 'Ana' } as any;
  const statement = (amount: number) => ({
    id: 'l1',
    companyId: 'c1',
    bankAccountId: 'acc-a',
    date: new Date('2026-12-10T00:00:00Z'),
    amount,
    memo: 'PIX',
    status: 'UNMATCHED',
  });
  const build = (options: {
    amount: number;
    title?: any;
    category?: any;
    after?: string;
  }) => {
    const title = options.title ?? {
      natureId: 'n1',
      subCategoryId: 's1',
      description: 'Aluguel',
    };
    const open = {
      amount: 10000,
      status: 'PENDING',
      paymentConditionId: null,
      payable: title,
      receivable: title,
    };
    const paid = {
      transactionId: 'tx-1',
      status: options.after ?? 'PAID',
    };
    const prisma: any = {
      creditCardInvoice: { findFirst: jest.fn().mockResolvedValue(null) },
      bankStatementLine: {
        findFirst: jest.fn().mockResolvedValue(statement(options.amount)),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockResolvedValue({}),
        findUniqueOrThrow: jest
          .fn()
          .mockResolvedValue(statement(options.amount)),
      },
      payableInstallment: {
        findFirst: jest.fn().mockResolvedValue(open),
        findUnique: jest.fn().mockResolvedValue(paid),
      },
      receivableInstallment: {
        findFirst: jest.fn().mockResolvedValue(open),
        findUnique: jest.fn().mockResolvedValue(paid),
        findMany: jest.fn().mockResolvedValue([]),
      },
      bankAccountCashControl: {
        findMany: jest.fn().mockResolvedValue([
          {
            paymentConditionId: 'pc-debito',
            isDefault: true,
            acceptPayments: true,
            paymentType: 'PAYSOFF',
            acceptIncomes: true,
            incomeType: 'PAYSOFF',
          },
        ]),
      },
      subCategory: {
        findFirst: jest.fn().mockResolvedValue(options.category ?? null),
      },
    };
    const payable = { payInstallment: jest.fn().mockResolvedValue(undefined) };
    const receivable = { payInstallment: jest.fn().mockResolvedValue({}) };
    const plan = { enforceFeature: jest.fn().mockResolvedValue(undefined) };
    const moduleRef: any = {
      get: jest.fn((token) =>
        token === PayableService
          ? payable
          : token === ReceivableService
            ? receivable
            : token === PlanControlService
              ? plan
              : undefined,
      ),
    };
    const service = new ConciliationService(prisma, {} as any, moduleRef);
    return { service, prisma, payable, receivable };
  };

  it('a baixa que não aconteceu não casa a linha do extrato', async () => {
    // O caixa fechado, por exemplo: a baixa volta sem erro e a parcela
    // continua em aberto
    const { service, prisma, payable } = build({
      amount: -10000,
      after: 'PENDING',
    });
    await expect(
      service.settle(
        'c1',
        'l1',
        { kind: 'payable', installmentId: 'i1' },
        actor,
      ),
    ).rejects.toThrow('A baixa da conta não foi concluída');
    expect(payable.payInstallment).toHaveBeenCalledTimes(1);
    expect(prisma.bankStatementLine.update).not.toHaveBeenCalled();
  });

  it('o título sem natureza e categoria é recusado antes da baixa', async () => {
    const { service, payable } = build({
      amount: -10000,
      title: { natureId: null, subCategoryId: null, description: 'Aluguel' },
    });
    await expect(
      service.settle(
        'c1',
        'l1',
        { kind: 'payable', installmentId: 'i1' },
        actor,
      ),
    ).rejects.toThrow('A conta "Aluguel" está sem natureza e categoria');
    expect(payable.payInstallment).not.toHaveBeenCalled();
  });

  it('a categoria da diferença que não é da empresa é recusada antes da baixa', async () => {
    const { service, prisma, payable } = build({ amount: -10200 });
    await expect(
      service.settle(
        'c1',
        'l1',
        {
          kind: 'payable',
          installmentId: 'i1',
          differenceNatureId: 'n-outra',
          differenceCategoryId: 'c-outra',
        },
        actor,
      ),
    ).rejects.toThrow('não foi encontrada');
    expect(prisma.subCategory.findFirst.mock.calls[0][0].where).toMatchObject({
      id: 'c-outra',
      natureId: 'n-outra',
      isActive: true,
      nature: { companyId: 'c1', isActive: true },
    });
    expect(payable.payInstallment).not.toHaveBeenCalled();
  });

  it('a natureza do tipo errado é recusada antes da baixa', async () => {
    // Pagou a mais: juros pagos, uma despesa. A natureza escolhida é receita
    const { service, payable } = build({
      amount: -10200,
      category: { nature: { level1: '01' } },
    });
    await expect(
      service.settle(
        'c1',
        'l1',
        {
          kind: 'payable',
          installmentId: 'i1',
          differenceNatureId: 'n-receita',
          differenceCategoryId: 'c-receita',
        },
        actor,
      ),
    ).rejects.toThrow('Esta diferença é despesa');
    expect(payable.payInstallment).not.toHaveBeenCalled();
  });
});

describe('ConciliationService.openInstallments', () => {
  it('o débito busca o a pagar; o mesmo valor vem primeiro, depois o vencimento mais perto', async () => {
    const statement = {
      id: 'l1',
      companyId: 'c1',
      bankAccountId: 'acc-a',
      date: new Date('2026-12-10T00:00:00Z'),
      amount: -10200,
      status: 'UNMATCHED',
    };
    const row = (id: string, amount: number, due: string) => ({
      id,
      amount,
      dueDate: new Date(`${due}T12:00:00Z`),
      installmentNumber: 1,
      payable: {
        description: id,
        installmentQty: 1,
        supplier: { name: 'Banco' },
      },
    });
    const prisma: any = {
      bankStatementLine: {
        findFirst: jest.fn().mockResolvedValue(statement),
        findMany: jest
          .fn()
          .mockResolvedValue([{ payableInstallmentId: 'used' }]),
      },
      payableInstallment: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            row('longe', 10000, '2026-11-01'),
            row('perto', 10000, '2026-12-09'),
            row('igual', 10200, '2026-10-01'),
            row('used', 10200, '2026-12-10'),
          ]),
      },
      // Pagou a mais é "Juros Pagos"; pagou a menos, "Descontos Recebidos"
      subCategory: {
        findFirst: jest.fn((args: any) =>
          Promise.resolve(
            args.where.description.equals === 'Juros Pagos'
              ? {
                  id: 'c-juros-pagos',
                  description: 'Juros Pagos',
                  natureId: 'n-financeiras',
                  nature: { description: 'Despesas Financeiras' },
                }
              : null,
          ),
        ),
      },
    };
    const service = new ConciliationService(prisma, {} as any, {} as any);
    const result = await service.openInstallments('c1', 'l1');
    expect(result.kind).toBe('payable');
    expect(result.items.map((item) => item.id)).toEqual([
      'igual',
      'perto',
      'longe',
    ]);
    expect(result.items[1].difference).toBe(200);
    // A diferença já vem identificada, com a categoria da empresa
    expect(result.items[1].differenceLabel).toBe('Juros pagos');
    expect(result.items[1].differenceSuggestion).toMatchObject({
      natureId: 'n-financeiras',
      categoryId: 'c-juros-pagos',
      category: 'Juros Pagos',
    });
    expect(result.items[0].differenceLabel).toBeNull();
    expect(result.items[0].differenceSuggestion).toBeNull();
  });

  it('o valor da conta em aberto leva o acréscimo da parcela', async () => {
    const prisma: any = {
      bankStatementLine: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'l1',
          bankAccountId: 'a',
          date: new Date('2026-12-10T00:00:00Z'),
          amount: 10300,
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      receivableInstallment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'com-juros',
            amount: 10000,
            additionalFee: 300,
            dueDate: new Date('2026-12-10T12:00:00Z'),
            installmentNumber: 1,
            receivable: { description: 'Venda', installmentQty: 1 },
          },
        ]),
      },
      subCategory: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const service = new ConciliationService(prisma, {} as any, {} as any);
    const result = await service.openInstallments('c1', 'l1');
    expect(result.items[0]).toMatchObject({ amount: 10300, difference: 0 });
  });

  /**
   * O vencimento é um dia de calendário (calendar-day.ts). A despesa fixa
   * lançada em lote, a folha e a fatura do cartão gravam a data sem hora
   * (meia-noite UTC), e pelo fuso de Brasília ela saía um dia antes.
   */
  it('o vencimento gravado sem hora sai no próprio dia, e não na véspera', async () => {
    const row = (id: string, dueDate: string) => ({
      id,
      amount: 5000,
      dueDate: new Date(dueDate),
      installmentNumber: 1,
      payable: { description: id, installmentQty: 1, supplier: null },
    });
    const prisma: any = {
      bankStatementLine: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'l1',
          bankAccountId: 'a',
          date: new Date('2026-12-14T00:00:00Z'),
          amount: -5000,
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      payableInstallment: {
        findMany: jest.fn().mockResolvedValue([
          // Despesa fixa lançada em lote: meia-noite UTC
          row('sem-hora', '2026-12-14T00:00:00.000Z'),
          // Conta criada pela tela: meia-noite de Brasília
          row('pela-tela', '2026-12-14T03:00:00.000Z'),
          // Conta criada pela tela às 22h de Brasília do dia 14
          row('de-noite', '2026-12-15T01:00:00.000Z'),
        ]),
      },
      subCategory: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const service = new ConciliationService(prisma, {} as any, {} as any);
    const result = await service.openInstallments('c1', 'l1');
    const dueOf = (id: string) =>
      result.items.find((item) => item.id === id)?.dueDate;
    expect(dueOf('sem-hora')).toBe('2026-12-14');
    expect(dueOf('pela-tela')).toBe('2026-12-14');
    expect(dueOf('de-noite')).toBe('2026-12-14');
  });

  it('a busca por valor filtra pelo valor exato', async () => {
    const prisma: any = {
      bankStatementLine: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'l1',
          bankAccountId: 'a',
          date: new Date(),
          amount: 5000,
        }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      receivableInstallment: { findMany: jest.fn().mockResolvedValue([]) },
      subCategory: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const service = new ConciliationService(prisma, {} as any, {} as any);
    await service.openInstallments('c1', 'l1', 'R$ 1.020,50');
    expect(
      prisma.receivableInstallment.findMany.mock.calls[0][0].where.amount,
    ).toBe(102050);
  });
});
