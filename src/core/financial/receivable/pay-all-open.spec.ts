import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from 'nestjs-prisma';
import { FinancialHistoryService } from '../history/history.service';
import { BaseTransactionService } from '../utils/base-transaction.service';
import { DEPOSIT_ABOVE_RECEIVED, DEPOSIT_REQUIRED } from './card-fee';
import { ReceivableService } from './receivable.service';

/**
 * O cartão parcelado (Maicol, 01/01/2027): o cliente passa o cartão uma vez
 * só, e a baixa de uma parcela leva junto as outras parcelas em aberto do
 * título. Nenhuma fica em aberto para vencer, e as Observações do título
 * explicam o que aconteceu.
 */
describe('Baixa de todas as parcelas em aberto do título', () => {
  let service: ReceivableService;
  let payInstallment: jest.SpyInstance;

  const prisma = {
    receivableInstallment: { findFirst: jest.fn(), findMany: jest.fn() },
    bankAccountCashControl: { findFirst: jest.fn() },
    receivable: { findUnique: jest.fn(), update: jest.fn() },
  };

  const due = (day: string) => new Date(`${day}T00:00:00.000Z`);
  const open = [
    {
      id: 'p1',
      installmentNumber: 1,
      amount: 25000,
      additionalFee: 0,
      dueDate: due('2027-01-01'),
    },
    {
      id: 'p2',
      installmentNumber: 2,
      amount: 25000,
      additionalFee: 0,
      dueDate: due('2027-02-01'),
    },
    {
      id: 'p3',
      installmentNumber: 3,
      amount: 25000,
      additionalFee: null,
      dueDate: due('2027-03-01'),
    },
    {
      id: 'p4',
      installmentNumber: 4,
      amount: 25000,
      additionalFee: 0,
      dueDate: due('2027-04-01'),
    },
  ];
  const dto = {
    allOpen: true,
    amount: 100000,
    paidDate: '2027-01-01T15:10:00.000Z',
    paymentConditionId: 'cond-cartao',
    bankAccountId: 'conta-banco',
  };
  const rule = (over: Record<string, unknown> = {}) => ({
    incomeType: 'PROVISION',
    autoCompensate: true,
    // Ligada em 01/01/2027, antes da baixa
    autoCompensateSince: new Date('2027-01-01T12:00:00.000Z'),
    paymentCondition: { name: 'Cartão de Crédito' },
    bankAccount: { name: 'Banco Sicredi' },
    ...over,
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReceivableService,
        { provide: PrismaService, useValue: prisma },
        { provide: FinancialHistoryService, useValue: {} },
        { provide: BaseTransactionService, useValue: {} },
      ],
    }).compile();
    service = module.get(ReceivableService);
    payInstallment = jest
      .spyOn(service, 'payInstallment')
      .mockImplementation(async (id: string) => ({
        message: 'Parcela paga com sucesso.',
        installment: { id } as any,
      }));

    prisma.receivableInstallment.findFirst.mockResolvedValue({
      receivableId: 'titulo-1',
    });
    prisma.receivableInstallment.findMany.mockResolvedValue(open);
    prisma.bankAccountCashControl.findFirst.mockResolvedValue(rule());
    prisma.receivable.findUnique.mockResolvedValue({ notes: null });
    prisma.receivable.update.mockResolvedValue({});
  });

  const call = (over: Record<string, unknown> = {}, id = 'p1') =>
    service.payAllOpenInstallments(
      id,
      { ...dto, ...over } as any,
      'user-7',
      'Ana',
    );

  it('baixa cada parcela em aberto pelo valor dela, na ordem, pela regra de sempre', async () => {
    const result = await call();
    expect(prisma.receivableInstallment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { receivableId: 'titulo-1', status: 'PENDING' },
        orderBy: { installmentNumber: 'asc' },
      }),
    );
    expect(payInstallment).toHaveBeenCalledTimes(4);
    expect(payInstallment.mock.calls.map((args) => args[0])).toEqual([
      'p1',
      'p2',
      'p3',
      'p4',
    ]);
    for (const args of payInstallment.mock.calls) {
      expect(args[1]).toEqual({
        paidDate: dto.paidDate,
        paymentConditionId: 'cond-cartao',
        bankAccountId: 'conta-banco',
        amount: 25000,
      });
      expect(args.slice(2)).toEqual(['user-7', 'Ana', { batch: true }]);
    }
    expect(result).toMatchObject({
      message: '4 parcelas baixadas com sucesso.',
      settled: 4,
      installment: { id: 'p1' },
    });
  });

  it('vale de qualquer parcela do título: quem clicou na 3ª também leva as outras', async () => {
    const result = await call({}, 'p3');
    expect(payInstallment).toHaveBeenCalledTimes(4);
    expect(result).toMatchObject({ installment: { id: 'p3' }, settled: 4 });
  });

  it('o valor da parcela conta o acréscimo, em centavos inteiros', async () => {
    prisma.receivableInstallment.findMany.mockResolvedValue([
      { ...open[0], amount: 9135.4437, additionalFee: 0 },
      { ...open[1], amount: 10000, additionalFee: 500 },
    ]);
    await call({ amount: 19635 });
    expect(payInstallment.mock.calls.map((args) => args[1].amount)).toEqual([
      9135, 10500,
    ]);
  });

  it('a nota das observações explica: provisionadas, viram pagas sozinhas na data', async () => {
    await call();
    expect(prisma.bankAccountCashControl.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          bankAccountId: 'conta-banco',
          paymentCondition: { id: 'cond-cartao' },
        },
      }),
    );
    const update = prisma.receivable.update.mock.calls[0][0];
    expect(update.where).toEqual({ id: 'titulo-1' });
    expect(update.data.notes).toMatch(
      /^\[\d{2}\/\d{2}\/\d{4} às \d{2}:\d{2}\] Baixa de todas as parcelas: as 4 parcelas em aberto foram recebidas juntas em Cartão de Crédito, em 01\/01\/2027, e ficaram Provisionadas na conta Banco Sicredi\. Cada parcela vira Paga sozinha na data do vencimento dela/,
    );
    expect(update.data.notes).toContain(
      'opção "Compensar sozinho na data" da conta',
    );
  });

  it('a nota entra depois das observações que o título já tinha', async () => {
    prisma.receivable.findUnique.mockResolvedValue({
      notes: 'Cliente pediu nota fiscal.',
    });
    await call();
    const { notes } = prisma.receivable.update.mock.calls[0][0].data;
    expect(notes.startsWith('Cliente pediu nota fiscal.\n[')).toBe(true);
  });

  it('a nota não promete o que não vai acontecer: parcela de antes de a opção ser ligada fica para o Compensar', async () => {
    // A opção foi ligada em 10/01/2027; a baixa, lançada depois, com a data
    // de 28/12/2026. A parcela 1 (vence 01/01) é de antes; as outras, não
    prisma.bankAccountCashControl.findFirst.mockResolvedValue(
      rule({ autoCompensateSince: new Date('2027-01-10T15:00:00.000Z') }),
    );
    await call({ paidDate: '2026-12-28T15:00:00.000Z' });
    const { notes } = prisma.receivable.update.mock.calls[0][0].data;
    expect(notes).toContain(
      'Cada parcela vira Paga sozinha na data do vencimento dela',
    );
    expect(notes).toContain(
      'A opção foi ligada em 10/01/2027 e vale dessa data em diante: a parcela 1, que é de antes, vira Paga quando for compensada, pelo botão Compensar ou pela conciliação.',
    );
  });

  it('todas as parcelas de antes de a opção ser ligada: a nota não fala em virar paga sozinha', async () => {
    prisma.bankAccountCashControl.findFirst.mockResolvedValue(
      rule({ autoCompensateSince: new Date('2027-06-01T15:00:00.000Z') }),
    );
    await call();
    const { notes } = prisma.receivable.update.mock.calls[0][0].data;
    expect(notes).not.toContain('sozinha');
    expect(notes).toContain(
      'A opção "Compensar sozinho na data" da conta foi ligada em 01/06/2027 e vale dessa data em diante: estas parcelas são de antes, e cada uma vira Paga quando for compensada, pelo botão Compensar ou pela conciliação.',
    );
  });

  it('baixa com data depois do vencimento: vale o dia da baixa, e a parcela entra', async () => {
    // Parcela 1 venceu em 01/01; a opção é de 05/01 e a baixa, de 06/01:
    // todas ficam pagas sozinhas (a 1ª, no dia da baixa)
    prisma.bankAccountCashControl.findFirst.mockResolvedValue(
      rule({ autoCompensateSince: new Date('2027-01-05T15:00:00.000Z') }),
    );
    await call({ paidDate: '2027-01-06T15:00:00.000Z' });
    const { notes } = prisma.receivable.update.mock.calls[0][0].data;
    expect(notes).toContain(
      'Cada parcela vira Paga sozinha na data do vencimento dela',
    );
    expect(notes).not.toContain('de antes');
  });

  it('conta que só provisiona: a nota diz que esperam o Compensar ou a conciliação', async () => {
    prisma.bankAccountCashControl.findFirst.mockResolvedValue(
      rule({ autoCompensate: false }),
    );
    await call();
    const { notes } = prisma.receivable.update.mock.calls[0][0].data;
    expect(notes).toContain('pelo botão Compensar ou pela conciliação');
    expect(notes).not.toContain('sozinha');
  });

  it('conta que compensa na baixa: o total que caiu reparte a taxa entre as parcelas e a nota diz que ficaram pagas', async () => {
    prisma.bankAccountCashControl.findFirst.mockResolvedValue(
      rule({ incomeType: 'PAYSOFF', autoCompensate: false }),
    );
    // R$ 1.000,00 recebidos, R$ 940,00 na conta: R$ 60,00 de taxa
    await call({ deposited: 94000, feeSupplierId: 'cielo' });
    for (const args of payInstallment.mock.calls) {
      expect(args[1]).toMatchObject({
        amount: 25000,
        deposited: 23500,
        feeSupplierId: 'cielo',
      });
    }
    const { notes } = prisma.receivable.update.mock.calls[0][0].data;
    expect(notes).toContain('e ficaram Pagas.');
    expect(notes).toContain(
      'A taxa da operadora (R$\u00a060,00) saiu como despesa.',
    );
  });

  it('a taxa que não divide certo fecha na última parcela', async () => {
    prisma.receivableInstallment.findMany.mockResolvedValue([
      { ...open[0], amount: 3333 },
      { ...open[1], amount: 3333 },
      { ...open[2], amount: 3334, additionalFee: 0 },
    ]);
    await call({ amount: 10000, deposited: 9000 });
    const deposited = payInstallment.mock.calls.map(
      (args) => args[1].deposited,
    );
    expect(deposited).toEqual([3000, 3000, 3000]);
    expect(deposited.reduce((sum, value) => sum + value, 0)).toBe(9000);
  });

  it('caiu o valor cheio: nenhuma parcela leva taxa', async () => {
    await call({ deposited: 100000 });
    for (const args of payInstallment.mock.calls) {
      expect(args[1].deposited).toBeUndefined();
    }
  });

  it('só uma parcela em aberto: é a baixa de sempre, com a nota dela', async () => {
    prisma.receivableInstallment.findMany.mockResolvedValue([open[3]]);
    await call({ amount: 25000, deposited: 24000, feeSupplierId: 'x' }, 'p4');
    expect(payInstallment).toHaveBeenCalledTimes(1);
    expect(payInstallment).toHaveBeenCalledWith(
      'p4',
      {
        paidDate: dto.paidDate,
        paymentConditionId: 'cond-cartao',
        bankAccountId: 'conta-banco',
        amount: 25000,
        deposited: 24000,
        feeSupplierId: 'x',
      },
      'user-7',
      'Ana',
    );
    // A nota do conjunto não é escrita: a baixa comum cuida da dela
    expect(prisma.receivable.update).not.toHaveBeenCalled();
  });

  describe('o que é recusado antes de qualquer baixa', () => {
    afterEach(() => {
      expect(payInstallment).not.toHaveBeenCalled();
      expect(prisma.receivable.update).not.toHaveBeenCalled();
    });

    it('com diferença a lançar: uma parcela por vez', async () => {
      await expect(call({ difference: -500 })).rejects.toThrow(
        'Para baixar todas as parcelas de uma vez, o valor recebido precisa ser o total delas. Com diferença a lançar, baixe uma parcela por vez.',
      );
      await expect(call({ differenceNatureId: 'n-1' })).rejects.toThrow(
        BadRequestException,
      );
    });

    it('parcela que não existe', async () => {
      prisma.receivableInstallment.findFirst.mockResolvedValue(null);
      await expect(call()).rejects.toThrow(NotFoundException);
    });

    it('a parcela clicada já não está em aberto', async () => {
      prisma.receivableInstallment.findMany.mockResolvedValue(open.slice(1));
      await expect(call({ amount: 75000 })).rejects.toThrow(
        'Esta parcela não está mais em aberto. Atualize a tela e tente de novo.',
      );
    });

    it('a soma que a tela mostrou não é mais a das parcelas em aberto', async () => {
      await expect(call({ amount: 75000 })).rejects.toThrow(
        'As parcelas em aberto deste título mudaram. Atualize a tela e tente de novo.',
      );
    });

    it('parcela em aberto sem valor', async () => {
      prisma.receivableInstallment.findMany.mockResolvedValue([
        open[0],
        { ...open[1], amount: 0 },
      ]);
      await expect(call({ amount: 25000 })).rejects.toThrow(
        'Este título tem parcela em aberto sem valor: baixe uma parcela por vez.',
      );
    });

    it('valor que caiu na conta zerado ou maior que o recebido', async () => {
      await expect(call({ deposited: 0 })).rejects.toThrow(DEPOSIT_REQUIRED);
      await expect(call({ deposited: 100001 })).rejects.toThrow(
        DEPOSIT_ABOVE_RECEIVED,
      );
    });

    it('taxa que come uma parcela inteira', async () => {
      prisma.receivableInstallment.findMany.mockResolvedValue([
        { ...open[0], amount: 1 },
        { ...open[1], amount: 1 },
      ]);
      await expect(call({ amount: 2, deposited: 1 })).rejects.toThrow(
        'O valor que caiu na conta é baixo demais para repartir a taxa entre as parcelas: baixe uma parcela por vez.',
      );
    });
  });

  it('a recusa da primeira parcela sobe como veio: nada foi baixado', async () => {
    payInstallment.mockRejectedValueOnce(
      new BadRequestException(
        'Abra o caixa de Banco Sicredi do dia 01/01/2027 (a data informada) antes de dar baixa',
      ),
    );
    await expect(call()).rejects.toThrow(
      'Abra o caixa de Banco Sicredi do dia 01/01/2027 (a data informada) antes de dar baixa',
    );
    expect(payInstallment).toHaveBeenCalledTimes(1);
    expect(prisma.receivable.update).not.toHaveBeenCalled();
  });

  it('se uma parcela falhar no meio, a mensagem diz quantas entraram e qual ficou', async () => {
    payInstallment
      .mockResolvedValueOnce({ message: 'ok', installment: { id: 'p1' } })
      .mockResolvedValueOnce({ message: 'ok', installment: { id: 'p2' } })
      .mockRejectedValueOnce(new BadRequestException('banco fora do ar'));
    await expect(call()).rejects.toThrow(
      'Foram baixadas 2 de 4 parcelas. A parcela 3 não foi baixada: banco fora do ar',
    );
    expect(payInstallment).toHaveBeenCalledTimes(3);
  });

  it('e as Observações dizem o que entrou e o que ficou em aberto', async () => {
    payInstallment
      .mockResolvedValueOnce({ message: 'ok', installment: { id: 'p1' } })
      .mockResolvedValueOnce({ message: 'ok', installment: { id: 'p2' } })
      .mockRejectedValueOnce(new BadRequestException('banco fora do ar.'));
    await expect(call()).rejects.toThrow('Foram baixadas 2 de 4 parcelas');
    expect(prisma.receivable.update).toHaveBeenCalledTimes(1);
    expect(prisma.receivable.update.mock.calls[0][0].data.notes).toContain(
      'Baixa de todas as parcelas interrompida: as parcelas 1 e 2 foram recebidas em Cartão de Crédito, em 01/01/2027, e ficaram Provisionadas na conta Banco Sicredi. A parcela 3 não foi baixada (banco fora do ar). As parcelas 3 e 4 continuam em aberto.',
    );
  });

  it('parou na última, na conta que compensa na baixa: uma ficou em aberto', async () => {
    prisma.receivableInstallment.findMany.mockResolvedValue(open.slice(0, 2));
    prisma.bankAccountCashControl.findFirst.mockResolvedValue(
      rule({ incomeType: 'PAYSOFF', autoCompensate: false }),
    );
    payInstallment
      .mockResolvedValueOnce({ message: 'ok', installment: { id: 'p1' } })
      // Um erro sem mensagem: a nota não inventa o motivo
      .mockRejectedValueOnce(new Error(''));
    await expect(call({ amount: 50000 })).rejects.toThrow(
      'Foram baixadas 1 de 2 parcelas',
    );
    expect(prisma.receivable.update.mock.calls[0][0].data.notes).toContain(
      'Baixa de todas as parcelas interrompida: a parcela 1 foi recebida em Cartão de Crédito, em 01/01/2027, e ficou Paga na conta Banco Sicredi. A parcela 2 não foi baixada. Ela continua em aberto.',
    );
  });

  it('a nota da baixa interrompida que não gravar não muda a mensagem', async () => {
    prisma.receivable.update.mockRejectedValue(new Error('x'));
    payInstallment
      .mockResolvedValueOnce({ message: 'ok', installment: { id: 'p1' } })
      .mockRejectedValueOnce(new BadRequestException('banco fora do ar'));
    await expect(call()).rejects.toThrow(
      'Foram baixadas 1 de 4 parcelas. A parcela 2 não foi baixada: banco fora do ar',
    );
  });

  it('a nota que não gravar não desfaz a baixa', async () => {
    prisma.receivable.update.mockRejectedValue(new Error('x'));
    await expect(call()).resolves.toMatchObject({ settled: 4 });
  });

  it('nem a regra que não der para ler desfaz a baixa: só a nota fica sem escrever', async () => {
    prisma.bankAccountCashControl.findFirst.mockRejectedValue(new Error('x'));
    await expect(call()).resolves.toMatchObject({ settled: 4 });
    expect(payInstallment).toHaveBeenCalledTimes(4);
    expect(prisma.receivable.update).not.toHaveBeenCalled();
  });
});
