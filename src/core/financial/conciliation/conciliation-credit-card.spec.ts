import { BadRequestException } from '@nestjs/common';
import { ConciliationService } from './conciliation.service';
import { PdfPasswordError, readPdf } from './card-invoice/pdf-text';
import { parseSantander } from './card-invoice/santander';

jest.mock('./card-invoice/pdf-text', () => ({
  ...jest.requireActual('./card-invoice/pdf-text'),
  readPdf: jest.fn(),
}));
jest.mock('./card-invoice/santander', () => ({
  ...jest.requireActual('./card-invoice/santander'),
  parseSantander: jest.fn(),
}));

const SANTANDER_TEXT =
  'Banco Santander · Data do Fechamento da Fatura: 23/11/2026';

const invoice = {
  issuer: 'SANTANDER',
  closingDate: '2026-11-23',
  dueDate: '2026-11-30',
  nextClosingDate: '2026-12-22',
  previousBalance: 100000,
  payments: 100000,
  charges: 5000,
  total: 5000,
  minimumPayment: 500,
  lines: [
    {
      fitId: 'f1',
      date: '2026-10-24',
      amount: 100000,
      memo: 'PAGAMENTO DE FATURA',
    },
    { fitId: 'f2', date: '2026-10-20', amount: -5000, memo: 'PADARIA' },
  ],
};

describe('ConciliationService: cartão de crédito da empresa (CX-7)', () => {
  const actor = { id: 'u1', name: 'Ana' } as any;
  const build = (
    kind = 'CREDIT',
    history: { transactions?: number; lines?: number } = {},
  ) => {
    const prisma: any = {
      bankAccount: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'card',
          name: 'Santander Visa',
          kind,
          settlementAccountId: 'bank',
          creditLimit: null,
        }),
        update: jest.fn(),
      },
      transaction: {
        count: jest.fn().mockResolvedValue(history.transactions ?? 0),
      },
      bankStatementLine: {
        count: jest.fn().mockResolvedValue(history.lines ?? 0),
        findMany: jest.fn().mockResolvedValue([]),
        createMany: jest.fn(),
      },
      creditCardInvoice: {
        upsert: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(null),
      },
    };
    const service = new ConciliationService(prisma, {} as any, {} as any);
    return { service, prisma };
  };

  beforeEach(() => {
    (readPdf as jest.Mock).mockReset();
    (parseSantander as jest.Mock).mockReset();
    (readPdf as jest.Mock).mockResolvedValue({
      text: SANTANDER_TEXT,
      rows: [],
    });
    (parseSantander as jest.Mock).mockReturnValue(invoice);
  });

  it('só a conta do cartão de crédito recebe a fatura em PDF', async () => {
    const { service } = build('BANK');
    await expect(
      service.importCardInvoice(
        'c1',
        'card',
        Buffer.from(''),
        null,
        null,
        actor,
      ),
    ).rejects.toThrow(/conta do cartão de crédito/);
  });

  it('sem a senha, pede a senha sem guardar nada', async () => {
    const { service, prisma } = build();
    (readPdf as jest.Mock).mockRejectedValue(new PdfPasswordError(false));
    const error = await service
      .importCardInvoice('c1', 'card', Buffer.from(''), null, 'f.pdf', actor)
      .catch((caught) => caught);
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse()).toMatchObject({ code: 'PDF_PASSWORD' });
    expect(prisma.bankStatementLine.createMany).not.toHaveBeenCalled();
  });

  it('a senha errada tem o próprio aviso', async () => {
    const { service } = build();
    (readPdf as jest.Mock).mockRejectedValue(new PdfPasswordError(true));
    const error = await service
      .importCardInvoice('c1', 'card', Buffer.from(''), 'x', 'f.pdf', actor)
      .catch((caught) => caught);
    expect(error.getResponse()).toMatchObject({ code: 'PDF_PASSWORD_WRONG' });
  });

  it('a fatura de outro banco é recusada com o caminho', async () => {
    const { service } = build();
    (readPdf as jest.Mock).mockResolvedValue({ text: 'Outro banco', rows: [] });
    await expect(
      service.importCardInvoice(
        'c1',
        'card',
        Buffer.from(''),
        null,
        null,
        actor,
      ),
    ).rejects.toThrow(/Santander/);
  });

  it('a primeira fatura de um cartão novo põe a dívida anterior no saldo inicial', async () => {
    const { service, prisma } = build();
    const result = await service.importCardInvoice(
      'c1',
      'card',
      Buffer.from(''),
      '1234',
      'fatura.pdf',
      actor,
    );
    expect(readPdf).toHaveBeenCalledWith(expect.any(Buffer), '1234');
    expect(prisma.bankAccount.update).toHaveBeenCalledWith({
      where: { id: 'card' },
      data: {
        openingBalance: -100000,
        openingDate: new Date('2026-10-20T00:00:00Z'),
      },
    });
    expect(prisma.bankStatementLine.createMany.mock.calls[0][0].data).toEqual([
      expect.objectContaining({
        fitId: 'f1',
        amount: 100000,
        bankAccountId: 'card',
      }),
      expect.objectContaining({ fitId: 'f2', amount: -5000 }),
    ]);
    const saved = prisma.creditCardInvoice.upsert.mock.calls[0][0];
    expect(saved.where).toEqual({
      bankAccountId_closingDate: {
        bankAccountId: 'card',
        closingDate: new Date('2026-11-23T00:00:00Z'),
      },
    });
    expect(saved.create).toMatchObject({ total: 5000, issuer: 'SANTANDER' });
    // A senha não vai para o banco de dados
    expect(JSON.stringify(saved)).not.toContain('1234');
    expect(result).toMatchObject({ imported: 2, openingSet: true });
  });

  it('com lançamento no cartão, o saldo inicial não muda', async () => {
    const { service, prisma } = build('CREDIT', { transactions: 3 });
    const result = await service.importCardInvoice(
      'c1',
      'card',
      Buffer.from(''),
      null,
      null,
      actor,
    );
    expect(prisma.bankAccount.update).not.toHaveBeenCalled();
    expect(result.openingSet).toBe(false);
  });

  it('a fatura importada de novo não duplica as linhas', async () => {
    const { service, prisma } = build('CREDIT', { lines: 2 });
    prisma.bankStatementLine.findMany
      .mockResolvedValueOnce([{ fitId: 'f1' }, { fitId: 'f2' }])
      .mockResolvedValue([]);
    const result = await service.importCardInvoice(
      'c1',
      'card',
      Buffer.from(''),
      null,
      null,
      actor,
    );
    expect(prisma.bankStatementLine.createMany).not.toHaveBeenCalled();
    expect(result).toMatchObject({ imported: 0, duplicates: 2 });
  });

  it('a linha nova da fatura importada de novo entra na importação da própria fatura', async () => {
    const { service, prisma } = build('CREDIT', { lines: 1 });
    prisma.creditCardInvoice.findFirst.mockResolvedValue({
      importId: 'import-da-fatura',
    });
    prisma.bankStatementLine.findMany
      .mockResolvedValueOnce([{ fitId: 'f1' }])
      .mockResolvedValue([]);
    await service.importCardInvoice(
      'c1',
      'card',
      Buffer.from(''),
      null,
      null,
      actor,
    );
    expect(prisma.bankStatementLine.createMany.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ fitId: 'f2', importId: 'import-da-fatura' }),
    ]);
  });
});

