import { PdvService } from './pdv.service';

/**
 * A frente de caixa por CNPJ (LL-7): a NFC-e da venda sai pela empresa da
 * frente que a recebeu; frente sem empresa, pela principal.
 */
describe('PdvService.emitNfce: a empresa da frente', () => {
  function setup(frontCompany: string | null) {
    const prisma = {
      pendingSale: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'v-1',
          quotationId: 'q-1',
          total: 1000,
          paid: 1000,
          parts: [{ method: 'PIX', amount: 1000 }],
        }),
      },
      cashSessionMovement: {
        findFirst: jest.fn().mockResolvedValue({
          session: { cashFront: { subCompanyId: frontCompany } },
        }),
      },
      nfce: { findFirst: jest.fn().mockResolvedValue(null) },
      quotationProduct: {
        findMany: jest.fn().mockResolvedValue([
          {
            quantity: 1,
            finalValue: 1000,
            description: 'Adesivo',
            productId: 'p-1',
            product: {
              name: 'Adesivo',
              code: 'ADE',
              fiscalData: {
                productCode: 'ADE',
                ncm: '49119900',
                commercialUnit: 'UN',
                cfopInState: '5102',
                icmsCst: '102',
                pisCst: '49',
                cofinsCst: '49',
              },
            },
          },
        ]),
      },
      paymentCondition: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const nfce = {
      prepareStandalone: jest
        .fn()
        .mockResolvedValue({ naturezaOperacao: 'Venda de mercadoria' }),
      emit: jest.fn().mockResolvedValue({ id: 'n-1', status: 'PROCESSING' }),
    };
    const service = new PdvService(
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      undefined,
      nfce as any,
    );
    return { service, prisma, nfce };
  }
  const user = { userId: 'u1', companyId: 'principal' } as any;

  it('a frente com empresa emite pelo CNPJ dela', async () => {
    const { service, prisma, nfce } = setup('filial');
    await service.emitNfce(user, 'v-1', {});
    expect(nfce.prepareStandalone).toHaveBeenCalledWith('filial');
    expect(nfce.emit).toHaveBeenCalledWith('filial', expect.any(Object));
    // A nota que já existe é procurada nas duas empresas
    expect(prisma.nfce.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          companyId: { in: ['principal', 'filial'] },
        }),
      }),
    );
  });

  it('a frente sem empresa emite pela principal', async () => {
    const { service, nfce } = setup(null);
    await service.emitNfce(user, 'v-1', {});
    expect(nfce.emit).toHaveBeenCalledWith('principal', expect.any(Object));
  });
});
