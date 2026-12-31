import {
  BAIXA_UNDONE_REASON,
  differenceDescriptionOf,
  undoBaixaExtras,
} from './baixa-extras';
import * as ledger from '../cash-control/cash-ledger';

/**
 * Desfazer uma baixa que teve diferença ou taxa da operadora (31/12/2026):
 * o título da diferença mudava para cancelado e mais nada. O dinheiro dela
 * continuava no saldo da conta, e a taxa nem era cancelada.
 */
describe('undoBaixaExtras (o que nasceu da baixa sai junto com ela)', () => {
  const by = { id: 'u1', name: 'Ana', isAdmin: false };
  const origin = {
    installmentId: 'parcela-1',
    companyId: 'c1',
    installmentNumber: 2,
    titleDescription: 'Venda 1520',
  };

  const build = (found: { payables?: unknown[]; receivables?: unknown[] }) => {
    const tx = {
      payable: {
        findMany: jest.fn().mockResolvedValue(found.payables ?? []),
        update: jest.fn(),
      },
      receivable: {
        findMany: jest.fn().mockResolvedValue(found.receivables ?? []),
        update: jest.fn(),
      },
      payableInstallment: { updateMany: jest.fn() },
      receivableInstallment: { updateMany: jest.fn() },
    };
    return tx;
  };

  let reverse: jest.SpyInstance;
  beforeEach(() => {
    reverse = jest
      .spyOn(ledger, 'reverseTransaction')
      .mockResolvedValue(null as never);
  });
  afterEach(() => reverse.mockRestore());

  it('procura pela parcela que criou o título; o antigo, pela descrição da diferença, só na empresa', async () => {
    const tx = build({});
    await undoBaixaExtras(tx as never, origin, by);

    const where = tx.payable.findMany.mock.calls[0][0].where;
    expect(where).toEqual({
      companyId: 'c1',
      status: { not: 'CANCELED' },
      OR: [
        { fromInstallmentId: 'parcela-1' },
        {
          fromInstallmentId: null,
          description: 'Diferença no pagamento da parcela 2 - Venda 1520',
        },
      ],
    });
    expect(tx.receivable.findMany.mock.calls[0][0].where).toEqual(where);
  });

  it('a taxa da operadora: estorna o que saiu da conta, tira o pagamento da parcela e cancela o título', async () => {
    const tx = build({
      payables: [
        {
          id: 'taxa',
          installments: [{ id: 'pt', status: 'PAID', transactionId: 'lanc-9' }],
        },
      ],
    });

    const count = await undoBaixaExtras(tx as never, origin, by, 'errei');

    expect(count).toBe(1);
    expect(reverse).toHaveBeenCalledWith(tx, 'lanc-9', by, 'errei');
    expect(tx.payableInstallment.updateMany).toHaveBeenCalledWith({
      where: { payableId: 'taxa' },
      data: {
        status: 'CANCELED',
        paidAmount: null,
        paidDate: null,
        provisionDate: null,
        transactionId: null,
      },
    });
    expect(tx.payable.update).toHaveBeenCalledWith({
      where: { id: 'taxa' },
      data: { status: 'CANCELED', cancelReason: BAIXA_UNDONE_REASON },
    });
  });

  it('a diferença a receber (juros): o mesmo, do lado do a receber', async () => {
    const tx = build({
      receivables: [
        {
          id: 'juros',
          installments: [{ id: 'rj', status: 'PAID', transactionId: 'lanc-3' }],
        },
      ],
    });

    await undoBaixaExtras(tx as never, origin, by);

    expect(reverse).toHaveBeenCalledWith(tx, 'lanc-3', by, undefined);
    expect(tx.receivableInstallment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { receivableId: 'juros' } }),
    );
    expect(tx.receivable.update).toHaveBeenCalledWith({
      where: { id: 'juros' },
      data: { status: 'CANCELED', cancelReason: BAIXA_UNDONE_REASON },
    });
  });

  it('a diferença provisionada não passou pela conta: cancela sem estorno', async () => {
    const tx = build({
      payables: [
        {
          id: 'dif',
          installments: [
            { id: 'pd', status: 'PROVISIONED', transactionId: null },
          ],
        },
      ],
    });

    await undoBaixaExtras(tx as never, origin, by);

    expect(reverse).not.toHaveBeenCalled();
    expect(tx.payable.update).toHaveBeenCalled();
  });

  it('sem nada nascido da baixa, não mexe em nada', async () => {
    const tx = build({});
    expect(await undoBaixaExtras(tx as never, origin, by)).toBe(0);
    expect(reverse).not.toHaveBeenCalled();
    expect(tx.payable.update).not.toHaveBeenCalled();
    expect(tx.receivable.update).not.toHaveBeenCalled();
  });

  it('sem a empresa do título, não procura: a descrição sozinha acharia títulos de outra empresa', async () => {
    const tx = build({});
    await undoBaixaExtras(tx as never, { ...origin, companyId: null }, by);
    expect(tx.payable.findMany).not.toHaveBeenCalled();
    expect(tx.receivable.findMany).not.toHaveBeenCalled();
  });

  it('a descrição da diferença é a de sempre', () => {
    expect(differenceDescriptionOf(1, null)).toBe(
      'Diferença no pagamento da parcela 1 - Sem descrição',
    );
  });
});
