import {
  AiFiscalCheckDeniedError,
  AiFiscalCheckService,
} from './ai-fiscal-check.service';

describe('AiFiscalCheckService', () => {
  const user = {
    userId: 'user-1',
    companyId: 'company-1',
    employeeId: 'employee-1',
    isAdmin: false,
  };
  const now = new Date('2026-12-04T12:00:00Z');

  const issuer = {
    id: 'emissor-1',
    name: 'Gráfica Matriz',
    isDefault: true,
    environment: 'PRODUCAO',
    emitCrt: 1,
    defaultNcm: '49119900',
    defaultCfop: '5101',
    codigoServico: null,
    activeEnvironment: null,
    activeEnvironmentNfe: 'PRODUCAO',
    activeEnvironmentNfse: null,
    activeEnvironmentNfce: 'PRODUCAO',
  };

  function makeService(
    overrides: {
      allow?: (resource: string) => boolean;
      issuers?: any[];
      certificate?: any;
      products?: any[];
      checks?: (docType: string) => any[];
      nfes?: any[];
    } = {},
  ) {
    const prisma = {
      invoicyConfig: {
        findMany: jest.fn().mockResolvedValue(overrides.issuers ?? [issuer]),
      },
      digitalCertificate: {
        findUnique: jest
          .fn()
          .mockResolvedValue(
            overrides.certificate === undefined
              ? { expiresAt: new Date('2027-06-01T00:00:00Z') }
              : overrides.certificate,
          ),
      },
      product: {
        findMany: jest.fn().mockResolvedValue(overrides.products ?? []),
      },
      nfe: { findMany: jest.fn().mockResolvedValue(overrides.nfes ?? []) },
      nfse: { findMany: jest.fn().mockResolvedValue([]) },
      nfce: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const abacService = {
      hasAnyPermission: jest.fn(async (_user, permissions: any[]) =>
        permissions.some((p) => (overrides.allow ?? (() => true))(p.resource)),
      ),
    };
    const readiness = {
      checkLocalReadiness: jest.fn(async (_c, _i, _e, docType: string) => ({
        localReady: true,
        checks: overrides.checks?.(docType) ?? [
          { check: 'company_document', status: 'PASS' },
        ],
      })),
    };
    const safety = {
      sanitizeText: jest.fn((value: unknown, max = 500) =>
        String(value).slice(0, max),
      ),
    };
    return {
      service: new AiFiscalCheckService(
        prisma as any,
        abacService as any,
        readiness as any,
        safety as any,
      ),
      prisma,
      readiness,
    };
  }

  it('recusa quem não tem permissão de nota fiscal', async () => {
    const { service, prisma } = makeService({ allow: () => false });
    await expect(service.setupCheck(user, now)).rejects.toBeInstanceOf(
      AiFiscalCheckDeniedError,
    );
    await expect(service.recentRejections(user, now)).rejects.toBeInstanceOf(
      AiFiscalCheckDeniedError,
    );
    expect(prisma.invoicyConfig.findMany).not.toHaveBeenCalled();
  });

  it('a recusa das notas não vale só com a permissão de configurar', async () => {
    const { service } = makeService({
      allow: (resource) => resource === 'nota_fiscal:config',
    });
    await expect(service.setupCheck(user, now)).resolves.toBeDefined();
    await expect(service.recentRejections(user, now)).rejects.toBeInstanceOf(
      AiFiscalCheckDeniedError,
    );
  });

  it('sem emissor, diz só onde configurar', async () => {
    const { service, readiness } = makeService({ issuers: [] });
    await expect(service.setupCheck(user, now)).resolves.toEqual({
      hasIssuer: false,
      whereToFix: 'Configurações › Nota fiscal › Emissores',
    });
    expect(readiness.checkLocalReadiness).not.toHaveBeenCalled();
  });

  it('confere cada documento ligado e junta a pendência repetida', async () => {
    const { service, readiness } = makeService({
      checks: (docType) => [
        {
          check: 'state_registration',
          status: 'FAIL',
          message: 'IE não informada (aceito: dígitos ou ISENTO)',
        },
        ...(docType === 'NFCE'
          ? [
              {
                check: 'nfce_csc',
                status: 'FAIL',
                message: 'CSC não configurado para ambiente PRODUCAO',
              },
            ]
          : []),
      ],
    });
    const result: any = await service.setupCheck(user, now);

    expect(readiness.checkLocalReadiness).toHaveBeenCalledTimes(2);
    expect(readiness.checkLocalReadiness).toHaveBeenCalledWith(
      'company-1',
      'emissor-1',
      'PRODUCAO',
      'NFE',
    );
    expect(result.issuers[0]).toMatchObject({
      name: 'Gráfica Matriz',
      regime: 'Simples Nacional',
      activeDocuments: ['NF-e (Produção)', 'NFC-e (Produção)'],
      ready: false,
      pending: [
        {
          message: 'IE não informada (aceito: dígitos ou ISENTO)',
          documents: ['NF-e', 'NFC-e'],
        },
        {
          message: 'CSC não configurado para ambiente PRODUCAO',
          documents: ['NFC-e'],
        },
      ],
    });
  });

  it('sem documento ligado, confere pela NF-e no ambiente do emissor', async () => {
    const { service, readiness } = makeService({
      issuers: [
        {
          ...issuer,
          environment: 'HOMOLOGACAO',
          activeEnvironmentNfe: null,
          activeEnvironmentNfce: null,
        },
      ],
    });
    const result: any = await service.setupCheck(user, now);
    expect(readiness.checkLocalReadiness).toHaveBeenCalledTimes(1);
    expect(readiness.checkLocalReadiness).toHaveBeenCalledWith(
      'company-1',
      'emissor-1',
      'HOMOLOGACAO',
      'NFE',
    );
    expect(result.issuers[0].activeDocuments).toEqual([]);
    expect(result.issuers[0].ready).toBe(true);
  });

  it.each([
    [null, { status: 'MISSING' }],
    [{ expiresAt: null }, { status: 'UNKNOWN' }],
    [
      { expiresAt: new Date('2026-12-01T00:00:00Z') },
      { status: 'EXPIRED', expiresAt: '2026-12-01', daysLeft: -4 },
    ],
    [
      { expiresAt: new Date('2026-12-24T12:00:00Z') },
      { status: 'EXPIRING', expiresAt: '2026-12-24', daysLeft: 20 },
    ],
    [
      { expiresAt: new Date('2027-01-03T12:00:00Z') },
      { status: 'EXPIRING', expiresAt: '2027-01-03', daysLeft: 30 },
    ],
    [
      { expiresAt: new Date('2027-01-04T12:00:00Z') },
      { status: 'OK', expiresAt: '2027-01-04', daysLeft: 31 },
    ],
  ])('certificado %j', async (certificate, expected) => {
    const { service } = makeService({ certificate });
    const result: any = await service.setupCheck(user, now);
    expect(result.certificate).toEqual(expected);
  });

  it('separa os produtos pelo que falta, sem misturar serviço e mercadoria', async () => {
    const { service } = makeService({
      products: [
        { name: 'Banner', isService: false, fiscalData: null },
        {
          name: 'Cartão',
          isService: false,
          fiscalData: { ncm: '49119900', icmsCst: '102', codigoServico: null },
        },
        {
          name: 'Adesivo',
          isService: false,
          // CST do Regime Normal num emissor do Simples
          fiscalData: { ncm: '39199090', icmsCst: '00', codigoServico: null },
        },
        { name: 'Instalação', isService: true, fiscalData: null },
        {
          name: 'Arte',
          isService: true,
          fiscalData: { ncm: null, icmsCst: null, codigoServico: '13.05' },
        },
      ],
    });
    const result: any = await service.setupCheck(user, now);

    expect(result.products).toEqual({
      scanned: 5,
      truncated: false,
      withoutOwnNcm: {
        count: 1,
        examples: ['Banner'],
        issuerDefaultNcm: '49119900',
        issuerDefaultCfop: '5101',
      },
      cstFromOtherRegime: { count: 1, examples: ['Adesivo'] },
      servicesWithoutServiceCode: { count: 1, examples: ['Instalação'] },
    });
  });

  it('o código de serviço do emissor vale para o serviço sem código', async () => {
    const { service } = makeService({
      issuers: [{ ...issuer, codigoServico: '13.05' }],
      products: [{ name: 'Instalação', isService: true, fiscalData: null }],
    });
    const result: any = await service.setupCheck(user, now);
    expect(result.products.servicesWithoutServiceCode.count).toBe(0);
  });

  it('lista as recusas dos últimos 30 dias, só com número, data e motivo', async () => {
    const { service, prisma } = makeService({
      nfes: [
        {
          numero: 152,
          serie: 1,
          ambiente: 1,
          createdAt: new Date('2026-12-03T15:00:00Z'),
          motivoRejeicao: 'Rejeição 778: Informado NCM inexistente',
          orderId: 'order-9',
          quotationId: 'quotation-9',
        },
      ],
    });
    const result = await service.recentRejections(user, now);

    expect(prisma.nfe.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          companyId: 'company-1',
          status: 'REJECTED',
          createdAt: { gte: new Date('2026-11-04T12:00:00Z') },
        },
        select: {
          numero: true,
          serie: true,
          ambiente: true,
          createdAt: true,
          motivoRejeicao: true,
          orderId: true,
          quotationId: true,
        },
      }),
    );
    expect(result).toEqual({
      period: 'últimos 30 dias',
      count: 1,
      rejections: [
        {
          document: 'NF-e',
          number: 152,
          series: '1',
          environment: 'Produção',
          date: '2026-12-03',
          reason: 'Rejeição 778: Informado NCM inexistente',
          // O link vai para a O.S. de origem, que vale mais que o orçamento
          url: '/vendas/ordens-de-servico/order-9',
        },
      ],
      whereToSee: 'Nota fiscal › Notas emitidas, filtro Rejeitadas',
    });
  });
});
