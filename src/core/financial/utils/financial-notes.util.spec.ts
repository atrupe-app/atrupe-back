import { FinancialNotesUtil } from './financial-notes.util';

/**
 * As notas automáticas das Observações levam a data e a hora de Brasília
 * (01/01/2027). O servidor roda em UTC: a nota escrita às 21h30 saía com a
 * data do dia seguinte, às 00h30.
 */
describe('Notas automáticas nas observações', () => {
  it('a hora é a de Brasília, não a do servidor', () => {
    expect(
      FinancialNotesUtil.appendNote(
        null,
        'Valor alterado',
        new Date('2027-01-02T00:30:00Z'),
      ),
    ).toBe('[01/01/2027 às 21:30] Valor alterado');
  });

  it('a nota nova entra numa linha depois do que já estava escrito', () => {
    expect(
      FinancialNotesUtil.appendNote(
        'Cliente pediu nota fiscal.',
        'Valor alterado',
        new Date('2027-03-15T15:05:00Z'),
      ),
    ).toBe('Cliente pediu nota fiscal.\n[15/03/2027 às 12:05] Valor alterado');
  });

  it('nota vazia não muda as observações', () => {
    expect(FinancialNotesUtil.appendNote('Já escrito', '  ')).toBe(
      'Já escrito',
    );
    expect(FinancialNotesUtil.appendNote(null, '')).toBe('');
  });
});
