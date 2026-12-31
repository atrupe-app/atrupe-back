import { ReportService } from './report.service';

/**
 * O relatório financeiro avançado (PDF) por data de emissão trazia títulos
 * de todas as empresas (31/12/2026): o filtro da data trocava o filtro do
 * título inteiro e derrubava o da empresa.
 */
describe('relatório avançado por data de emissão', () => {
  const build = () => {
    const prisma: any = {
      receivableInstallment: { findMany: jest.fn().mockResolvedValue([]) },
      payableInstallment: { findMany: jest.fn().mockResolvedValue([]) },
      company: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ name: 'Empresa', address: [] }),
      },
    };
    const service = new ReportService(
      prisma,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    return { service, prisma };
  };
  const filters = {
    startDate: '2026-12-01',
    endDate: '2026-12-31',
    periodType: 'emission',
  };

  it('receitas: a data de emissão entra junto com a empresa, e não no lugar dela', async () => {
    const { service, prisma } = build();
    await service.getAdvancedFinancialPdfData('c1', {
      ...filters,
      tab: 'receitas',
    } as any);
    const where = prisma.receivableInstallment.findMany.mock.calls[0][0].where;
    expect(where.receivable).toMatchObject({
      companyId: 'c1',
      status: { not: 'CANCELED' },
      referenceDate: {
        gte: new Date('2026-12-01T00:00:00.000Z'),
        lte: new Date('2026-12-31T23:59:59.999Z'),
      },
    });
  });

  it('despesas: o mesmo para o a pagar', async () => {
    const { service, prisma } = build();
    await service.getAdvancedFinancialPdfData('c1', {
      ...filters,
      tab: 'despesas',
    } as any);
    const where = prisma.payableInstallment.findMany.mock.calls[0][0].where;
    expect(where.payable).toMatchObject({
      companyId: 'c1',
      referenceDate: expect.any(Object),
    });
  });

  it('por vencimento, o filtro do título segue só com a empresa e o da parcela leva a data', async () => {
    const { service, prisma } = build();
    await service.getAdvancedFinancialPdfData('c1', {
      ...filters,
      periodType: 'dueDate',
      tab: 'receitas',
    } as any);
    const where = prisma.receivableInstallment.findMany.mock.calls[0][0].where;
    expect(where.receivable.companyId).toBe('c1');
    expect(where.receivable.referenceDate).toBeUndefined();
    expect(where.dueDate).toBeDefined();
  });
});
