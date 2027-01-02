import {
  autoCompensateCovers,
  autoCompensateDay,
  autoCompensateSinceBR,
  autoCompensateSinceDay,
} from './auto-compensate-day';

/**
 * O dia em que a provisionada fica paga sozinha e desde quando a opção vale
 * ("Compensar sozinho na data", 01/01/2027).
 */
describe('o dia da compensação sozinha', () => {
  it('é o do vencimento da parcela', () => {
    expect(
      autoCompensateDay({
        dueDate: new Date('2027-02-01T00:00:00Z'),
        provisionDate: new Date('2027-01-01T15:10:00Z'),
      }),
    ).toBe('2027-02-01');
  });

  it('provisionada depois do vencimento: o dia em que foi provisionada', () => {
    expect(
      autoCompensateDay({
        dueDate: new Date('2026-12-20T00:00:00Z'),
        provisionDate: new Date('2027-01-05T13:00:00Z'),
      }),
    ).toBe('2027-01-05');
  });

  it('a baixa feita às 22h de Brasília vale pelo dia de Brasília', () => {
    // 02/01 01h UTC ainda é 01/01 às 22h no Brasil
    expect(
      autoCompensateDay({
        dueDate: new Date('2026-12-20T00:00:00Z'),
        provisionDate: new Date('2027-01-02T01:00:00Z'),
      }),
    ).toBe('2027-01-01');
  });

  it('sem a data em que foi provisionada, vale o vencimento', () => {
    expect(
      autoCompensateDay({
        dueDate: new Date('2027-03-01T00:00:00Z'),
        provisionDate: null,
      }),
    ).toBe('2027-03-01');
  });
});

describe('desde quando a opção vale', () => {
  // Ligada em 10/01/2027 às 22h30 de Brasília (11/01 01h30 UTC)
  const since = new Date('2027-01-11T01:30:00Z');

  it('o dia em que foi ligada é o de Brasília', () => {
    expect(autoCompensateSinceDay(since)).toBe('2027-01-10');
    expect(autoCompensateSinceDay(null)).toBeNull();
  });

  it('e aparece na nota como a tela mostra as datas', () => {
    expect(autoCompensateSinceBR(since)).toBe('10/01/2027');
    expect(autoCompensateSinceBR(undefined)).toBeNull();
  });

  it('a parcela com data do dia em que a opção foi ligada já entra', () => {
    expect(autoCompensateCovers('2027-01-10', since)).toBe(true);
    expect(autoCompensateCovers('2027-02-01', since)).toBe(true);
  });

  it('a parcela com data de antes fica para o Compensar', () => {
    expect(autoCompensateCovers('2027-01-09', since)).toBe(false);
    expect(autoCompensateCovers('2026-12-20', since)).toBe(false);
  });

  it('regra sem a data em que foi ligada não segura nenhuma parcela', () => {
    expect(autoCompensateCovers('2020-01-01', null)).toBe(true);
    expect(autoCompensateCovers('2020-01-01', undefined)).toBe(true);
  });
});
