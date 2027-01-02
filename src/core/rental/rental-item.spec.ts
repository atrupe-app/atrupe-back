import {
  assertRentalFree,
  holdingQuotations,
  ongoingRentals,
  renewedRental,
  rentalItemData,
  rentalReservations,
} from './rental-item';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

describe('A locação no item do orçamento (área 14)', () => {
  const db = (variations: { id: string; rentalDays: number | null }[] = []) =>
    ({
      productVariation: { findMany: jest.fn().mockResolvedValue(variations) },
    }) as any;
  const outdoor = { id: 'p1', structure: 'RENTAL', rentalDays: 14 };

  it('o fim sai do início e dos dias do período', async () => {
    const data = await rentalItemData(db(), outdoor, null, '2026-12-01');
    expect(data).toEqual({
      rentalStart: day('2026-12-01'),
      rentalEnd: day('2026-12-14'),
      rentalDays: 14,
    });
  });

  it('com variação, valem os dias dela', async () => {
    const data = await rentalItemData(
      db([{ id: 'tri', rentalDays: 90 }]),
      outdoor,
      'tri',
      '2026-12-01',
    );
    expect(data.rentalDays).toBe(90);
    expect(data.rentalEnd).toEqual(day('2027-02-28'));
  });

  it('o produto que não é de locação, ou sem início, limpa os campos', async () => {
    const empty = {
      rentalStart: null,
      rentalEnd: null,
      rentalDays: null,
    };
    expect(
      await rentalItemData(
        db(),
        { ...outdoor, structure: 'STANDARD' },
        null,
        '2026-12-01',
      ),
    ).toEqual(empty);
    expect(await rentalItemData(db(), outdoor, null, null)).toEqual(empty);
  });
});

describe('A reserva do bem único (LC-8)', () => {
  const today = day('2026-11-28');

  it('Digitação não reserva; Aguardando reserva até vencer; aprovado confirma', () => {
    expect(holdingQuotations('c1', today)).toEqual({
      companyId: 'c1',
      isActive: true,
      OR: [
        { status: { in: ['APPROVED', 'PENDING_PAYMENT'] } },
        {
          status: 'DONE',
          // A proposta vence no dia do Brasil: meia-noite de Brasília
          OR: [
            { dueDate: null },
            { dueDate: { gte: new Date('2026-11-28T03:00:00Z') } },
          ],
        },
      ],
      // A O.S. cancelada não segura o bem
      NOT: [{ order: { is: { status: 'CANCELED' } } }],
    });
  });

  const row = (over: Record<string, unknown> = {}) => ({
    id: 'item-2',
    quantity: 1,
    rentalStart: day('2026-12-05'),
    rentalEnd: day('2026-12-18'),
    variation: { name: 'Bissemana' },
    quotation: {
      id: 'q2',
      quotationNumber: 38,
      status: 'DONE',
      dueDate: day('2026-12-01'),
      client: { name: 'Supermercado Bom Preço' },
    },
    ...over,
  });

  it('procura o que cruza o período e tira o próprio item da conta', async () => {
    const findMany = jest.fn().mockResolvedValue([row()]);
    const list = await rentalReservations(
      { quotationProduct: { findMany } } as any,
      {
        companyId: 'c1',
        productId: 'p1',
        start: day('2026-12-01'),
        end: day('2026-12-14'),
        exceptItemId: 'item-1',
        now: new Date('2026-11-28T15:00:00Z'),
      },
    );
    expect(findMany.mock.calls[0][0].where).toMatchObject({
      productId: 'p1',
      id: { not: 'item-1' },
      rentalStart: { not: null, lte: day('2026-12-14') },
      rentalEnd: { gte: day('2026-12-01') },
    });
    expect(list[0]).toMatchObject({
      quotationNumber: 38,
      client: 'Supermercado Bom Preço',
      confirmed: false,
      validUntil: day('2026-12-01'),
    });
  });

  const item = (over: Record<string, unknown> = {}) => ({
    id: 'item-1',
    productId: 'p1',
    rentalStart: day('2026-12-01'),
    rentalEnd: day('2026-12-14'),
    product: { name: 'Outdoor Av. Brasil, 1200' },
    quotation: { companyId: 'c1' },
    ...over,
  });

  const findFirst = jest.fn().mockResolvedValue(null);

  it('recusa o período que outro orçamento já segura', async () => {
    const findMany = jest
      .fn()
      .mockResolvedValueOnce([item()])
      .mockResolvedValueOnce([row()]);
    await expect(
      assertRentalFree(
        { quotationProduct: { findMany, findFirst } } as any,
        'q1',
        today,
      ),
    ).rejects.toThrow(
      'O período já está reservado: Outdoor Av. Brasil, 1200 está reservado de 05/12/2026 a 18/12/2026, no orçamento 38 (Supermercado Bom Preço).',
    );
  });

  it('recusa o mesmo bem duas vezes no mesmo orçamento', async () => {
    const findMany = jest
      .fn()
      .mockResolvedValueOnce([
        item(),
        item({ id: 'item-9', rentalStart: day('2026-12-10') }),
      ]);
    const twin = jest.fn().mockResolvedValue({ id: 'item-9' });
    await expect(
      assertRentalFree(
        { quotationProduct: { findMany, findFirst: twin } } as any,
        'q1',
        today,
      ),
    ).rejects.toThrow('aparece duas vezes neste orçamento');
    expect(twin.mock.calls[0][0].where).toMatchObject({
      quotationId: 'q1',
      productId: 'p1',
      id: { not: 'item-1' },
    });
  });

  it('passa quando o período está livre', async () => {
    const findMany = jest
      .fn()
      .mockResolvedValueOnce([item()])
      .mockResolvedValueOnce([]);
    await expect(
      assertRentalFree(
        { quotationProduct: { findMany, findFirst } } as any,
        'q1',
        today,
      ),
    ).resolves.toBeUndefined();
  });

  it('o bem único sem o início não reserva nada: recusa', async () => {
    const findMany = jest
      .fn()
      .mockResolvedValueOnce([item({ rentalStart: null, rentalEnd: null })]);
    await expect(
      assertRentalFree(
        { quotationProduct: { findMany, findFirst } } as any,
        'q1',
        today,
      ),
    ).rejects.toThrow(
      'Informe o início da locação de Outdoor Av. Brasil, 1200',
    );
  });
});

