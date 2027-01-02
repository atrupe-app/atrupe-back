import {
  BREAKAGE_CATEGORY,
  attachBreakageTitle,
  breakageCategory,
} from './breakage-title';

/**
 * A quebra do fechamento vira conta paga em "Quebra de caixa" (01/01/2027):
 * antes só mexia no saldo da conta e não aparecia no fluxo nem nos
 * relatórios.
 */
describe('a quebra de caixa no plano de contas', () => {
  const build = () => {
    const tx: any = {
      subCategory: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({ id: 'cat-nova' }),
      },
      nature: { findFirst: jest.fn().mockResolvedValue(null) },
      transaction: { update: jest.fn() },
      payable: {
        create: jest
          .fn()
          .mockResolvedValue({ id: 'p1', installments: [{ id: 'pi1' }] }),
      },
      payableHistory: { create: jest.fn() },
      receivable: {
        create: jest
          .fn()
          .mockResolvedValue({ id: 'r1', installments: [{ id: 'ri1' }] }),
      },
      receivableHistory: { create: jest.fn() },
    };
    return tx;
  };

  describe('breakageCategory', () => {
    it('usa a categoria que a empresa já tem, do lado das despesas para a falta', async () => {
      const tx = build();
      tx.subCategory.findFirst.mockResolvedValue({
        id: 'cat-quebra',
        natureId: 'nat-fin',
      });

      const found = await breakageCategory(tx, 'empresa-a', 'OUTCOME');

      expect(found).toEqual({
        natureId: 'nat-fin',
        subCategoryId: 'cat-quebra',
      });
      expect(tx.subCategory.findFirst.mock.calls[0][0].where).toMatchObject({
        companyId: 'empresa-a',
        isActive: true,
        description: { equals: BREAKAGE_CATEGORY, mode: 'insensitive' },
        nature: { isActive: true, level1: '02' },
      });
      expect(tx.subCategory.create).not.toHaveBeenCalled();
    });

    it('a sobra procura do lado das receitas', async () => {
      const tx = build();
      tx.subCategory.findFirst.mockResolvedValue({
        id: 'cat-sobra',
        natureId: 'nat-vendas',
      });

      await breakageCategory(tx, 'empresa-a', 'INCOME');

      expect(tx.subCategory.findFirst.mock.calls[0][0].where.nature).toEqual({
        isActive: true,
        level1: '01',
      });
    });

    it('sem a categoria, cria em Despesas Financeiras com o próximo código', async () => {
      const tx = build();
      tx.nature.findFirst.mockResolvedValueOnce({ id: 'nat-fin' });
      tx.subCategory.findMany.mockResolvedValue([
        { code: '01' },
        { code: '04' },
        { code: null },
      ]);

      const found = await breakageCategory(tx, 'empresa-a', 'OUTCOME');

      expect(tx.nature.findFirst.mock.calls[0][0].where).toMatchObject({
        companyId: 'empresa-a',
        level1: '02',
        description: { equals: 'Despesas Financeiras', mode: 'insensitive' },
      });
      expect(tx.subCategory.create.mock.calls[0][0].data).toEqual({
        description: 'Quebra de caixa',
        code: '05',
        companyId: 'empresa-a',
        natureId: 'nat-fin',
      });
      expect(found).toEqual({ natureId: 'nat-fin', subCategoryId: 'cat-nova' });
    });

    it('a sobra nasce em Vendas, com os descontos e os juros recebidos', async () => {
      const tx = build();
      tx.nature.findFirst.mockResolvedValueOnce({ id: 'nat-vendas' });

      await breakageCategory(tx, 'empresa-a', 'INCOME');

      expect(tx.nature.findFirst.mock.calls[0][0].where).toMatchObject({
        level1: '01',
        description: { equals: 'Vendas', mode: 'insensitive' },
      });
      expect(tx.subCategory.create.mock.calls[0][0].data).toMatchObject({
        code: '01',
        natureId: 'nat-vendas',
      });
    });

    it('natureza renomeada: vale a do código padrão; sem ela, a primeira do lado', async () => {
      const byCode = build();
      byCode.nature.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'nat-pelo-codigo' });
      await breakageCategory(byCode, 'empresa-a', 'OUTCOME');
      expect(byCode.nature.findFirst.mock.calls[1][0].where).toMatchObject({
        level1: '02',
        level2: '02',
        code: '04',
      });
      expect(byCode.subCategory.create.mock.calls[0][0].data.natureId).toBe(
        'nat-pelo-codigo',
      );

      const first = build();
      first.nature.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'nat-primeira' });
      await breakageCategory(first, 'empresa-a', 'OUTCOME');
      expect(first.subCategory.create.mock.calls[0][0].data.natureId).toBe(
        'nat-primeira',
      );
    });

    it('sem nenhuma natureza do lado, não cria nada', async () => {
      const tx = build();

      expect(await breakageCategory(tx, 'empresa-a', 'OUTCOME')).toBeNull();
      expect(tx.subCategory.create).not.toHaveBeenCalled();
    });
  });

  describe('attachBreakageTitle', () => {
    const date = new Date('2026-12-10T15:00:00Z');
    const input = {
      companyId: 'empresa-a',
      transactionId: 'mov-1',
      amount: 500,
      date,
      bankAccountId: 'gaveta',
      actor: { id: 'u1', name: 'Ana' },
      origin: 'Lançada pelo fechamento do controle de caixa',
    };

    it('a falta vira conta a pagar paga em Quebra de caixa', async () => {
      const tx = build();
      tx.subCategory.findFirst.mockResolvedValue({
        id: 'cat-quebra',
        natureId: 'nat-fin',
      });

      const title = await attachBreakageTitle(tx, {
        ...input,
        type: 'OUTCOME',
        note: ' troco errado ',
      });

      // O lançamento passa a levar o plano de contas
      expect(tx.transaction.update).toHaveBeenCalledWith({
        where: { id: 'mov-1' },
        data: { natureId: 'nat-fin', subCategoryId: 'cat-quebra' },
      });
      const data = tx.payable.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        companyId: 'empresa-a',
        status: 'PAID',
        description: 'Quebra de caixa · falta · troco errado',
        referenceDate: date,
        natureId: 'nat-fin',
        subCategoryId: 'cat-quebra',
        totalAmount: 500,
        totalValue: 500,
        installmentQty: 1,
      });
      expect(data.installments.create).toMatchObject({
        dueDate: date,
        paidDate: date,
        amount: 500,
        paidAmount: 500,
        status: 'PAID',
        bankAccountId: 'gaveta',
        transactionId: 'mov-1',
      });
      // No nome de quem operava
      expect(tx.payableHistory.create.mock.calls[0][0].data).toMatchObject({
        payableId: 'p1',
        createdBy: 'u1',
        createdByName: 'Ana',
        description: 'Lançada pelo fechamento do controle de caixa',
      });
      expect(tx.receivable.create).not.toHaveBeenCalled();
      expect(title).toEqual({
        kind: 'payable',
        id: 'p1',
        installmentId: 'pi1',
      });
    });

    it('a sobra vira conta a receber recebida, com a origem na descrição', async () => {
      const tx = build();
      tx.subCategory.findFirst.mockResolvedValue({
        id: 'cat-sobra',
        natureId: 'nat-vendas',
      });

      await attachBreakageTitle(tx, {
        ...input,
        type: 'INCOME',
        source: 'FC nº 7',
        note: 'troco a menos',
      });

      const data = tx.receivable.create.mock.calls[0][0].data;
      expect(data).toMatchObject({
        status: 'PAID',
        description: 'Quebra de caixa · sobra · FC nº 7 · troco a menos',
        natureId: 'nat-vendas',
        subCategoryId: 'cat-sobra',
        totalAmount: 500,
      });
      expect(data.installments.create).toMatchObject({
        paidAmount: 500,
        transactionId: 'mov-1',
      });
      expect(tx.payable.create).not.toHaveBeenCalled();
    });

    it('sem explicação, a descrição fica só com o sentido', async () => {
      const tx = build();
      tx.subCategory.findFirst.mockResolvedValue({
        id: 'cat-quebra',
        natureId: 'nat-fin',
      });

      await attachBreakageTitle(tx, { ...input, type: 'OUTCOME', note: '' });

      expect(tx.payable.create.mock.calls[0][0].data.description).toBe(
        'Quebra de caixa · falta',
      );
    });

    it('sem plano de contas do lado, fica só o lançamento', async () => {
      const tx = build();

      const title = await attachBreakageTitle(tx, {
        ...input,
        type: 'OUTCOME',
      });

      expect(title).toBeNull();
      expect(tx.transaction.update).not.toHaveBeenCalled();
      expect(tx.payable.create).not.toHaveBeenCalled();
    });
  });
});
