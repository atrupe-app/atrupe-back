import { billedInOldSystem, oldSystemTitleIds } from './old-system-title';

type Title = {
  id: string;
  quotationId?: string;
  description?: string;
  reference?: string;
};

describe('oldSystemTitleIds', () => {
  const dbWith = (
    sale: { order: { isImported: boolean } | null; series?: string },
    titles: Title[],
    otherSeries: string[] = [],
  ) => ({
    quotation: {
      findUnique: jest.fn().mockResolvedValue({
        companyId: 'empresa-1',
        quotationNumber: 785,
        // O orçamento importado em aberto também tem a marca
        isImported: true,
        order: sale.order,
        series: { code: sale.series ?? 'V1' },
      }),
      findMany: jest
        .fn()
        .mockResolvedValue(otherSeries.map((code) => ({ series: { code } }))),
    },
    receivable: { findMany: jest.fn().mockResolvedValue(titles) },
  });
  const order = { isImported: true };
  const title = (id: string, series: string): Title => ({
    id,
    description: `Venda 785-${series} - FACHADA [643]`,
    reference: `Venda 785-${series} - FACHADA`,
  });

  it('procura pelo número, no que é editável e no que não é, e pelo vínculo', async () => {
    const db = dbWith({ order }, [title('titulo-1', 'V1')]);

    await expect(oldSystemTitleIds(db as any, 'orc-1')).resolves.toEqual([
      'titulo-1',
    ]);

    // Com o traço, 78 não acha 785. O cliente fica fora da busca
    const { where } = db.receivable.findMany.mock.calls[0][0];
    expect(where).toEqual({
      companyId: 'empresa-1',
      isImported: true,
      OR: [
        { quotationId: 'orc-1' },
        { quotationId: null, description: { startsWith: 'Venda 785-' } },
        { quotationId: null, reference: { startsWith: 'Venda 785-' } },
      ],
    });
  });

  it.each([
    [
      'com a descrição trocada no financeiro, vale a referência',
      'V1',
      [{ ...title('certo', 'V1'), description: 'Fachada do cliente' }],
      [],
      ['certo'],
    ],
    [
      'o título já ligado à venda vale com qualquer texto',
      'PED',
      [{ id: 'certo', quotationId: 'orc-1', description: 'Entrada' }],
      [],
      ['certo'],
    ],
    [
      'a série "LEG-V1" é a V1 de lá',
      'LEG-V1',
      [title('certo', 'V1'), title('da-T1', 'T1')],
      ['LEG-T1'],
      ['certo'],
    ],
    [
      'a V1 não leva o título da V10',
      'V1',
      [title('da-V10', 'V10')],
      ['V10'],
      [],
    ],
    [
      'a série que mudou de nome aqui fica com o título que sobra',
      'Loja',
      [title('certo', 'T1'), title('da-V1', 'V1')],
      ['V1'],
      ['certo'],
    ],
    [
      'só há o título da venda de mesmo número em outra série',
      'LEG-T1',
      [title('da-V1', 'V1')],
      ['LEG-V1'],
      [],
    ],
  ])('%s', async (_, series, titles, otherSeries, expected) => {
    const db = dbWith({ order, series }, titles, otherSeries);

    await expect(oldSystemTitleIds(db as any, 'orc-1')).resolves.toEqual(
      expected,
    );
  });

  it.each([
    ['o orçamento importado e aprovado aqui', { isImported: false }],
    ['a venda sem O.S.', null],
  ])('%s é cobrado aqui: nem procura', async (_, notImported) => {
    const db = dbWith({ order: notImported }, [title('titulo-1', 'V1')]);

    await expect(billedInOldSystem(db as any, 'orc-1')).resolves.toBe(false);
    expect(db.receivable.findMany).not.toHaveBeenCalled();
  });

  it('já cobrada é a que tem título lá', async () => {
    const billed = (titles: Title[]) =>
      billedInOldSystem(dbWith({ order }, titles) as any, 'orc-1');

    await expect(billed([title('titulo-1', 'V1')])).resolves.toBe(true);
    await expect(billed([])).resolves.toBe(false);
  });
});
