import { memoKey, rankByName, usefulMemoKey } from './conciliation-name';

const option = (
  id: string,
  party: string | null,
  partyName: string | null,
) => ({
  candidate: { id, party, partyName },
});

describe('o nome do extrato na conciliação', () => {
  it('a chave tira os números e a pontuação', () => {
    expect(memoKey('PIX RECEBIDO - 12/11 João Silva LTDA 004512')).toBe(
      'pix recebido joao silva ltda',
    );
  });

  it('texto sem palavra de verdade não vira memória', () => {
    expect(usefulMemoKey('PIX 123456')).toBeNull();
    // Só as palavras do banco não dizem quem pagou
    expect(usefulMemoKey('Pix - Recebido')).toBeNull();
    expect(usefulMemoKey('TED Transferencia Recebida 0001')).toBeNull();
    expect(usefulMemoKey('TED 0001 MARIA SOUZA')).toBe('ted maria souza');
  });

  it('com dois títulos do mesmo valor, o nome do extrato escolhe', () => {
    const ranked = rankByName(
      'PIX RECEBIDO JOAO SILVA',
      [
        option('a', 'client:1', 'Maria Souza ME'),
        option('b', 'client:2', 'João Silva Ltda'),
      ],
      null,
    );
    expect(ranked[0].candidate).toMatchObject({ id: 'b' });
    expect(ranked[0].reason).toBe('NAME');
    expect(ranked[1].reason).toBeNull();
  });

  it('a memória vale mais que o nome parecido', () => {
    const ranked = rankByName(
      'PIX RECEBIDO JS COMERCIO',
      [
        option('a', 'client:1', 'JS Comércio de Tintas'),
        option('b', 'client:2', 'João Silva Ltda'),
      ],
      'client:2',
    );
    expect(ranked[0].candidate).toMatchObject({ id: 'b' });
    expect(ranked[0].reason).toBe('MEMORY');
  });

  it('sem nome e sem memória, a ordem que vinha (a data mais perto) fica', () => {
    const ranked = rankByName(
      'TARIFA',
      [option('a', null, null), option('b', null, null)],
      null,
    );
    expect(ranked.map((row) => (row.candidate as any).id)).toEqual(['a', 'b']);
  });
});
