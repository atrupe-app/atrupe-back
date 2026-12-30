import { BadRequestException } from '@nestjs/common';
import { ConciliationService } from './conciliation.service';

describe('ConciliationService.transfer (PIX entre as contas da empresa, 11/12/2026)', () => {
  const actor = { id: 'u1', name: 'Ana' } as any;
  const build = (
    line: any,
    pair: any[] = [],
    otherKind = 'BANK',
    // O que o sistema já tem: as transferências soltas da conta, a outra
    // ponta de cada uma e as linhas já casadas
    existing: { rows?: any[]; pairTx?: any; matched?: any[] } = {},
  ) => {
    const prisma: any = {
      transaction: {
        findMany: jest.fn().mockResolvedValue(existing.rows ?? []),
        findFirst: jest.fn().mockResolvedValue(existing.pairTx ?? null),
      },
      bankStatementLine: {
        findFirst: jest.fn().mockResolvedValue(line),
        // A busca da outra ponta pede as linhas sobrando; a das já casadas,
        // os status de casada
        findMany: jest.fn(({ where }) =>
          Promise.resolve(
            where.status === 'UNMATCHED' ? pair : (existing.matched ?? []),
          ),
        ),
        update: jest.fn((args) => args),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          ...line,
          status: 'MATCHED',
        }),
      },
      bankAccount: {
        findFirst: jest.fn(({ where }) =>
          Promise.resolve({ id: where.id, name: 'Banco B', kind: otherKind }),
        ),
      },
      $transaction: jest.fn((ops) => Promise.resolve(ops)),
    };
    const cashDay = {
      transfer: jest.fn().mockResolvedValue({
        out: { id: 'tx-out' },
        in: { id: 'tx-in' },
      }),
    };
    const service = new ConciliationService(prisma, cashDay as any, {} as any);
    return { service, prisma, cashDay };
  };
  const pix = (amount: number) => ({
    id: 'l1',
    companyId: 'c1',
    bankAccountId: 'acc-a',
    date: new Date('2026-12-10T00:00:00Z'),
    amount,
    memo: 'PIX RECEBIDO',
    status: 'UNMATCHED',
  });

  it('o PIX recebido vira a transferência da outra conta para esta', async () => {
    const { service, prisma, cashDay } = build(pix(15000));
    await service.transfer('c1', 'l1', { accountId: 'acc-b' }, actor);
    expect(cashDay.transfer).toHaveBeenCalledWith(
      'c1',
      { fromId: 'acc-b', toId: 'acc-a', amount: 15000, date: '2026-12-10' },
      actor,
    );
    expect(prisma.bankStatementLine.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'l1' },
        data: expect.objectContaining({
          status: 'MATCHED',
          transactionId: 'tx-in',
        }),
      }),
    );
  });

  it('o PIX enviado vai desta conta para a outra e casa com a saída', async () => {
    const { service, prisma, cashDay } = build(pix(-8000));
    await service.transfer('c1', 'l1', { accountId: 'acc-b' }, actor);
    expect(cashDay.transfer.mock.calls[0][1]).toMatchObject({
      fromId: 'acc-a',
      toId: 'acc-b',
      amount: 8000,
    });
    expect(
      prisma.bankStatementLine.update.mock.calls[0][0].data.transactionId,
    ).toBe('tx-out');
  });

  it('a linha da outra conta, já importada, casa com a outra ponta', async () => {
    const { service, prisma } = build(pix(15000), [
      { id: 'far', date: new Date('2026-12-12T00:00:00Z') },
      { id: 'near', date: new Date('2026-12-10T00:00:00Z') },
    ]);
    const result = await service.transfer(
      'c1',
      'l1',
      { accountId: 'acc-b' },
      actor,
    );
    expect(prisma.bankStatementLine.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          bankAccountId: 'acc-b',
          status: 'UNMATCHED',
          amount: -15000,
        }),
      }),
    );
    const second = prisma.bankStatementLine.update.mock.calls[1][0];
    expect(second.where).toEqual({ id: 'near' });
    expect(second.data.transactionId).toBe('tx-out');
    expect(result.pairLineId).toBe('near');
  });

  it('a transferência que o sistema já tem casa com a linha, sem lançar outra', async () => {
    const { service, prisma, cashDay } = build(pix(15000), [], 'BANK', {
      rows: [
        {
          id: 'tx-ja-lancada',
          linkedId: 'par-1',
          transactionDate: new Date('2026-12-10T15:00:00Z'),
        },
      ],
      pairTx: { id: 'tx-outra-ponta' },
    });
    const result = await service.transfer(
      'c1',
      'l1',
      { accountId: 'acc-b' },
      actor,
    );
    expect(cashDay.transfer).not.toHaveBeenCalled();
    expect(prisma.transaction.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          bankAccountId: 'acc-a',
          type: 'TRANSFER_INCOME',
          amount: 15000,
        }),
      }),
    );
    expect(prisma.transaction.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          linkedId: 'par-1',
          bankAccountId: 'acc-b',
          type: 'TRANSFER_OUTCOME',
        }),
      }),
    );
    expect(
      prisma.bankStatementLine.update.mock.calls[0][0].data.transactionId,
    ).toBe('tx-ja-lancada');
    expect(result.reused).toBe(true);
  });

  it('a transferência já casada com outra linha não serve: lança uma nova', async () => {
    const { service, cashDay } = build(pix(15000), [], 'BANK', {
      rows: [
        {
          id: 'tx-ja-casada',
          linkedId: 'par-1',
          transactionDate: new Date('2026-12-10T15:00:00Z'),
        },
      ],
      pairTx: { id: 'tx-outra-ponta' },
      matched: [{ transactionId: 'tx-ja-casada' }],
    });
    const result = await service.transfer(
      'c1',
      'l1',
      { accountId: 'acc-b' },
      actor,
    );
    expect(cashDay.transfer).toHaveBeenCalledTimes(1);
    expect(result.reused).toBe(false);
  });

  it('a transferência solta sem a outra ponta na conta escolhida não serve', async () => {
    const { service, cashDay } = build(pix(-8000), [], 'BANK', {
      rows: [
        {
          id: 'tx-de-outra-conta',
          linkedId: 'par-2',
          transactionDate: new Date('2026-12-10T15:00:00Z'),
        },
      ],
      pairTx: null,
    });
    await service.transfer('c1', 'l1', { accountId: 'acc-b' }, actor);
    expect(cashDay.transfer).toHaveBeenCalledTimes(1);
  });

  it('não aceita a própria conta, a operadora de cartão nem linha já conciliada', async () => {
    await expect(
      build(pix(100)).service.transfer(
        'c1',
        'l1',
        { accountId: 'acc-a' },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      build(pix(100), [], 'CARD').service.transfer(
        'c1',
        'l1',
        { accountId: 'acc-b' },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      build({ ...pix(100), status: 'MATCHED' }).service.transfer(
        'c1',
        'l1',
        { accountId: 'acc-b' },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
