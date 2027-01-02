import { BadRequestException } from '@nestjs/common';
import * as ledger from './cash-ledger';
import {
  accountForMethod,
  cardInstallmentsOf,
  cardIntervalOf,
  ReceiptPart,
  recordSaleReceipt,
  resolveParts,
  splitCents,
} from './sale-receipt';

jest.mock('./cash-ledger', () => ({
  ...jest.requireActual('./cash-ledger'),
  postMovement: jest.fn(),
}));

/**
 * A conta que o sistema escolhe para a forma (CX-2, regra de 26/10/2026): a
 * tela de contas não marca mais uma "padrão". Dinheiro vai para a Caixa
 * Empresa (banco 000) e, sem ela, para o primeiro caixa físico; as outras
 * formas, para a primeira conta ativa que recebe a forma.
 */
describe('accountForMethod', () => {
  const tx = (drawers: unknown[], rule: unknown) =>
    ({
      bankAccount: { findMany: jest.fn().mockResolvedValue(drawers) },
      bankAccountCashControl: { findFirst: jest.fn().mockResolvedValue(rule) },
    }) as any;

  it('dinheiro vai para a Caixa Empresa, mesmo com caixa físico mais antigo', async () => {
    const db = tx(
      [
        { id: 'gaveta-2', bank: { code: '237' } },
        { id: 'caixa-empresa', bank: { code: '000' } },
      ],
      null,
    );
    await expect(accountForMethod(db, 'c-1', 'din', 'CASH')).resolves.toBe(
      'caixa-empresa',
    );
    expect(db.bankAccountCashControl.findFirst).not.toHaveBeenCalled();
  });

  it('sem a Caixa Empresa, dinheiro vai para o primeiro caixa físico', async () => {
    const db = tx([{ id: 'gaveta-2', bank: { code: '237' } }], null);
    await expect(accountForMethod(db, 'c-1', 'din', 'CASH')).resolves.toBe(
      'gaveta-2',
    );
  });

  it('as outras formas vão para a primeira conta ativa que recebe a forma', async () => {
    const db = tx([], { bankAccountId: 'bradesco' });
    await expect(accountForMethod(db, 'c-1', 'pix', 'PIX')).resolves.toBe(
      'bradesco',
    );
    expect(db.bankAccountCashControl.findFirst).toHaveBeenCalledWith({
      where: {
        paymentConditionId: 'pix',
        acceptIncomes: true,
        bankAccount: { companyId: 'c-1', isActive: true },
      },
      orderBy: { bankAccount: { createdAt: 'asc' } },
      select: { bankAccountId: true },
    });
  });

  it('sem conta que receba a forma, o recebimento pede a conta', async () => {
    const db = {
      ...tx([], null),
      paymentCondition: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: 'pix', name: 'Pix', paymentMethod: { code: 'PIX' } },
          ]),
      },
    } as any;
    await expect(
      resolveParts(
        db,
        'c-1',
        [{ method: 'PIX', paymentConditionId: 'pix', amount: 1000 }],
        { cashNeedsAccount: true },
      ),
    ).rejects.toThrow(
      new BadRequestException(
        'Escolha a conta do PIX: nenhuma conta ativa recebe essa forma em Contas bancárias',
      ),
    );
  });

  // VR-11 (16/11/2026): o balcão só recebe à vista, pelo tipo do cadastro
  it('boleto não é recebido no balcão, mesmo enviado como dinheiro', async () => {
    const db = {
      ...tx([], null),
      paymentCondition: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: 'bol', name: 'Boleto', paymentMethod: { code: 'BOL' } },
          ]),
      },
    } as any;
    await expect(
      resolveParts(
        db,
        'c-1',
        [{ method: 'CASH', paymentConditionId: 'bol', amount: 1000 }],
        { cashNeedsAccount: true },
      ),
    ).rejects.toThrow('A forma "Boleto" não é recebida no balcão');
  });

  it('a forma enviada precisa ser a do cadastro (cartão não entra como PIX)', async () => {
    const db = {
      ...tx([], null),
      paymentCondition: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'deb',
            name: 'Cartão de Débito',
            paymentMethod: { code: 'DEB' },
          },
        ]),
      },
    } as any;
    await expect(
      resolveParts(
        db,
        'c-1',
        [{ method: 'PIX', paymentConditionId: 'deb', amount: 1000 }],
        { cashNeedsAccount: true },
      ),
    ).rejects.toThrow('não é recebida no balcão');
  });
});

