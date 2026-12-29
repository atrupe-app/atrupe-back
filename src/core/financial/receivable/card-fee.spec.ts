import { BadRequestException } from '@nestjs/common';
import {
  DEPOSIT_ABOVE_RECEIVED,
  FEE_CATEGORY_MISSING,
  FEE_SUPPLIER_REQUIRED,
  resolveCardFee,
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
