import { suspiciousOf, TitleEvent } from './suspicious';

const at = (text: string) => new Date(text);
const day = (text: string) => new Date(`${text}T00:00:00.000Z`);

const event = (
  over: Partial<Omit<TitleEvent, 'title'>> & {
    title?: Partial<TitleEvent['title']>;
  },
): TitleEvent => ({
  id: 'h1',
  side: 'payable',
  action: 'CREATE',
  // 24/12/2026, 15h em São Paulo
  at: at('2026-12-24T18:00:00.000Z'),
  userId: 'u1',
  userName: 'Fulano',
  metadata: null,
  ...over,
  title: {
    id: 't1',
    description: 'Frete',
    referenceDate: day('2026-12-24'),
    firstDueDate: day('2026-12-30'),
    totalAmount: 50000,
    installmentQty: 1,
    manual: true,
    partyName: 'Transportadora',
    supplierCreatedAt: null,
    paidOnCreate: null,
    history: [],
    ...over.title,
  },
});

const kindsOf = (events: TitleEvent[], cash: string[] = []) =>
  suspiciousOf(events, new Set(cash)).map((alert) => alert.kind);

describe('ações a conferir (24/12/2026)', () => {
  it('lançamento do dia, com vencimento próximo, não avisa', () => {
    expect(kindsOf([event({})])).toEqual([]);
  });

  it('lançamento com data antiga ou muito à frente', () => {
    const old = suspiciousOf(
      [event({ title: { referenceDate: day('2025-12-20') } })],
      new Set(),
    );
    expect(old.map((alert) => alert.kind)).toEqual(['old_date']);
    expect(old[0].date).toBe('2025-12-20T00:00:00.000Z');
    expect(old[0].key).toBe('old_date:h1');
    // 60 dias cravados ainda não avisa
    expect(
      kindsOf([event({ title: { referenceDate: day('2026-10-25') } })]),
    ).toEqual([]);
    expect(
      kindsOf([event({ title: { firstDueDate: day('2028-01-10') } })]),
    ).toEqual(['far_date']);
    // Parcelado longo é normal: só a competência conta
    expect(
      kindsOf([
        event({
          title: { firstDueDate: day('2028-01-10'), installmentQty: 36 },
        }),
      ]),
    ).toEqual([]);
  });

  it('o título da venda não entra nas regras de lançamento', () => {
    expect(
      kindsOf([
        event({
          side: 'receivable',
          title: { manual: false, referenceDate: day('2025-01-01') },
        }),
      ]),
    ).toEqual([]);
  });

  it('baixa com data antiga ou futura', () => {
    const pay = (paidDate: string) =>
      event({
        action: 'PAY_INSTALLMENT',
        metadata: { paidDate, paidAmount: 30000 },
      });
    expect(kindsOf([pay('2026-12-23')])).toEqual([]);
    expect(kindsOf([pay('2026-11-24')])).toEqual([]);
    const old = suspiciousOf([pay('2026-11-20')], new Set());
    expect(old.map((alert) => alert.kind)).toEqual(['payment_date']);
    expect(old[0].amount).toBe(30000);
    expect(kindsOf([pay('2026-12-27')])).toEqual(['payment_date']);
  });

  it('fornecedor cadastrado no dia do pagamento', () => {
    const paid = event({
      action: 'PAY_INSTALLMENT',
      metadata: { paidDate: '2026-12-24', paymentConditionId: 'dinheiro' },
      // 23h de 23/12 em São Paulo é outro dia
      title: { supplierCreatedAt: at('2026-12-24T12:00:00.000Z') },
    });
    expect(kindsOf([paid], ['dinheiro'])).toEqual(['new_supplier_paid']);
    expect(
      kindsOf([
        {
          ...paid,
          title: {
            ...paid.title,
            supplierCreatedAt: at('2026-12-24T02:00:00.000Z'),
          },
        },
      ]),
    ).toEqual([]);
  });

  it('criada e paga em dinheiro no mesmo dia pela mesma pessoa', () => {
    const paid = (userId: string, condition: string) =>
      event({
        action: 'PAY_INSTALLMENT',
        metadata: { paidDate: '2026-12-24', paymentConditionId: condition },
        title: {
          history: [
            { action: 'CREATE', userId, at: at('2026-12-24T13:00:00.000Z') },
          ],
        },
      });
    expect(kindsOf([paid('u1', 'dinheiro')], ['dinheiro'])).toEqual([
      'same_day_cash',
    ]);
    expect(kindsOf([paid('u1', 'pix')], ['dinheiro'])).toEqual([]);
    expect(kindsOf([paid('u2', 'dinheiro')], ['dinheiro'])).toEqual([]);
  });

  it('lançada já paga vale como lançar e pagar', () => {
    const created = (supplierCreatedAt: Date | null) =>
      event({
        title: {
          supplierCreatedAt,
          paidOnCreate: { paymentConditionId: 'dinheiro', amount: 50000 },
        },
      });
    expect(kindsOf([created(null)], ['dinheiro'])).toEqual(['same_day_cash']);
    expect(kindsOf([created(null)])).toEqual([]);
    expect(kindsOf([created(at('2026-12-24T12:00:00.000Z'))])).toEqual([
      'new_supplier_paid',
    ]);
  });

  it('baixa desfeita e cancelamento depois de pago', () => {
    expect(
      kindsOf([
        event({ action: 'UNDO_PAYMENT', metadata: { revertedAmount: 100 } }),
      ]),
    ).toEqual(['undo_payment']);
    const cancel = (history: TitleEvent['title']['history']) =>
      event({ action: 'CANCEL', title: { history } });
    const paid = {
      action: 'PAY_INSTALLMENT',
      userId: 'u1',
      at: at('2026-12-20T12:00:00.000Z'),
    };
    const undone = {
      action: 'UNDO_PAYMENT',
      userId: 'u1',
      at: at('2026-12-21T12:00:00.000Z'),
    };
    expect(kindsOf([cancel([])])).toEqual([]);
    expect(kindsOf([cancel([paid])])).toEqual(['canceled_after_paid']);
    expect(kindsOf([cancel([paid, undone])])).toEqual([]);
  });
});

describe('transferReversalAlert (o estorno da transferência entre contas, 30/12/2026)', () => {
  it('vira aviso com quem fez, as contas, o motivo e o valor', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { transferReversalAlert } = require('./suspicious');
    const alert = transferReversalAlert({
      id: 'estorno-1',
      createdAt: new Date('2026-12-30T15:00:00Z'),
      amount: 100,
      description: 'Estorno · Transferência para Caixa (PIX)',
      reason: 'lançado em dobro',
      responsibleId: 'u1',
      responsibleName: 'Ana',
      accountName: 'Banco A',
    });
    expect(alert).toEqual({
      key: 'transfer_reversed:estorno-1',
      kind: 'transfer_reversed',
      side: 'transfer',
      at: '2026-12-30T15:00:00.000Z',
      userId: 'u1',
      userName: 'Ana',
      titleId: '',
      description: 'Banco A · Transferência para Caixa (PIX)',
      partyName: 'motivo: lançado em dobro',
      amount: 100,
      date: null,
    });
  });
});
