import {
  billingNeedsPlan,
  quotationBillingOf,
  requestedBillingOf,
} from './series-billing';

describe('faturamento pela série e pelo plano (Maicol, 01/12/2026)', () => {
  it('no pedido e sem lançamento são de todo plano; na entrega, a escolha do vendedor e a cobrança na venda, do LITE', () => {
    expect(billingNeedsPlan('ON_ORDER')).toBe(false);
    expect(billingNeedsPlan('NO_INVOICE')).toBe(false);
    expect(billingNeedsPlan('ON_DELIVERY')).toBe(true);
    expect(billingNeedsPlan('SELLER_CHOICE')).toBe(true);
    // Decisão 4 da atualização do Start (02/12/2026)
    expect(billingNeedsPlan('ON_SALE')).toBe(true);
    // A frente de caixa tem a trava própria (pdv_screen, na aprovação)
    expect(billingNeedsPlan('ON_CHECKOUT')).toBe(false);
  });

  it('START: a série que cobra na venda gera orçamento que fatura no pedido; LITE: cobra na venda', () => {
    expect(quotationBillingOf('ON_SALE', false)).toBe('ON_ORDER');
    expect(quotationBillingOf('ON_SALE', true)).toBe('ON_SALE');
  });

  it('START: a série que fatura na entrega gera orçamento que fatura no pedido', () => {
    expect(quotationBillingOf('ON_DELIVERY', false)).toBe('ON_ORDER');
    expect(quotationBillingOf('SELLER_CHOICE', false, 'ON_DELIVERY')).toBe(
      'ON_ORDER',
    );
    expect(quotationBillingOf('NO_INVOICE', false)).toBe('NO_INVOICE');
  });

  it('LITE: segue a série; na série do vendedor nasce no pedido', () => {
    expect(quotationBillingOf('ON_DELIVERY', true)).toBe('ON_DELIVERY');
    expect(quotationBillingOf('ON_CHECKOUT', true)).toBe('ON_CHECKOUT');
    expect(quotationBillingOf('SELLER_CHOICE', true)).toBe('ON_ORDER');
  });

  it('a cópia mantém a escolha do vendedor', () => {
    expect(quotationBillingOf('SELLER_CHOICE', true, 'ON_DELIVERY')).toBe(
      'ON_DELIVERY',
    );
    // Uma escolha que não é das duas volta para o pedido
    expect(quotationBillingOf('SELLER_CHOICE', true, 'NO_INVOICE')).toBe(
      'ON_ORDER',
    );
  });

  it('a tela só troca o faturamento na série em que o vendedor define', () => {
    expect(requestedBillingOf('SELLER_CHOICE', true, 'ON_DELIVERY')).toBe(
      'ON_DELIVERY',
    );
    expect(
      requestedBillingOf('SELLER_CHOICE', true, 'NO_INVOICE'),
    ).toBeUndefined();
    expect(
      requestedBillingOf('SELLER_CHOICE', false, 'ON_DELIVERY'),
    ).toBeUndefined();
    expect(requestedBillingOf('ON_DELIVERY', true, 'ON_ORDER')).toBeUndefined();
    expect(requestedBillingOf('ON_ORDER', true, 'ON_DELIVERY')).toBeUndefined();
  });
});
