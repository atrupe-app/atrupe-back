import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CashDayService } from './cash-day.service';

describe('CashDayService.transfer (a transferência em par entre contas, CX-2)', () => {
  const actor = { id: 'u1', name: 'Ana' };
  // Duas contas sem controle de caixa, como a conta de banco comum: o
  // lançamento entra direto na conta, sem caixa do dia
  const conta = (id: string, mais: Record<string, unknown> = {}) => ({
    id,
    name: id === 'acc-a' ? 'Banco A' : 'Banco B',
    kind: 'BANK',
    cashControl: false,
    openingDate: null,
    ...mais,
  });
  const build = (
    accounts: any[] = [conta('acc-a'), conta('acc-b')],
    // O caixa aberto da conta com controle; nulo = nenhum
    register: any = null,
  ) => {
    const byId = new Map(accounts.map((item) => [item.id, item]));
    let seq = 0;
    const prisma: any = {
      bankAccount: {
        findMany: jest.fn(({ where }) =>
          Promise.resolve(
            accounts.filter((item) => where.id.in.includes(item.id)),
          ),
        ),
        findUnique: jest.fn(({ where }) =>
          Promise.resolve(byId.get(where.id) ?? null),
        ),
      },
      subCategory: { findFirst: jest.fn().mockResolvedValue(null) },
      cashRegister: {
        findFirst: jest.fn().mockResolvedValue(register),
        update: jest.fn(),
      },
      transaction: {
        create: jest.fn(({ data }) =>
          Promise.resolve({ id: `tx-${++seq}`, ...data }),
        ),
      },
    };
    prisma.$transaction = jest.fn((fn: any) => fn(prisma));
    return { service: new CashDayService(prisma), prisma };
  };
  const lancados = (prisma: any) =>
    prisma.transaction.create.mock.calls.map((call: any[]) => call[0].data);

  it('grava a saída na origem e a entrada no destino, com o mesmo valor, a mesma data e a mesma ligação', async () => {
    const { service, prisma } = build();
    const result = await service.transfer(
      'c1',
      {
        fromId: 'acc-a',
        toId: 'acc-b',
        amount: 100,
        date: '2026-12-10',
        method: 'PIX',
      },
      actor,
    );
    const [saida, entrada] = lancados(prisma);
    expect(lancados(prisma)).toHaveLength(2);
    expect(saida).toMatchObject({
      bankAccountId: 'acc-a',
      type: 'TRANSFER_OUTCOME',
      amount: 100,
      description: 'Transferência para Banco B (PIX)',
    });
    expect(entrada).toMatchObject({
      bankAccountId: 'acc-b',
      type: 'TRANSFER_INCOME',
      amount: 100,
      description: 'Transferência de Banco A (PIX)',
    });
    expect(saida.linkedId).toBeTruthy();
    expect(entrada.linkedId).toBe(saida.linkedId);
    expect(entrada.transactionDate).toEqual(saida.transactionDate);
    expect(result).toMatchObject({
      linkedId: saida.linkedId,
      out: { amount: -100 },
      in: { amount: 100 },
      fee: 0,
    });
  });

  it('não é receita nem despesa: os dois lados saem sem plano de contas e sem título', async () => {
    const { service, prisma } = build();
    await service.transfer(
      'c1',
      { fromId: 'acc-a', toId: 'acc-b', amount: 100 },
      actor,
    );
    for (const row of lancados(prisma)) {
      expect(row.natureId).toBeNull();
      expect(row.subCategoryId).toBeNull();
      expect(row.kind).toBeNull();
      expect(row.receivableInstallment).toBeUndefined();
      expect(row.payableInstallment).toBeUndefined();
    }
  });

  it('as duas gravações vão na mesma operação: a falha de uma desfaz a outra', async () => {
    const { service, prisma } = build();
    prisma.transaction.create
      .mockResolvedValueOnce({ id: 'tx-1' })
      .mockRejectedValueOnce(new Error('falha ao gravar a entrada'));
    await expect(
      service.transfer(
        'c1',
        { fromId: 'acc-a', toId: 'acc-b', amount: 100 },
        actor,
      ),
    ).rejects.toThrow('falha ao gravar a entrada');
    // Tudo dentro de um único $transaction: o banco desfaz a saída
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('recusa a mesma conta nas duas pontas, a falta de conta e o valor zero ou negativo', async () => {
    const { service, prisma } = build();
    const tentar = (dto: any) => service.transfer('c1', dto, actor);
    await expect(
      tentar({ fromId: 'acc-a', toId: 'acc-a', amount: 100 }),
    ).rejects.toThrow('Origem e destino precisam ser diferentes');
    await expect(tentar({ fromId: 'acc-a', amount: 100 })).rejects.toThrow(
      'Escolha a origem e o destino',
    );
    for (const amount of [0, -100, undefined]) {
      await expect(
        tentar({ fromId: 'acc-a', toId: 'acc-b', amount }),
      ).rejects.toThrow('O valor precisa ser maior que zero');
    }
    expect(prisma.transaction.create).not.toHaveBeenCalled();
  });

  it('recusa a conta que não é da empresa ou está inativa', async () => {
    const { service } = build([conta('acc-a')]);
    await expect(
      service.transfer(
        'c1',
        { fromId: 'acc-a', toId: 'acc-de-outra', amount: 100 },
        actor,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('recusa a data anterior ao saldo inicial da conta sem controle de caixa', async () => {
    const { service, prisma } = build([
      conta('acc-a'),
      conta('acc-b', { openingDate: new Date('2026-12-15T00:00:00Z') }),
    ]);
    await expect(
      service.transfer(
        'c1',
        { fromId: 'acc-a', toId: 'acc-b', amount: 100, date: '2026-12-10' },
        actor,
      ),
    ).rejects.toThrow(
      'A data da transferência é anterior ao saldo inicial de Banco B (15/12/2026). Use uma data a partir desse dia',
    );
    expect(prisma.transaction.create).not.toHaveBeenCalled();
    // No dia do saldo inicial em diante, passa
    await service.transfer(
      'c1',
      { fromId: 'acc-a', toId: 'acc-b', amount: 100, date: '2026-12-16' },
      actor,
    );
    expect(prisma.transaction.create).toHaveBeenCalledTimes(2);
  });

  it('conta com controle de caixa e sem caixa aberto: avisa qual caixa abrir e não lança nada', async () => {
    const { service, prisma } = build(
      [conta('acc-a'), conta('acc-b', { kind: 'CASH', cashControl: true })],
      null,
    );
    await expect(
      service.transfer(
        'c1',
        { fromId: 'acc-a', toId: 'acc-b', amount: 100 },
        actor,
      ),
    ).rejects.toThrow('Abra o caixa de Banco B nesse dia antes de transferir');
    await expect(
      service.transfer(
        'c1',
        { fromId: 'acc-a', toId: 'acc-b', amount: 100 },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.cashRegister.update).not.toHaveBeenCalled();
  });

  it('a taxa só vale saindo da operadora de cartão, e é a única parte que vira despesa', async () => {
    const { service, prisma } = build([
      conta('acc-a', { kind: 'CARD' }),
      conta('acc-b'),
    ]);
    await service.transfer(
      'c1',
      { fromId: 'acc-a', toId: 'acc-b', amount: 1000, fee: 30 },
      actor,
    );
    const [saida, entrada, taxa] = lancados(prisma);
    expect(saida).toMatchObject({ type: 'TRANSFER_OUTCOME', amount: 970 });
    expect(entrada).toMatchObject({ type: 'TRANSFER_INCOME', amount: 970 });
    expect(taxa).toMatchObject({
      type: 'OUTCOME',
      kind: 'CARD_FEE',
      amount: 30,
      linkedId: saida.linkedId,
    });

    const banco = build();
    await expect(
      banco.service.transfer(
        'c1',
        { fromId: 'acc-a', toId: 'acc-b', amount: 1000, fee: 30 },
        actor,
      ),
    ).rejects.toThrow('A taxa só vale na liquidação da operadora de cartão');
  });
});
