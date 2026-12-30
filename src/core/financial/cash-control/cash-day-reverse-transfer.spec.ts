import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { CashDayService } from './cash-day.service';

describe('CashDayService.reverseTransfer (o estorno da transferência entre contas, 30/12/2026)', () => {
  const admin = { id: 'u1', name: 'Ana', isAdmin: true };
  const conta = (id: string, mais: Record<string, unknown> = {}) => ({
    id,
    name: id === 'acc-a' ? 'Banco A' : 'Caixa',
    kind: 'BANK',
    cashControl: false,
    companyId: 'c1',
    ...mais,
  });
  const ponta = (
    id: string,
    type: string,
    account: any,
    mais: Record<string, unknown> = {},
  ) => ({
    id,
    type,
    kind: null,
    amount: 100,
    linkedId: 'par-1',
    bankAccountId: account.id,
    bankAccount: account,
    description: `Transferência ${id}`,
    paymentConditionId: null,
    natureId: null,
    subCategoryId: null,
    cashRegister: null,
    ...mais,
  });
  const build = (
    opts: {
      legs?: any[];
      already?: number;
      matched?: any;
      register?: any;
    } = {},
  ) => {
    const a = conta('acc-a');
    const b = conta('acc-b');
    const legs = opts.legs ?? [
      ponta('tx-out', 'TRANSFER_OUTCOME', a),
      ponta('tx-in', 'TRANSFER_INCOME', b),
    ];
    const byId = new Map(legs.map((item) => [item.id, item]));
    let seq = 0;
    const prisma: any = {
      transaction: {
        findFirst: jest.fn(({ where }) =>
          Promise.resolve(byId.get(where.id) ?? null),
        ),
        findMany: jest.fn(({ where }) =>
          Promise.resolve(
            legs.filter((item) => item.linkedId === where.linkedId),
          ),
        ),
        findUnique: jest.fn(({ where }) =>
          Promise.resolve(byId.get(where.id) ?? null),
        ),
        count: jest.fn().mockResolvedValue(opts.already ?? 0),
        create: jest.fn(({ data }) =>
          Promise.resolve({ id: `estorno-${++seq}`, ...data }),
        ),
      },
      bankStatementLine: {
        findFirst: jest.fn().mockResolvedValue(opts.matched ?? null),
      },
      bankAccount: {
        findUnique: jest.fn(({ where }) =>
          Promise.resolve(
            legs.find((item) => item.bankAccountId === where.id)?.bankAccount ??
              null,
          ),
        ),
      },
      cashRegister: {
        findFirst: jest.fn().mockResolvedValue(opts.register ?? null),
        update: jest.fn(),
      },
    };
    prisma.$transaction = jest.fn((fn: any) => fn(prisma));
    return { service: new CashDayService(prisma), prisma };
  };
  const criados = (prisma: any) =>
    prisma.transaction.create.mock.calls.map((call: any[]) => call[0].data);

  it('só o administrador estorna, e nada é lido antes disso', async () => {
    const { service, prisma } = build();
    await expect(
      service.reverseTransfer(
        'c1',
        'tx-out',
        { reason: 'valor errado' },
        { id: 'u2', name: 'Bia', isAdmin: false },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.transaction.findFirst).not.toHaveBeenCalled();
  });

  it('pede o motivo', async () => {
    const { service, prisma } = build();
    for (const reason of [undefined, '', '   ']) {
      await expect(
        service.reverseTransfer('c1', 'tx-out', { reason }, admin),
      ).rejects.toThrow('Informe o motivo do estorno da transferência');
    }
    expect(prisma.transaction.create).not.toHaveBeenCalled();
  });

  it('grava os dois lançamentos inversos, ligados aos originais, numa gravação só; nada é apagado', async () => {
    const { service, prisma } = build();
    const result = await service.reverseTransfer(
      'c1',
      'tx-in',
      { reason: '  lançado em dobro  ' },
      admin,
    );
    const [volta, saida] = criados(prisma);
    expect(criados(prisma)).toHaveLength(2);
    // A saída da origem volta como entrada; a entrada do destino sai
    expect(volta).toMatchObject({
      type: 'TRANSFER_INCOME',
      kind: 'REVERSAL',
      amount: 100,
      bankAccountId: 'acc-a',
      linkedId: 'tx-out',
      reason: 'lançado em dobro',
      responsibleId: 'u1',
      responsibleName: 'Ana',
    });
    expect(saida).toMatchObject({
      type: 'TRANSFER_OUTCOME',
      kind: 'REVERSAL',
      amount: 100,
      bankAccountId: 'acc-b',
      linkedId: 'tx-in',
      reason: 'lançado em dobro',
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      linkedId: 'par-1',
      reversed: ['tx-out', 'tx-in'],
      reversals: ['estorno-1', 'estorno-2'],
    });
  });

  it('uma vez só: a transferência já estornada não estorna de novo', async () => {
    const { service, prisma } = build({ already: 2 });
    await expect(
      service.reverseTransfer('c1', 'tx-out', { reason: 'erro' }, admin),
    ).rejects.toThrow('Esta transferência já foi estornada');
    expect(prisma.transaction.create).not.toHaveBeenCalled();
  });

  it('o estorno não se estorna', async () => {
    const a = conta('acc-a');
    const { service } = build({
      legs: [
        ponta('estorno-x', 'TRANSFER_INCOME', a, {
          kind: 'REVERSAL',
          linkedId: 'tx-out',
        }),
      ],
    });
    await expect(
      service.reverseTransfer('c1', 'estorno-x', { reason: 'erro' }, admin),
    ).rejects.toThrow('o estorno não pode ser estornado');
  });

  it('conciliada com o extrato não estorna: pede para desfazer a conciliação antes', async () => {
    const { service, prisma } = build({
      matched: { bankAccount: { name: 'Banco A' } },
    });
    await expect(
      service.reverseTransfer('c1', 'tx-out', { reason: 'erro' }, admin),
    ).rejects.toThrow(
      'Esta transferência está conciliada com o extrato de Banco A. Desfaça a conciliação antes de estornar',
    );
    expect(prisma.transaction.create).not.toHaveBeenCalled();
  });

  it('o que veio da frente de caixa (uma ponta só) fica fora', async () => {
    const b = conta('acc-b', { kind: 'CASH' });
    const sangria = build({
      legs: [ponta('tx-fc', 'TRANSFER_INCOME', b, { linkedId: null })],
    });
    await expect(
      sangria.service.reverseTransfer('c1', 'tx-fc', { reason: 'erro' }, admin),
    ).rejects.toThrow('veio da frente de caixa');
    // O fechamento da frente: a entrada e a quebra com a mesma ligação
    const fechamento = build({
      legs: [
        ponta('tx-fc', 'TRANSFER_INCOME', b),
        ponta('tx-quebra', 'OUTCOME', b, { kind: 'SHORTAGE' }),
      ],
    });
    await expect(
      fechamento.service.reverseTransfer(
        'c1',
        'tx-fc',
        { reason: 'erro' },
        admin,
      ),
    ).rejects.toThrow('veio da frente de caixa');
  });

  it('a liquidação do cartão (com a taxa) fica fora, e o lançamento comum também', async () => {
    const a = conta('acc-a', { kind: 'CARD' });
    const b = conta('acc-b');
    const liquidacao = build({
      legs: [
        ponta('tx-out', 'TRANSFER_OUTCOME', a),
        ponta('tx-in', 'TRANSFER_INCOME', b),
        ponta('tx-taxa', 'OUTCOME', a, { kind: 'CARD_FEE' }),
      ],
    });
    await expect(
      liquidacao.service.reverseTransfer(
        'c1',
        'tx-out',
        { reason: 'erro' },
        admin,
      ),
    ).rejects.toThrow('A liquidação do cartão não é estornada por aqui');
    const comum = build({
      legs: [ponta('tx-baixa', 'INCOME', b, { linkedId: null })],
    });
    await expect(
      comum.service.reverseTransfer(
        'c1',
        'tx-baixa',
        { reason: 'erro' },
        admin,
      ),
    ).rejects.toThrow('Só a transferência entre contas é estornada por aqui');
  });

  it('lançamento de outra empresa não é encontrado', async () => {
    const { service } = build();
    await expect(
      service.reverseTransfer('c1', 'nao-existe', { reason: 'erro' }, admin),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('conta com controle de caixa e sem caixa aberto: avisa qual caixa abrir e não lança nada', async () => {
    const a = conta('acc-a');
    const b = conta('acc-b', { kind: 'CASH', cashControl: true });
    const { service, prisma } = build({
      legs: [
        ponta('tx-out', 'TRANSFER_OUTCOME', a),
        ponta('tx-in', 'TRANSFER_INCOME', b),
      ],
      register: null,
    });
    const tentativa = service.reverseTransfer(
      'c1',
      'tx-out',
      { reason: 'erro' },
      admin,
    );
    await expect(tentativa).rejects.toBeInstanceOf(BadRequestException);
    await expect(tentativa).rejects.toThrow(
      'Abra o caixa de Caixa antes de estornar',
    );
    expect(prisma.transaction.create).not.toHaveBeenCalled();
  });
});
