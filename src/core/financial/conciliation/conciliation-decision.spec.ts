import { decideMatch } from './conciliation-decision';

describe('o casamento automático da conciliação (nada é baixado sozinho)', () => {
  it('a parcela com par único até 3 dias úteis fica reconhecida, sem baixa', () => {
    expect(
      decideMatch({
        kind: 'receivable',
        pairs: 1,
        overrodeDate: false,
        businessDays: 2,
        reason: null,
      }),
    ).toEqual({
      status: 'SUGGESTED',
      reason: 'AUTO',
      keepInstallment: true,
      remember: false,
    });
  });

  it('a parcela com mais de um par é só sugestão, pelo nome ou pela memória', () => {
    expect(
      decideMatch({
        kind: 'payable',
        pairs: 2,
        overrodeDate: false,
        businessDays: 1,
        reason: 'NAME',
      }),
    ).toMatchObject({ status: 'SUGGESTED', reason: 'NAME' });
  });

  it('a parcela fora dos 3 dias úteis é só sugestão', () => {
    expect(
      decideMatch({
        kind: 'receivable',
        pairs: 1,
        overrodeDate: false,
        businessDays: 4,
        reason: null,
      }),
    ).toMatchObject({ status: 'SUGGESTED', reason: null });
  });

  it('o lançamento já realizado casa de vez quando reconhecido, e ensina a memória', () => {
    expect(
      decideMatch({
        kind: 'transaction',
        pairs: 1,
        overrodeDate: false,
        businessDays: 3,
        reason: null,
      }),
    ).toEqual({
      status: 'MATCHED',
      reason: null,
      keepInstallment: false,
      remember: true,
    });
  });

  it('o lançamento realizado com dúvida (nome por cima da data) fica como sugestão', () => {
    expect(
      decideMatch({
        kind: 'transaction',
        pairs: 1,
        overrodeDate: true,
        businessDays: 0,
        reason: 'MEMORY',
      }),
    ).toMatchObject({ status: 'SUGGESTED', reason: 'MEMORY', remember: false });
  });
});
