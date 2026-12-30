import { nextStepSuggestions } from './ai-suggestions';

describe('nextStepSuggestions', () => {
  const ran = (...names: string[]) =>
    names.map((name) => ({ name, status: 'success' as const }));

  it('sugere o que costuma vir depois da consulta', () => {
    expect(
      nextStepSuggestions(ran('get_sales_summary'), new Set(['ai_assistant'])),
    ).toEqual([
      'Quais clientes mais compraram este mês?',
      'Quais produtos mais venderam este mês?',
      'Compare com o mesmo período do mês passado',
    ]);
  });

  it('não sugere o que o plano não tem', () => {
    expect(
      nextStepSuggestions(ran('get_cash_status'), new Set(['ai_assistant'])),
    ).toEqual([]);
    expect(
      nextStepSuggestions(
        ran('get_cash_status'),
        new Set(['ai_assistant', 'pdv_screen']),
      ),
    ).toEqual(['Quais vendas estão esperando na frente de caixa?']);
  });

  it('não sugere a consulta que acabou de responder', () => {
    expect(
      nextStepSuggestions(
        ran('check_fiscal_setup', 'get_recent_invoice_rejections'),
        new Set(['ai_assistant', 'nota_fiscal']),
      ),
    ).toEqual([]);
  });

  it('ignora a consulta negada ou com erro', () => {
    expect(
      nextStepSuggestions(
        [{ name: 'get_sales_summary', status: 'denied' }],
        new Set(['ai_assistant']),
      ),
    ).toEqual([]);
  });

  it('para em três, sem repetir', () => {
    const suggestions = nextStepSuggestions(
      ran(
        'get_financial_summary',
        'get_cash_flow_summary',
        'get_sales_summary',
      ),
      new Set(['ai_assistant', 'accounts_receivable', 'accounts_payable']),
    );

    expect(suggestions).toHaveLength(3);
    expect(new Set(suggestions).size).toBe(3);
  });
});
