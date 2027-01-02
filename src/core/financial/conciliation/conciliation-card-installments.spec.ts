import { ConciliationService } from './conciliation.service';

/**
 * O cartão parcelado recebido de uma vez (a venda do balcão em 4x, ou
 * "baixar todas as parcelas" do financeiro) fica provisionado no dia do
 * recebimento, mas o dinheiro de cada parcela cai perto do vencimento dela,
 * meses depois. Até 02/01/2027 a conciliação só procurava a provisionada
 * pelo dia da provisão: no mês em que a parcela vencia, ela não aparecia
 * para casar com o extrato.
 */
describe('ConciliationService: a parcela do cartão parcelado no mês em que vence (02/01/2027)', () => {
  // Venda de 02/01/2027 em 4x: a parcela 3 vence em 02/04
  const third = {
    id: 'parcela-3',
    amount: 25000,
    paidAmount: 25000,
    provisionDate: new Date('2027-01-02T15:00:00Z'),
    dueDate: new Date('2027-04-02T15:00:00Z'),
    receivable: { description: 'Venda V-7', client: null },
  };
  const statementLine = {
    id: 'linha-1',
    companyId: 'emp-a',
    bankAccountId: 'banco',
    importId: 'imp-1',
    date: new Date('2027-04-05T00:00:00Z'),
    amount: 25000,
    memo: 'DEPOSITO OPERADORA',
    status: 'UNMATCHED',
  };

  const build = (receivables: unknown[], lines: unknown[] = []) => {
    const prisma: any = {
      bankStatementLine: {
        // As linhas da importação; as já casadas da conta (nenhuma)
        findMany: jest.fn(({ where }) =>
          Promise.resolve(where?.importId ? lines : []),
        ),
        update: jest.fn().mockResolvedValue({}),
      },
      transaction: { findMany: jest.fn().mockResolvedValue([]) },
      receivableInstallment: {
        findMany: jest.fn().mockResolvedValue(receivables),
      },
      payableInstallment: { findMany: jest.fn().mockResolvedValue([]) },
      conciliationMemory: { findMany: jest.fn().mockResolvedValue([]) },
    };
    prisma.$transaction = jest.fn((run) => run(prisma));
    const service = new ConciliationService(prisma, {} as any, {} as any);
    return { service, prisma };
  };

  it('procura também a provisionada antes do período que vence nele', async () => {
    const { service, prisma } = build([third]);
    const pool = await (service as any).candidates(
      'banco',
      '2027-04-01',
      '2027-04-30',
    );

    const gte = new Date('2027-03-22T12:00:00Z');
    const lte = new Date('2027-05-10T12:00:00Z');
    expect(prisma.receivableInstallment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          bankAccountId: 'banco',
          status: 'PROVISIONED',
          OR: [
            { provisionDate: { gte, lte } },
            { provisionDate: null, dueDate: { gte, lte } },
            { provisionDate: { lt: gte }, dueDate: { gte, lte } },
          ],
        },
      }),
    );
    // O a pagar provisionado antes de vencer segue a mesma regra
    expect(prisma.payableInstallment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            { provisionDate: { lt: gte }, dueDate: { gte, lte } },
          ]),
        }),
      }),
    );
    // Os dois dias valem: o da provisão e o do vencimento
    expect(pool).toEqual([
      {
        kind: 'receivable',
        id: 'parcela-3',
        day: '2027-01-02',
        dueDay: '2027-04-02',
        amount: 25000,
        description: 'Previsto · Venda V-7',
        party: null,
        partyName: null,
      },
    ]);
  });

  it('a provisionada no vencimento, ou depois dele, vale só pelo dia da provisão', async () => {
    const { service } = build([
      // Recebida no dia do vencimento (o PIX do balcão)
      { ...third, id: 'no-dia', dueDate: third.provisionDate },
      // Recebida com atraso
      {
        ...third,
        id: 'atrasada',
        dueDate: new Date('2026-12-20T03:00:00Z'),
      },
      // Sem data de provisão: o vencimento, como antes
      { ...third, id: 'sem-data', provisionDate: null },
    ]);
    const pool = await (service as any).candidates(
      'banco',
      '2027-01-01',
      '2027-01-31',
    );
    expect(
      pool.map((row: any) => [row.id, row.day, row.dueDay ?? null]),
    ).toEqual([
      ['no-dia', '2027-01-02', null],
      ['atrasada', '2027-01-02', null],
      ['sem-data', '2027-04-02', null],
    ]);
  });

  it('o depósito perto do vencimento é reconhecido, três meses depois da provisão', async () => {
    const { service, prisma } = build([third], [statementLine]);
    const result = await (service as any).autoMatch('emp-a', 'banco', 'imp-1', {
      id: 'u1',
      name: 'Ana',
    });

    expect(result).toEqual({ matched: 0, suggested: 1, unmatched: 0 });
    // 02/04 (sexta) a 05/04 (segunda): um dia útil. Reconhecida, e a baixa
    // só sai quando a pessoa confirma
    expect(prisma.bankStatementLine.update).toHaveBeenCalledWith({
      where: { id: 'linha-1' },
      data: expect.objectContaining({
        status: 'SUGGESTED',
        matchReason: 'AUTO',
        receivableInstallmentId: 'parcela-3',
      }),
    });
  });

  it('o depósito logo depois da venda (antecipação) continua casando pelo dia da provisão', async () => {
    const { service, prisma } = build(
      [third],
      [{ ...statementLine, date: new Date('2027-01-04T00:00:00Z') }],
    );
    await (service as any).autoMatch('emp-a', 'banco', 'imp-1', {
      id: 'u1',
      name: 'Ana',
    });
    expect(prisma.bankStatementLine.update).toHaveBeenCalledWith({
      where: { id: 'linha-1' },
      data: expect.objectContaining({
        status: 'SUGGESTED',
        matchReason: 'AUTO',
        receivableInstallmentId: 'parcela-3',
      }),
    });
  });

  it('longe dos dois dias, não sugere', async () => {
    const { service, prisma } = build(
      [third],
      [{ ...statementLine, date: new Date('2027-02-20T00:00:00Z') }],
    );
    const result = await (service as any).autoMatch('emp-a', 'banco', 'imp-1', {
      id: 'u1',
      name: 'Ana',
    });
    expect(result).toEqual({ matched: 0, suggested: 0, unmatched: 1 });
    expect(prisma.bankStatementLine.update).not.toHaveBeenCalled();
  });
});
