import { BadRequestException } from '@nestjs/common';
import { ConciliationService } from './conciliation.service';

describe('ConciliationService.transfer (PIX entre as contas da empresa, 11/12/2026)', () => {
  const actor = { id: 'u1', name: 'Ana' } as any;
  const build = (line: any, pair: any[] = [], otherKind = 'BANK') => {
    const prisma: any = {
      bankStatementLine: {
        findFirst: jest.fn().mockResolvedValue(line),
        findMany: jest.fn().mockResolvedValue(pair),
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