/**
 * O cartão parcelado no balcão (Maicol, 02/01/2027): o caixa recebe o valor
 * cheio e o a receber ganha uma parcela por mês, para conciliar quando o
 * dinheiro de cada uma cair.
 */
describe('cartão parcelado no balcão', () => {
  describe('as contas da divisão', () => {
    it('divide em centavos inteiros, com a diferença na última', () => {
      expect(splitCents(100000, 4)).toEqual([25000, 25000, 25000, 25000]);
      expect(splitCents(10000, 3)).toEqual([3333, 3333, 3334]);
      expect(splitCents(5000, 1)).toEqual([5000]);
    });

    it('só o cartão parcela; sem o número, é à vista', () => {
      expect(cardInstallmentsOf({ method: 'CARD', installments: 4 })).toBe(4);
      expect(cardInstallmentsOf({ method: 'CARD' })).toBe(1);
      expect(cardInstallmentsOf({ method: 'PIX', installments: 4 })).toBe(1);
      expect(cardInstallmentsOf({ method: 'CASH', installments: 2 })).toBe(1);
    });

    it('o intervalo é o do cadastro da forma; sem ele, 30 dias', () => {
      expect(cardIntervalOf({ dayInterval: 28 })).toBe(28);
      expect(cardIntervalOf({ dayInterval: 0 })).toBe(30);
      expect(cardIntervalOf({ dayInterval: null })).toBe(30);
      expect(cardIntervalOf(undefined)).toBe(30);
    });
  });

  describe('resolveParts', () => {
    const db = (
      condition: Record<string, unknown>,
      account: { id: string; kind: string } | null = {
        id: 'banco',
        kind: 'BANK',
      },
    ) =>
      ({
        paymentCondition: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'credito',
              name: 'Cartão de Crédito',
              paymentMethod: { code: 'CRD' },
              ...condition,
            },
          ]),
        },
        bankAccount: {
          findFirst: jest.fn().mockResolvedValue(account),
          findUnique: jest.fn().mockResolvedValue(account),
          findMany: jest.fn().mockResolvedValue([]),
        },
        bankAccountCashControl: {
          findFirst: jest.fn().mockResolvedValue(null),
        },
      }) as any;
    const card = (extra: Partial<ReceiptPart> = {}): ReceiptPart => ({
      method: 'CARD',
      paymentConditionId: 'credito',
      bankAccountId: 'banco',
      amount: 100000,
      ...extra,
    });

    it('recusa mais parcelas do que a forma aceita', async () => {
      await expect(
        resolveParts(
          db({ acceptInstallments: true, maxInstallments: 3 }),
          'c-1',
          [card({ installments: 4 })],
          { cashNeedsAccount: true },
        ),
      ).rejects.toThrow('A forma "Cartão de Crédito" aceita até 3 parcelas');
    });

    it('recusa parcelar na forma que não aceita parcelas', async () => {
      await expect(
        resolveParts(
          db({ acceptInstallments: false, maxInstallments: 12 }),
          'c-1',
          [card({ installments: 2 })],
          { cashNeedsAccount: true },
        ),
      ).rejects.toThrow('A forma "Cartão de Crédito" não aceita parcelar');
    });

    it('recusa parcela de menos de um centavo', async () => {
      await expect(
        resolveParts(
          db({ acceptInstallments: true, maxInstallments: 12 }),
          'c-1',
          [card({ installments: 4, amount: 3 })],
          { cashNeedsAccount: true },
        ),
      ).rejects.toThrow('O valor no cartão é menor que o número de parcelas');
    });

    it('parcelado em banco: as parcelas ficam provisionadas', async () => {
      await expect(
        resolveParts(
          db({ acceptInstallments: true, maxInstallments: 12 }),
          'c-1',
          [card({ installments: 4 })],
          { cashNeedsAccount: false },
        ),
      ).resolves.toEqual([card({ installments: 4, provisioned: true })]);
    });

    it('parcelado na operadora: segue a FC-10, sem provisionar', async () => {
      const [part] = await resolveParts(
        db(
          { acceptInstallments: true, maxInstallments: 12 },
          { id: 'banco', kind: 'CARD' },
        ),
        'c-1',
        [card({ installments: 4 })],
        { cashNeedsAccount: false },
      );
      expect(part.provisioned).toBeUndefined();
      expect(part.installments).toBe(4);
    });

    it('à vista não provisiona, nem quando a marca vem de fora', async () => {
      const [part] = await resolveParts(
        db({ acceptInstallments: true, maxInstallments: 12 }),
        'c-1',
        [card({ provisioned: true })],
        { cashNeedsAccount: false },
      );
      expect(part.provisioned).toBeUndefined();
    });
  });

  describe('recordSaleReceipt', () => {
    const date = new Date('2027-01-02T15:00:00Z');
    const postMovement = ledger.postMovement as jest.Mock;

    beforeEach(() => postMovement.mockReset().mockResolvedValue({ id: 'mov' }));

    function setup({
      kind = 'BANK',
      rule = null as { id: string } | null,
      dayInterval = 30 as number | null,
    } = {}) {
      const created: Record<string, any>[] = [];
      const tx = {
        receivable: {
          findFirst: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({ id: 'titulo' }),
          update: jest.fn(),
          findUnique: jest.fn().mockResolvedValue({ notes: null }),
        },
        receivableInstallment: {
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn(async ({ data }) => {
            created.push(data);
            return { id: `parcela-${created.length}` };
          }),
          aggregate: jest.fn(async () => ({
            _sum: {
              amount: created
                .filter((row) => row.status !== 'PENDING')
                .reduce((sum, row) => sum + row.amount, 0),
            },
          })),
          count: jest.fn(async () => created.length),
          update: jest.fn(),
          delete: jest.fn(),
        },
        paymentCondition: {
          findMany: jest
            .fn()
            .mockResolvedValue([
              { id: 'credito', name: 'Cartão de Crédito', dayInterval },
            ]),
        },
        bankAccount: {
          findUnique: jest.fn().mockResolvedValue({ name: 'Banco Azul', kind }),
        },
        bankAccountCashControl: {
          findFirst: jest.fn().mockResolvedValue(rule),
        },
      };
      const record = (
        parts: ReceiptPart[],
        mode: 'drawer' | 'direct',
        total = parts.reduce((sum, part) => sum + part.amount, 0),
      ) =>
        recordSaleReceipt(tx as any, {
          companyId: 'c-1',
          quotationId: 'orc-1',
          clientId: null,
          reference: 'V-7',
          total,
          parts,
          mode,
          date,
          actor: { id: 'u1', name: 'Caixa' },
        });
      const notes = () =>
        tx.receivable.update.mock.calls
          .map(([args]) => args.data.notes)
          .filter(Boolean)
          .join('\n');
      return { tx, created, record, notes };
    }

    const card = (extra: Partial<ReceiptPart> = {}): ReceiptPart => ({
      method: 'CARD',
      paymentConditionId: 'credito',
      bankAccountId: 'banco',
      amount: 100000,
      ...extra,
    });
    const day = (value: Date) => value.toISOString().slice(0, 10);

    it('cobrar na hora em 4x: quatro parcelas provisionadas, uma por mês', async () => {
      const { created, record, tx, notes } = setup();
      await record([card({ installments: 4, provisioned: true })], 'direct');

      expect(created.map((row) => row.amount)).toEqual([
        25000, 25000, 25000, 25000,
      ]);
      expect(created.map((row) => row.paidAmount)).toEqual([
        25000, 25000, 25000, 25000,
      ]);
      expect(created.map((row) => row.installmentNumber)).toEqual([1, 2, 3, 4]);
      expect(created.map((row) => day(row.dueDate))).toEqual([
        '2027-02-01',
        '2027-03-03',
        '2027-04-02',
        '2027-05-02',
      ]);
      expect(created.every((row) => row.status === 'PROVISIONED')).toBe(true);
      // O caixa recebeu tudo no dia da venda
      expect(created.every((row) => row.provisionDate === date)).toBe(true);
      expect(created.every((row) => row.paidDate === undefined)).toBe(true);
      expect(created.every((row) => row.bankAccountId === 'banco')).toBe(true);
      // O título fica quitado e com as quatro parcelas
      expect(tx.receivable.update).toHaveBeenLastCalledWith({
        where: { id: 'titulo' },
        data: { installmentQty: 4, status: 'PAID' },
      });
      expect(notes()).toContain(
        'Cartão em 4 parcelas: R$\u00a01.000,00 recebidos em Cartão de Crédito, em 02/01/2027.',
      );
      expect(notes()).toContain('ficaram Provisionadas na conta Banco Azul.');
      expect(notes()).toContain('pelo botão Compensar ou pela conciliação');
      expect(postMovement).not.toHaveBeenCalled();
    });

    it('a conta que compensa sozinha na data diz isso na nota', async () => {
      const { record, notes, tx } = setup({ rule: { id: 'regra' } });
      await record([card({ installments: 2, provisioned: true })], 'direct');
      expect(tx.bankAccountCashControl.findFirst).toHaveBeenCalledWith({
        where: {
          bankAccountId: 'banco',
          paymentConditionId: 'credito',
          acceptIncomes: true,
          incomeType: 'PROVISION',
          autoCompensate: true,
        },
        select: { id: true },
      });
      expect(notes()).toContain(
        'Cada parcela vira Paga sozinha na data do vencimento dela',
      );
    });

    it('a divisão que não fecha põe a diferença na última parcela', async () => {
      const { created, record } = setup();
      await record(
        [card({ installments: 3, amount: 10000, provisioned: true })],
        'direct',
      );
      expect(created.map((row) => row.amount)).toEqual([3333, 3333, 3334]);
    });

    it('os vencimentos seguem o intervalo do cadastro da forma', async () => {
      const { created, record } = setup({ dayInterval: 15 });
      await record([card({ installments: 2, provisioned: true })], 'direct');
      expect(created.map((row) => day(row.dueDate))).toEqual([
        '2027-01-17',
        '2027-02-01',
      ]);
    });

    it('frente de caixa em banco: provisionadas, fora do fechamento', async () => {
      const { created, record } = setup();
      await record([card({ installments: 4, provisioned: true })], 'drawer');
      expect(created).toHaveLength(4);
      expect(created.every((row) => row.status === 'PROVISIONED')).toBe(true);
    });

    it('frente de caixa na operadora: pagas, o valor vai cheio no fechamento', async () => {
      const { created, record, notes, tx } = setup({ kind: 'CARD' });
      await record([card({ installments: 4 })], 'drawer');
      expect(created.map((row) => row.status)).toEqual([
        'PAID',
        'PAID',
        'PAID',
        'PAID',
      ]);
      expect(created.every((row) => row.paidDate === date)).toBe(true);
      expect(created.map((row) => day(row.dueDate))).toEqual([
        '2027-02-01',
        '2027-03-03',
        '2027-04-02',
        '2027-05-02',
      ]);
      expect(notes()).toContain('ficaram Pagas.');
      expect(notes()).toContain('liquidação do cartão');
      // A operadora não tem "Compensar sozinho": nem consulta a regra
      expect(tx.bankAccountCashControl.findFirst).not.toHaveBeenCalled();
    });

    it('à vista continua uma parcela só, no dia da venda e sem nota', async () => {
      const { created, record, notes, tx } = setup();
      await record([card()], 'drawer');
      expect(created).toHaveLength(1);
      expect(created[0]).toMatchObject({
        amount: 100000,
        status: 'PAID',
        dueDate: date,
        paidDate: date,
      });
      expect(notes()).toBe('');
      expect(tx.paymentCondition.findMany).not.toHaveBeenCalled();
    });

    it('dinheiro mais cartão em 3x: uma parcela do dinheiro e três do cartão', async () => {
      const { created, record } = setup();
      await record(
        [
          {
            method: 'CASH',
            paymentConditionId: 'dinheiro',
            bankAccountId: 'caixa',
            amount: 40000,
          },
          card({ installments: 3, amount: 60000, provisioned: true }),
        ],
        'direct',
      );
      expect(created.map((row) => [row.status, row.amount])).toEqual([
        ['PAID', 40000],
        ['PROVISIONED', 20000],
        ['PROVISIONED', 20000],
        ['PROVISIONED', 20000],
      ]);
      // Só o dinheiro entra na conta na hora
      expect(postMovement).toHaveBeenCalledTimes(1);
      expect(postMovement).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ bankAccountId: 'caixa', amount: 40000 }),
      );
    });

    it('o sinal em 2x deixa o resto da venda em aberto', async () => {
      const { created, record, tx } = setup();
      await record(
        [card({ installments: 2, amount: 30000, provisioned: true })],
        'drawer',
        100000,
      );
      expect(created.map((row) => [row.status, row.amount])).toEqual([
        ['PROVISIONED', 15000],
        ['PROVISIONED', 15000],
        ['PENDING', 70000],
      ]);
      expect(tx.receivable.update).toHaveBeenLastCalledWith({
        where: { id: 'titulo' },
        data: { installmentQty: 3, status: 'PENDING' },
      });
    });
  });
});
