import { BadRequestException } from '@nestjs/common';
import {
  DEPOSIT_ABOVE_RECEIVED,
  FEE_CATEGORY_MISSING,
  FEE_SUPPLIER_REQUIRED,
  cardFeeDescription,
  postCardFee,
  registeredCardFee,
  resolveCardFee,
  splitFee,
} from './card-fee';

/**
 * A taxa da operadora na compensação (15/12/2026): a operadora é um
 * fornecedor, e a diferença entre o recebido e o que caiu na conta vira
 * despesa no nome dele.
 */
describe('Taxa da operadora na compensação', () => {
  const client = {
    supplier: { findFirst: jest.fn() },
    subCategory: { findMany: jest.fn() },
  };
  const base = { received: 10000, companyId: 'emp-a' };

  beforeEach(() => {
    jest.clearAllMocks();
    client.supplier.findFirst.mockResolvedValue({ id: 'cielo' });
    client.subCategory.findMany.mockResolvedValue([
      { id: 'sc-banco', description: 'Tarifas Bancárias', natureId: 'n-fin' },
      {
        id: 'sc-cartao',
        description: 'Tarifa de Cartão de Crédito',
        natureId: 'n-fin',
      },
    ]);
  });

  it('sem o valor que caiu, não há taxa (compensação de sempre)', async () => {
    expect(await resolveCardFee(client, base)).toBeNull();
    expect(client.supplier.findFirst).not.toHaveBeenCalled();
  });

  it('caiu o valor cheio: sem taxa', async () => {
    expect(
      await resolveCardFee(client, { ...base, deposited: 10000 }),
    ).toBeNull();
  });

  it('R$ 100,00 recebidos e R$ 95,00 na conta: R$ 5,00 de taxa do fornecedor', async () => {
    const fee = await resolveCardFee(client, {
      ...base,
      deposited: 9500,
      feeSupplierId: 'cielo',
    });
    expect(fee).toEqual({
      amount: 500,
      supplierId: 'cielo',
      natureId: 'n-fin',
      subCategoryId: 'sc-cartao',
    });
    expect(client.supplier.findFirst).toHaveBeenCalledWith({
      where: { id: 'cielo', companyId: 'emp-a' },
      select: { id: true },
    });
  });

  it('sem a categoria do cartão, usa Tarifas Bancárias', async () => {
    client.subCategory.findMany.mockResolvedValue([
      { id: 'sc-banco', description: 'Tarifas Bancárias', natureId: 'n-fin' },
    ]);
    const fee = await resolveCardFee(client, {
      ...base,
      deposited: 9500,
      feeSupplierId: 'cielo',
    });
    expect(fee?.subCategoryId).toBe('sc-banco');
  });

  it('com taxa e sem fornecedor: pede o fornecedor', async () => {
    await expect(
      resolveCardFee(client, { ...base, deposited: 9500 }),
    ).rejects.toThrow(FEE_SUPPLIER_REQUIRED);
  });

  it('fornecedor de outra empresa é recusado', async () => {
    client.supplier.findFirst.mockResolvedValue(null);
    await expect(
      resolveCardFee(client, {
        ...base,
        deposited: 9500,
        feeSupplierId: 'de-outra',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('valor maior que o recebido é recusado', async () => {
    await expect(
      resolveCardFee(client, { ...base, deposited: 10001, feeSupplierId: 'x' }),
    ).rejects.toThrow(DEPOSIT_ABOVE_RECEIVED);
  });

  it('sem categoria de tarifa no plano de contas: diz o que criar', async () => {
    client.subCategory.findMany.mockResolvedValue([]);
    await expect(
      resolveCardFee(client, {
        ...base,
        deposited: 9500,
        feeSupplierId: 'cielo',
      }),
    ).rejects.toThrow(FEE_CATEGORY_MISSING);
  });
});

/**
 * A taxa cadastrada na forma de pagamento (01/01/2027): a conta que a tela
 * da baixa sugere, feita no servidor para a compensação que roda sozinha.
 */
describe('Taxa cadastrada na forma de pagamento', () => {
  const card = {
    costType: 'PERCENT',
    installments: [
      { installment: 3, operatorFeeRate: 5 },
      { installment: 1, operatorFeeRate: 2 },
      { installment: 2, operatorFeeRate: 3.5 },
    ],
  };

  it('a linha N vale para o título em N parcelas', () => {
    expect(registeredCardFee(card, 25000, 1)).toBe(500);
    expect(registeredCardFee(card, 25000, 2)).toBe(875);
    expect(registeredCardFee(card, 25000, 3)).toBe(1250);
  });

  it('sem a linha N, vale a última', () => {
    expect(registeredCardFee(card, 25000, 6)).toBe(1250);
  });

  it('a taxa sai em centavos inteiros', () => {
    // 3,5% de R$ 33,33 = R$ 1,16655
    expect(registeredCardFee(card, 3333, 2)).toBe(117);
  });

  it('em R$ (boleto), o valor por parcela, até o recebido', () => {
    const boleto = {
      costType: 'VALUE',
      installments: [{ installment: 1, operatorFeeRate: 350 }],
    };
    expect(registeredCardFee(boleto, 10000, 1)).toBe(350);
    expect(registeredCardFee(boleto, 10000, 4)).toBe(350);
    expect(registeredCardFee(boleto, 200, 1)).toBe(200);
  });

  it('forma sem taxa cadastrada, ou sem valor recebido: zero', () => {
    expect(registeredCardFee(null, 25000, 3)).toBe(0);
    expect(registeredCardFee({ costType: 'PERCENT' }, 25000, 3)).toBe(0);
    expect(
      registeredCardFee({ costType: 'PERCENT', installments: [] }, 25000),
    ).toBe(0);
    expect(registeredCardFee(card, 0, 3)).toBe(0);
  });
});

describe('Taxa repartida entre as parcelas baixadas juntas', () => {
  it('R$ 60,00 em 4 parcelas de R$ 250,00: R$ 15,00 em cada', () => {
    expect(splitFee(6000, [25000, 25000, 25000, 25000])).toEqual([
      1500, 1500, 1500, 1500,
    ]);
  });

  it('a sobra do arredondamento fica na última e a soma fecha', () => {
    // R$ 10,00 em 3 parcelas de R$ 33,33 + 33,33 + 33,34
    const shares = splitFee(1000, [3333, 3333, 3334]);
    expect(shares).toEqual([333, 333, 334]);
    expect(shares.reduce((sum, value) => sum + value, 0)).toBe(1000);
  });

  it('parcelas de valores diferentes levam a taxa na proporção', () => {
    const shares = splitFee(900, [10000, 20000]);
    expect(shares).toEqual([300, 600]);
  });

  it('sem taxa, ninguém leva nada', () => {
    expect(splitFee(0, [25000, 25000])).toEqual([0, 0]);
    expect(splitFee(500, [])).toEqual([]);
  });
});

describe('Lançamento da taxa da operadora', () => {
  const fee = {
    amount: 1500,
    supplierId: 'cielo',
    natureId: 'n-fin',
    subCategoryId: 'sc-cartao',
  };
  const date = new Date('2027-02-01T12:00:00Z');
  const tx = () => ({
    payable: { create: jest.fn().mockResolvedValue({ id: 'taxa-1' }) },
    payableInstallment: {
      create: jest.fn().mockResolvedValue({ id: 'taxa-parcela-1' }),
    },
    transaction: { create: jest.fn().mockResolvedValue({ id: 'lanc-1' }) },
    cashRegister: { update: jest.fn().mockResolvedValue({}) },
  });
  const input = {
    fee,
    installmentId: 'parcela-2',
    companyId: 'emp-a',
    description: cardFeeDescription('Cartão de Crédito', 'Venda 120'),
    date,
    paymentConditionId: 'cond-cartao',
    bankAccountId: 'conta-banco',
  };

  it('a taxa vira conta paga do fornecedor, ligada à parcela que a criou', async () => {
    const client = tx();
    await postCardFee(client as any, {
      ...input,
      register: {
        id: null,
        bankAccountId: 'conta-banco',
        retroactive: false,
        operationDate: date,
      },
    });
    expect(client.payable.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        description: 'Taxa Cartão de Crédito - Venda 120',
        fromInstallmentId: 'parcela-2',
        companyId: 'emp-a',
        supplierId: 'cielo',
        natureId: 'n-fin',
        subCategoryId: 'sc-cartao',
        totalAmount: 1500,
        status: 'PAID',
        referenceDate: date,
      }),
    });
    expect(client.payableInstallment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        payableId: 'taxa-1',
        amount: 1500,
        paidAmount: 1500,
        status: 'PAID',
        paidDate: date,
        bankAccountId: 'conta-banco',
        paymentConditionId: 'cond-cartao',
      }),
    });
    const posted = client.transaction.create.mock.calls[0][0].data;
    expect(posted).toMatchObject({
      type: 'OUTCOME',
      amount: 1500,
      transactionDate: date,
      payableInstallment: { connect: { id: 'taxa-parcela-1' } },
      bankAccount: { connect: { id: 'conta-banco' } },
      retroactive: false,
    });
    // Conta sem caixa do dia: o lançamento vai direto na conta
    expect(posted.cashRegister).toBeUndefined();
    expect(client.cashRegister.update).not.toHaveBeenCalled();
  });

  it('na conta com caixa do dia, a taxa sai do mesmo caixa do recebimento', async () => {
    const client = tx();
    await postCardFee(client as any, {
      ...input,
      register: {
        id: 'caixa-9',
        bankAccountId: 'conta-banco',
        retroactive: true,
        operationDate: date,
      },
    });
    expect(client.transaction.create.mock.calls[0][0].data).toMatchObject({
      cashRegister: { connect: { id: 'caixa-9' } },
      retroactive: true,
    });
    expect(client.cashRegister.update).toHaveBeenCalledWith({
      where: { id: 'caixa-9' },
      data: { totalOutcomes: { increment: 1500 } },
    });
  });

  it('sem o nome da forma, a descrição diz "da operadora"', () => {
    expect(cardFeeDescription(null, null)).toBe(
      'Taxa da operadora - Sem descrição',
    );
  });
});
