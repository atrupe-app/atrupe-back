import { billedInOldSystem, oldSystemTitleIds } from './old-system-title';

type Title = { id: string; quotationId?: string; reference?: string };

describe('oldSystemTitleIds', () => {
  // Outros títulos da empresa: as séries de lá se chamavam V1 e T1
  const references = ['Venda 12-V1 - PLACA', 'Venda 13-T1 - PLACA'];
  const dbWith = (
    sale: { order: { isImported: boolean } | null; series?: string },
    titles: Title[],
    seriesFromThere: string[] = [],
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
    },
    receivable: {
      findMany: jest.fn().mockResolvedValue(titles),
      findFirst: jest.fn(
        async ({ where }) =>
          references.find((text) => text.includes(where.reference.contains)) ??
          null,
      ),
    },
    saleSeries: {
      findMany: jest
        .fn()
        .mockResolvedValue(seriesFromThere.map((code) => ({ code }))),
    },
  });
  const order = { isImported: true };
  const title = (id: string, series: string): Title => ({
    id,
    reference: `Venda 785-${series} - FACHADA`,
  });

  it('procura na empresa, pelo número e pelo vínculo', async () => {
    const db = dbWith({ order, series: 'Loja' }, [title('titulo-1', 'T1')]);

    await oldSystemTitleIds(db as any, 'orc-1');

    // Com o traço, 78 não acha 785. O cliente fica fora da busca
    expect(db.receivable.findMany.mock.calls[0][0].where).toEqual({
      companyId: 'empresa-1',
      isImported: true,
      OR: [
        { quotationId: 'orc-1' },
        { quotationId: null, reference: { startsWith: 'Venda 785-' } },
      ],
    });
    expect(db.receivable.findFirst.mock.calls[0][0].where).toEqual({
      companyId: 'empresa-1',
      isImported: true,
      reference: { contains: '-Loja - ' },
    });
    expect(db.saleSeries.findMany.mock.calls[0][0].where).toEqual({
      companyId: 'empresa-1',
      quotation: {
        some: { companyId: 'empresa-1', order: { isImported: true } },
      },
    });
  });

  it.each([
    [
      'o título já ligado à venda vale com qualquer texto',
      'PED',
      [{ id: 'certo', quotationId: 'orc-1' }, title('da-T1', 'T1')],
      [],
      ['certo'],
    ],
    [
      'a série "LEG-V1" é a V1 de lá',
      'LEG-V1',
      [title('certo', 'V1'), title('da-T1', 'T1')],
      [],
      ['certo'],
    ],
    ['a V1 não leva o título da V10', 'V1', [title('da-V10', 'V10')], [], []],
    [
      'nem o que sobrou de uma série apagada aqui',
      'LEG-V1',
      [title('da-T1', 'T1')],
      [],
      [],
    ],
    [
      'a série que mudou de nome aqui leva o título com o nome antigo',
      'Loja',
      [title('certo', 'T1'), title('da-V1', 'V1')],
      ['Loja', 'LEG-V1'],
      ['certo'],
    ],
  ])('%s', async (_, series, titles, seriesFromThere, expected) => {
    const db = dbWith({ order, series }, titles, seriesFromThere);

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