describe('Renovar a locação', () => {
  it('o mesmo período, a partir do dia seguinte ao fim', () => {
    expect(
      renewedRental({ rentalEnd: day('2026-12-14'), rentalDays: 14 }),
    ).toEqual({
      rentalStart: day('2026-12-15'),
      rentalEnd: day('2026-12-28'),
      rentalDays: 14,
    });
  });

  it('o item sem datas não leva nada', () => {
    expect(renewedRental({ rentalEnd: null, rentalDays: null })).toEqual({});
  });
});

describe('As locações em andamento', () => {
  const row = (start: string, end: string) => ({
    id: `i-${end}`,
    quantity: 1,
    description: null,
    rentalStart: day(start),
    rentalEnd: day(end),
    rentalDays: 14,
    product: { name: 'Outdoor Av. Brasil, 1200' },
    variation: { name: 'Bissemana' },
    quotation: {
      id: 'q1',
      quotationNumber: 41,
      client: { name: 'Loja Mundo Kids' },
      seller: { name: 'Ana' },
      order: { id: 'o1' },
    },
  });

  it('só as aprovadas que não terminaram, do vendedor quando ele é limitado', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    await ongoingRentals({ quotationProduct: { findMany } } as any, {
      companyId: 'c1',
      sellerId: 's1',
      now: new Date('2026-11-28T15:00:00Z'),
    });
    expect(findMany.mock.calls[0][0].where).toMatchObject({
      rentalEnd: { gte: day('2026-11-28') },
      quotation: { companyId: 'c1', status: 'APPROVED', sellerId: 's1' },
    });
  });

  it('avisa a que vence em até 15 dias e já começou', async () => {
    const findMany = jest
      .fn()
      .mockResolvedValue([
        row('2026-11-20', '2026-12-03'),
        row('2026-11-01', '2027-01-30'),
        row('2026-12-05', '2026-12-10'),
      ]);
    const list = await ongoingRentals(
      { quotationProduct: { findMany } } as any,
      { companyId: 'c1', now: new Date('2026-11-28T15:00:00Z') },
    );
    expect(
      list.map((item) => [item.daysLeft, item.started, item.expiring]),
    ).toEqual([
      [6, true, true],
      [64, true, false],
      [13, false, false],
    ]);
    expect(list[0]).toMatchObject({
      name: 'Outdoor Av. Brasil, 1200',
      client: 'Loja Mundo Kids',
      orderId: 'o1',
    });
  });

  it('a imagem é a do item do orçamento ou, sem ela, a do produto', async () => {
    const base = row('2026-11-20', '2026-12-03');
    const product = { ...base.product, imageUrl: 'produto.jpg' };
    const findMany = jest.fn().mockResolvedValue([
      { ...base, product, imageUrl: 'item.jpg' },
      { ...base, product, imageUrl: null },
      { ...base, imageUrl: null },
    ]);
    const list = await ongoingRentals(
      { quotationProduct: { findMany } } as any,
      { companyId: 'c1', now: new Date('2026-11-28T15:00:00Z') },
    );
    expect(list.map((item) => item.imageUrl)).toEqual([
      'item.jpg',
      'produto.jpg',
      null,
    ]);
  });
});
