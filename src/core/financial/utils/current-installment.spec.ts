import {
  CURRENT_INSTALLMENT_SELECT,
  currentInstallmentView,
} from './current-installment';

describe('a parcela da linha, igual no Fluxo e nas listas de contas (01/01/2027)', () => {
  const card = { id: 'pc-credito', name: 'Cartão de crédito' };
  const account = {
    id: 'conta-1',
    name: 'Operadora',
    bank: { id: 'banco-1', name: 'Banco' },
  };
  const row = (overrides: Record<string, unknown> = {}) => ({
    id: 'parcela-1',
    installmentNumber: 2,
    amount: 10000,
    additionalFee: 500,
    paidAmount: null,
    dueDate: new Date('2027-02-10T03:00:00Z'),
    paidDate: null,
    provisionDate: null,
    paymentCondition: card,
    bankAccount: null,
    ...overrides,
  });

  it('a parcela em aberto leva a forma de pagamento: a coluna da lista e a janela da baixa a usam', () => {
    expect(currentInstallmentView(row(), 'PENDING')).toEqual({
      id: 'parcela-1',
      installmentNumber: 2,
      status: 'PENDING',
      paymentCondition: card,
      bankAccount: null,
      bank: null,
      value: 10000,
      additionalFee: 500,
      dueDate: new Date('2027-02-10T03:00:00Z'),
      paidValue: 0,
      paymentDate: null,
      compensateDate: null,
      current: true,
    });
  });

  it('a provisionada leva a conta, o banco e o dia do recebimento: é o que o Compensar mostra', () => {
    const view = currentInstallmentView(
      row({
        paidAmount: 10500,
        provisionDate: new Date('2027-01-05T15:00:00Z'),
        bankAccount: account,
      }),
      'PROVISIONED',
    );
    expect(view).toMatchObject({
      status: 'PROVISIONED',
      bankAccount: { id: 'conta-1', name: 'Operadora' },
      bank: { id: 'banco-1', name: 'Banco' },
      paidValue: 10500,
      // Ainda não compensou: o paidDate só chega na compensação
      paymentDate: new Date('2027-01-05T15:00:00Z'),
      compensateDate: null,
    });
    // O banco não vai repetido dentro da conta
    expect(view.bankAccount).toEqual({ id: 'conta-1', name: 'Operadora' });
  });

  it('depois de compensada, o dia do recebimento continua o da baixa e o da compensação é o do extrato', () => {
    expect(
      currentInstallmentView(
        row({
          paidAmount: 10500,
          provisionDate: new Date('2027-01-05T15:00:00Z'),
          paidDate: new Date('2027-02-10T12:00:00Z'),
          bankAccount: account,
        }),
        'PAID',
      ),
    ).toMatchObject({
      paymentDate: new Date('2027-01-05T15:00:00Z'),
      compensateDate: new Date('2027-02-10T12:00:00Z'),
    });
  });

  it('a baixa na conta que não provisiona: o mesmo dia nas duas datas', () => {
    expect(
      currentInstallmentView(
        row({
          paidAmount: 10500,
          paidDate: new Date('2027-01-05T15:00:00Z'),
          bankAccount: { id: 'conta-2', name: 'Caixa', bank: null },
        }),
        'PAID',
      ),
    ).toMatchObject({
      bank: { id: undefined, name: undefined },
      paymentDate: new Date('2027-01-05T15:00:00Z'),
      compensateDate: new Date('2027-01-05T15:00:00Z'),
    });
  });

  it('a parcela sem forma, sem número e sem valor não quebra a linha', () => {
    expect(
      currentInstallmentView(
        row({
          installmentNumber: null,
          amount: null,
          additionalFee: null,
          paymentCondition: null,
        }),
        'OVERDUE',
      ),
    ).toMatchObject({
      installmentNumber: 1,
      status: 'OVERDUE',
      paymentCondition: null,
      value: 0,
      additionalFee: 0,
    });
  });

  it('a consulta das listas pede tudo o que a linha usa', () => {
    expect(Object.keys(CURRENT_INSTALLMENT_SELECT).sort()).toEqual(
      [
        'id',
        'installmentNumber',
        'status',
        'amount',
        'paidAmount',
        'additionalFee',
        'dueDate',
        'paidDate',
        'provisionDate',
        'paymentCondition',
        'bankAccount',
      ].sort(),
    );
    expect(CURRENT_INSTALLMENT_SELECT.bankAccount.select.bank).toEqual({
      select: { id: true, name: true },
    });
  });
});
