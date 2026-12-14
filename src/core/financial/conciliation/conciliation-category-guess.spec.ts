import { guessCategory } from './conciliation-category-guess';

describe('guessCategory: a categoria provável pelo texto (CX-7.9)', () => {
  it.each([
    ['AUTO POSTO BOM RETIRO · cartão final 1234', 'combustivel'],
    ['GOOGLE ADS 5512', 'marketing'],
    ['GOOGLE WORKSPACE · com IOF', 'sistemas'],
    ['SEM PARAR *PEDAGIO', 'pedagio'],
    ['PADARIA DO BAIRRO', 'alimentacao'],
    ['UBER *TRIP', 'despesas de viagem'],
    ['ANUIDADE DIFERENCIADA', 'tarifas bancarias'],
    ['ENCARGOS DE FINANCIAMENTO', 'juros pagos'],
    ['PNEUS E CIA', 'pneus'],
  ])('%s → %s', (memo, expected) => {
    expect(guessCategory(memo)).toBe(expected);
  });

  it('sem palpite, não sugere nada', () => {
    expect(guessCategory('LOJA SEM HISTORICO')).toBeNull();
    // A palavra dentro de outra não conta
    expect(guessCategory('ULTIMATE STORE')).toBeNull();
    // O texto depois do nome da loja não conta
    expect(guessCategory('LOJA X · compra em posto')).toBeNull();
  });
});
