import { hasLetters, likePattern, withoutAccents } from './accent-insensitive';

describe('busca sem diferenciar acento', () => {
  it('tira acento e maiúscula do texto buscado', () => {
    expect(withoutAccents('Água')).toBe('agua');
    expect(withoutAccents('GRÁFICA São João')).toBe('grafica sao joao');
    expect(withoutAccents('Ação & Cia')).toBe('acao & cia');
  });

  it('o trecho do LIKE escapa os curingas do próprio texto', () => {
    expect(likePattern(' Ág ')).toBe('%ag%');
    expect(likePattern('50%_a\\')).toBe('%50\\%\\_a\\\\%');
  });

  it('só texto com letra usa o caminho sem acento', () => {
    expect(hasLetters('12.345')).toBe(false);
    expect(hasLetters('Ág')).toBe(true);
  });
});
