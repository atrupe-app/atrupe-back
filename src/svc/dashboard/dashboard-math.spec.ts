import {
  Installment,
  agendaOf,
  debtorsOf,
  financeCardsOf,
  nextWorkDays,
} from './dashboard-math';

const TODAY = '2026-12-01';
const inst = (over: Partial<Installment>): Installment => ({
  partyId: 'c1',
  partyName: 'Cliente 1',
  dueDate: TODAY,
  paidDate: null,
  amount: 100,
  additionalFee: null,
  paidAmount: null,
  status: 'PENDING',
  method: 'Pix',
  ...over,
});

describe('painel inicial: contas', () => {
  const rows = [
    // Pago no mês
    inst({ status: 'PAID', paidDate: '2026-12-01', paidAmount: 100 }),
    // Pago em novembro: fora do período
    inst({ status: 'PAID', paidDate: '2026-11-20', paidAmount: 80 }),
    // Vence hoje, em aberto
    inst({ partyId: 'c2', amount: 50, method: 'Boleto' }),
    // No prazo, dentro do mês, com acréscimo e parte paga
    inst({
      dueDate: '2026-12-15',
      amount: 200,
      additionalFee: 10,
      paidAmount: 60,
    }),
    // No prazo, mas em janeiro: fora do "a receber no mês"
    inst({ dueDate: '2027-01-05', amount: 300 }),
    // Vencidas, de dois clientes
    inst({
      partyId: 'c2',
      partyName: 'Cliente 2',
      dueDate: '2026-11-19',
      amount: 70,
    }),
    inst({
      partyId: 'c3',
      partyName: 'Cliente 3',
      dueDate: '2026-11-29',
      amount: 500,
      method: null,
    }),
    // Cancelada e provisionada não contam
    inst({ dueDate: '2026-11-10', status: 'CANCELED', amount: 999 }),
    inst({ dueDate: '2026-11-10', status: 'PROVISIONED', amount: 999 }),
  ];
  const cards = financeCardsOf(
    rows,
    { start: '2026-12-01', end: '2026-12-31' },
    TODAY,
  );

  it('recebidas: pela data do pagamento, no período', () => {
    expect(cards.paid).toMatchObject({ amount: 100, count: 1, parties: 1 });
  });

  it('vence hoje', () => {
    expect(cards.dueToday).toMatchObject({ amount: 50, count: 1 });
  });

  it('a receber no mês: em aberto, no prazo, com vencimento no período', () => {
    // 50 de hoje + (200 + 10 − 60)
    expect(cards.open).toMatchObject({ amount: 200, count: 2, parties: 2 });
    expect(cards.open.segments).toEqual([
      { label: 'Pix', amount: 150 },
      { label: 'Boleto', amount: 50 },
    ]);
  });

  it('vencidas: tudo o que já venceu, com a mais antiga', () => {
    expect(cards.overdue).toMatchObject({
      amount: 570,
      count: 2,
      parties: 2,
      oldestDays: 12,
    });
    expect(cards.overdue.segments[0]).toEqual({
      label: 'Sem forma de pagamento',
      amount: 500,
    });
  });

  it('maiores devedores: só o vencido, por cliente', () => {
    expect(debtorsOf(rows, TODAY)).toEqual([
      { name: 'Cliente 3', amount: 500, count: 1, oldestDays: 2 },
      { name: 'Cliente 2', amount: 70, count: 1, oldestDays: 12 },
    ]);
  });

  it('a agenda da semana pula o fim de semana e o feriado', () => {
    const days = nextWorkDays('2026-12-23', 5, {
      workDays: [1, 2, 3, 4, 5],
      holidays: ['2026-12-25'],
    });
    expect(days).toEqual([
      '2026-12-23',
      '2026-12-24',
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
    ]);
    expect(agendaOf(rows, [TODAY, '2026-12-15'])).toEqual([
      { date: TODAY, count: 1, amount: 50 },
      { date: '2026-12-15', count: 1, amount: 150 },
    ]);
  });
});