describe('ConciliationService.createSuggested (CX-7)', () => {
  const actor = { id: 'u1', name: 'Ana' } as any;

  it('lança só as linhas com categoria lembrada, e a que falhar volta com o motivo', async () => {
    const prisma: any = {
      bankAccount: {
        findFirst: jest.fn().mockResolvedValue({ id: 'card', kind: 'CREDIT' }),
      },
      bankStatementLine: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'l1', memo: 'PADARIA DO BAIRRO' },
          { id: 'l2', memo: 'LOJA SEM HISTORICO' },
          { id: 'l3', memo: 'POSTO DE GASOLINA' },
        ]),
      },
      conciliationMemory: {
        findMany: jest.fn().mockResolvedValue([
          { memoKey: 'padaria do bairro', natureId: 'n1', subCategoryId: 's1' },
          { memoKey: 'posto de gasolina', natureId: 'n1', subCategoryId: 's2' },
        ]),
      },
      subCategory: {
        findMany: jest.fn().mockResolvedValue([
          { id: 's1', description: 'Alimentação', natureId: 'n1' },
          { id: 's2', description: 'Combustível', natureId: 'n1' },
        ]),
      },
    };
    const service = new ConciliationService(prisma, {} as any, {} as any);
    const create = jest
      .spyOn(service, 'create')
      .mockResolvedValueOnce({} as any)
      .mockRejectedValueOnce(new Error('Esta linha já está conciliada'));
    const result = await service.createSuggested(
      'c1',
      'card',
      ['l1', 'l2', 'l3'],
      actor,
    );
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0]).toEqual([
      'c1',
      'l1',
      { natureId: 'n1', categoryId: 's1' },
      actor,
    ]);
    expect(result).toEqual({
      created: 1,
      transferred: 0,
      failed: [
        {
          id: 'l3',
          memo: 'POSTO DE GASOLINA',
          message: 'Esta linha já está conciliada',
        },
      ],
    });
  });

  it('a categoria apagada ou de outra natureza não é sugerida', async () => {
    const prisma: any = {
      bankAccount: {
        findFirst: jest.fn().mockResolvedValue({ id: 'card', kind: 'CREDIT' }),
      },
      bankStatementLine: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'l1', memo: 'PADARIA DO BAIRRO' }]),
      },
      conciliationMemory: {
        findMany: jest.fn().mockResolvedValue([
          {
            memoKey: 'padaria do bairro',
            natureId: 'n1',
            subCategoryId: 's1',
          },
        ]),
      },
      subCategory: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 's1', description: 'X', natureId: 'n2' }]),
      },
    };
    const service = new ConciliationService(prisma, {} as any, {} as any);
    const create = jest.spyOn(service, 'create');
    const result = await service.createSuggested('c1', 'card', ['l1'], actor);
    expect(create).not.toHaveBeenCalled();
    expect(result).toEqual({ created: 0, transferred: 0, failed: [] });
  });
});

