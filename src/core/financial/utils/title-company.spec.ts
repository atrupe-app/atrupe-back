import { titleCompanyWhere } from './installment-list-filter';

describe('os títulos de uma empresa (CNPJ) da conta', () => {
  it('sem empresa pedida, a lista não filtra', () => {
    expect(titleCompanyWhere(undefined, 'matriz')).toBeNull();
  });

  it('a filial: os títulos dela e os das vendas dela', () => {
    expect(titleCompanyWhere('filial', 'matriz')).toEqual({
      OR: [
        { subCompanyId: 'filial' },
        { subCompanyId: null, quotation: { subCompanyId: 'filial' } },
      ],
    });
  });

  it('a principal leva também o que não tem empresa (o que já existia)', () => {
    const where = titleCompanyWhere('matriz', 'matriz');
    expect(where?.OR).toContainEqual({ subCompanyId: null, quotationId: null });
    expect(where?.OR).toContainEqual({ subCompanyId: 'matriz' });
  });
});
