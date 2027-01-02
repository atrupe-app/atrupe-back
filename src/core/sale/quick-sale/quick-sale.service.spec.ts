import { QuickSaleService } from './quick-sale.service';

/**
 * A venda rápida nasce quando a tela abre: a que ficou sem item (aba fechada
 * antes do primeiro item) sai da lista de madrugada, inativa, como no
 * "excluir" da tela (revisão de 23/10/2026).
 */
describe('QuickSaleService.cleanupEmpty', () => {
  const build = (updateMany: jest.Mock) =>
    new QuickSaleService(
      { quotation: { updateMany } } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

  it('inativa a venda rápida aberta, sem item, fora do caixa, de mais de 12 horas', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 2 });
    const now = new Date('2026-10-23T06:25:00.000Z');

    await expect(build(updateMany).cleanupEmpty(now)).resolves.toBe(2);

    expect(updateMany).toHaveBeenCalledWith({
      where: {
        quickSale: true,
        isActive: true,
        status: 'OPEN',
        createdAt: { lt: new Date('2026-10-22T18:25:00.000Z') },
        quotationProduct: { none: {} },
        pendingSale: { is: null },
      },
      data: { isActive: false },
    });
  });

  it('a falha fica no log, sem derrubar a rotina', async () => {
    const updateMany = jest.fn().mockRejectedValue(new Error('banco fora'));
    const service = build(updateMany);
    const logError = jest
      .spyOn((service as any).logger, 'error')
      .mockImplementation(() => undefined);

    await expect(service.cleanupEmpty()).resolves.toBe(0);
    expect(logError).toHaveBeenCalled();
  });
});

/**
 * A venda rápida vem desligada até a empresa configurar e ligar: é recurso de
 * poucos (Maicol, 11/12/2026).
 */
describe('QuickSaleService.settings', () => {
  const build = (saved: unknown) =>
    new QuickSaleService(
      {
        quickSaleSettings: { findUnique: jest.fn().mockResolvedValue(saved) },
        saleSeries: { findMany: jest.fn().mockResolvedValue([]) },
        contactSource: { findMany: jest.fn().mockResolvedValue([]) },
        client: { findFirst: jest.fn().mockResolvedValue(null) },
        cashFront: { findFirst: jest.fn().mockResolvedValue(null) },
      } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

  it('sem configuração salva, vem desligada', async () => {
    const settings = await build(null).settings('company-1');
    expect(settings.enabled).toBe(false);
  });

  it('ligada pela empresa, continua ligada', async () => {
    const settings = await build({
      enabled: true,
      clientId: '',
      seriesId: '',
    }).settings('company-1');
    expect(settings.enabled).toBe(true);
  });

  // 02/01/2027: a tela só mostra e só envia "Parcelas" quando o servidor
  // avisa que sabe receber o cartão parcelado
  it('avisa a tela que o balcão recebe cartão parcelado', async () => {
    const settings = await build(null).settings('company-1');
    expect(settings.cardInstallments).toBe(true);
  });
});

/**
 * A situação da venda no caixa (FC-11): o cartão parcelado diz em quantas
 * vezes foi passado, para a tela e o comprovante mostrarem "4x de R$ 250,00"
 * (02/01/2027).
 */
describe('QuickSaleService.cashStatus', () => {
  const build = (parts: unknown) =>
    new QuickSaleService(
      {
        quotation: {
          findFirst: jest.fn().mockResolvedValue({
            pendingSale: {
              quotationId: 'orc-1',
              path: 'CASH_ONLY',
              sentAt: new Date('2027-01-02T15:00:00Z'),
              total: 140000,
              paid: 140000,
              delivered: true,
              cancelled: false,
              discount: 0,
              change: 0,
              parts,
            },
          }),
        },
      } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

  it('o cartão parcelado vai com o número de parcelas; o resto, sem', async () => {
    const status = await build([
      { method: 'CASH', paymentConditionId: 'din', amount: 40000 },
      {
        method: 'CARD',
        paymentConditionId: 'credito',
        bankAccountId: 'banco',
        amount: 100000,
        installments: 4,
        provisioned: true,
      },
    ]).cashStatus('orc-1', 'company-1');
    expect(status?.parts).toEqual([
      { method: 'CASH', amount: 40000 },
      { method: 'CARD', amount: 100000, installments: 4 },
    ]);
  });

  it('o cartão à vista não leva o campo, nem quando veio "1"', async () => {
    const status = await build([
      { method: 'CARD', paymentConditionId: 'credito', amount: 5000 },
      {
        method: 'CARD',
        paymentConditionId: 'debito',
        amount: 3000,
        installments: 1,
      },
    ]).cashStatus('orc-1', 'company-1');
    expect(status?.parts).toEqual([
      { method: 'CARD', amount: 5000 },
      { method: 'CARD', amount: 3000 },
    ]);
  });
});
