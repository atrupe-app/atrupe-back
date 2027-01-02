import { isFullUpfront } from './full-upfront';

const sale = (payment: object, more: object = {}) => ({
  totalValue: 50000,
  deliveryValue: 0,
  payment: {
    downPayment: 50000,
    discountTotal: 0,
    commission: null,
    _count: { quotationInstallment: 0 },
    ...payment,
  },
  ...more,
});

describe('isFullUpfront', () => {
  it('a entrada que é o total, sem parcelas', () => {
    expect(isFullUpfront(sale({}))).toBe(true);
    // A fração de centavo do total não conta
    expect(isFullUpfront(sale({}, { totalValue: 50000.4 }))).toBe(true);
  });

  it('o total leva frete, desconto e a comissão somada ao preço', () => {
    const more = { deliveryValue: 3000 };
    const payment = {
      discountTotal: 1000,
      commission: { type: 'ADD', totalCommission: 5000 },
    };
    expect(isFullUpfront(sale({ ...payment, downPayment: 57000 }, more))).toBe(
      true,
    );
    expect(isFullUpfront(sale(payment, more))).toBe(false);
    // A comissão descontada não muda o que o cliente paga
    expect(
      isFullUpfront(
        sale({ commission: { type: 'SUB', totalCommission: 5000 } }),
      ),
    ).toBe(true);
  });

  it('sem entrada, com parcelas ou com a entrada desatualizada: não é', () => {
    expect(isFullUpfront(sale({ downPayment: 0 }))).toBe(false);
    expect(isFullUpfront({ totalValue: 0, payment: null })).toBe(false);
    expect(isFullUpfront(sale({ _count: { quotationInstallment: 1 } }))).toBe(
      false,
    );
    expect(isFullUpfront(sale({}, { totalValue: 60000 }))).toBe(false);
    expect(isFullUpfront(sale({}, { totalValue: 40000 }))).toBe(false);
  });
});