describe('ConciliationService: a compra do cartão no vencimento da fatura (CX-7.7)', () => {
  const build = (invoice: any, lines: any[]) => {
    const prisma: any = {
      creditCardInvoice: { findFirst: jest.fn().mockResolvedValue(invoice) },
      bankStatementLine: { findMany: jest.fn().mockResolvedValue(lines) },
      payableInstallment: { updateMany: jest.fn() },
      receivableInstallment: { updateMany: jest.fn() },
    };
    const service: any = new ConciliationService(prisma, {} as any, {} as any);
    return { service, prisma };
  };

  it('as parcelas das linhas da fatura guardam o vencimento dela', async () => {
    const dueDate = new Date('2026-11-30T00:00:00Z');
    const { service, prisma } = build({ dueDate }, [
      { transactionId: 't1' },
      { transactionId: 't2' },
    ]);
    await service.placeOnInvoice('card', 'imp1');
    const expected = {
      where: {
        bankAccountId: 'card',
        status: 'PAID',
        transactionId: { in: ['t1', 't2'] },
      },
      data: { provisionDate: dueDate },
    };
    expect(prisma.payableInstallment.updateMany).toHaveBeenCalledWith(expected);
    expect(prisma.receivableInstallment.updateMany).toHaveBeenCalledWith(
      expected,
    );
  });

  it('o extrato do banco, sem fatura, não muda data nenhuma', async () => {
    const { service, prisma } = build(null, [{ transactionId: 't1' }]);
    await service.placeOnInvoice('bank', 'imp1');
    expect(prisma.bankStatementLine.findMany).not.toHaveBeenCalled();
    expect(prisma.payableInstallment.updateMany).not.toHaveBeenCalled();
  });
});

describe('ConciliationService: a transferência lembrada (CX-7.8)', () => {
  const actor = { id: 'u1', name: 'Ana' } as any;
  const build = (memory: any[], lines: any[], kind = 'CREDIT') => {
    const prisma: any = {
      bankAccount: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'card',
          kind,
          settlementAccountId: kind === 'CREDIT' ? 'bank' : null,
        }),
        findMany: jest.fn().mockResolvedValue([
          { id: 'bank', name: 'Santander conta' },
          { id: 'savings', name: 'Poupança' },
        ]),
      },
      bankStatementLine: {
        findMany: jest.fn().mockResolvedValue(lines),
        findFirst: jest.fn().mockResolvedValue({ id: 'x' }),
      },
      conciliationMemory: {
        findMany: jest
          .fn()
          .mockImplementation(({ where }: any) =>
            Promise.resolve(where.transferAccountId ? memory : []),
          ),
      },
      subCategory: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new ConciliationService(prisma, {} as any, {} as any);
    const transfer = jest
      .spyOn(service, 'transfer')
      .mockResolvedValue({} as any);
    return { service, prisma, transfer };
  };

  it('o pagamento da fatura vira transferência da conta que paga, sem memória', async () => {
    const { service, transfer } = build(
      [],
      [
        { id: 'l1', memo: 'PAGAMENTO DE FATURA', amount: 100000 },
        { id: 'l2', memo: 'ESTORNO LOJA DO BAIRRO', amount: 5000 },
        { id: 'l3', memo: 'PAGAMENTO DE FATURA', amount: -100 },
      ],
    );
    const result = await service.createSuggested(
      'c1',
      'card',
      ['l1', 'l2', 'l3'],
      actor,
    );
    expect(transfer).toHaveBeenCalledTimes(1);
    expect(transfer).toHaveBeenCalledWith(
      'c1',
      'l1',
      { accountId: 'bank' },
      actor,
    );
    expect(result).toEqual({ created: 0, transferred: 1, failed: [] });
  });

  it('no extrato do banco, o texto já transferido vem com a mesma conta', async () => {
    const { service, transfer } = build(
      [
        {
          memoKey: 'aplicacao poupanca programada',
          transferAccountId: 'savings',
        },
      ],
      [
        { id: 'l1', memo: 'APLICACAO POUPANCA PROGRAMADA', amount: -20000 },
        { id: 'l2', memo: 'PAGAMENTO DE FATURA', amount: 100000 },
      ],
      'BANK',
    );
    const result = await service.createSuggested(
      'c1',
      'card',
      ['l1', 'l2'],
      actor,
    );
    expect(transfer).toHaveBeenCalledTimes(1);
    expect(transfer.mock.calls[0][2]).toEqual({ accountId: 'savings' });
    expect(result.transferred).toBe(1);
  });
});
