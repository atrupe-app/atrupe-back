import { HistoryRow, suggestCategory } from './category-suggestion';

const row = (data: Partial<HistoryRow>): HistoryRow => ({
  description: null,
  partyId: null,
  natureId: 'n-energia',
  natureName: 'Despesas fixas',
  subCategoryId: 's-energia',
  subCategoryName: 'Energia elétrica',
  ...data,
});

describe('a categoria sugerida pelo histórico', () => {
  it('sem nada parecido, não sugere', () => {
    expect(
      suggestCategory([row({ description: 'Aluguel do galpão' })], {
        description: 'Conta de luz',
      }),
    ).toEqual({
      suggestion: null,
      confidence: 'LOW',
      similar: 0,
      byParty: false,
    });
  });

  it('dois lançamentos com a mesma descrição: confiança alta', () => {
    const result = suggestCategory(
      [
        row({ description: 'Conta de luz novembro' }),
        row({ description: 'Conta de luz outubro' }),
      ],
      { description: 'Conta de luz dezembro' },
    );
    expect(result.confidence).toBe('HIGH');
    expect(result.suggestion?.subCategoryName).toBe('Energia elétrica');
    expect(result.similar).toBe(2);
  });

  it('um parecido só: sugere, com confiança baixa', () => {
    const result = suggestCategory(
      [row({ description: 'Conta de luz novembro' })],
      { description: 'Conta de luz dezembro' },
    );
    expect(result.confidence).toBe('LOW');
    expect(result.suggestion?.natureId).toBe('n-energia');
  });

  it('o fornecedor lembra a categoria, mesmo sem descrição', () => {
    const result = suggestCategory(
      [
        row({ partyId: 'celesc', description: 'Fatura 11' }),
        row({ partyId: 'celesc', description: 'Fatura 10' }),
        row({ partyId: 'outro', description: 'Fatura 9', natureId: 'n-x' }),
      ],
      { partyId: 'celesc' },
    );
    expect(result.confidence).toBe('HIGH');
    expect(result.byParty).toBe(true);
    expect(result.similar).toBe(2);
  });

  it('votos divididos entre duas categorias: confiança baixa', () => {
    const result = suggestCategory(
      [
        row({ description: 'Compra de material' }),
        row({
          description: 'Compra de material',
          natureId: 'n-insumo',
          subCategoryId: 's-insumo',
        }),
      ],
      { description: 'Compra de material' },
    );
    expect(result.confidence).toBe('LOW');
    expect(result.suggestion).not.toBeNull();
  });
});
