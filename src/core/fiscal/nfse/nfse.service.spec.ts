import { Test, TestingModule } from '@nestjs/testing';
import { NfseService } from './nfse.service';
import { PrismaService } from 'nestjs-prisma';
import { InvoicyService } from '../invoicy/invoicy.service';
import { InvoicyApiService } from '../invoicy/invoicy-api.service';
import { FiscalCredentialResolverService } from '../shared/fiscal-credential-resolver.service';
import { MailService } from '../../mail/mail.service';
import { ProductFiscalService } from '../product-fiscal/product-fiscal.service';
import {
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { NfseStatus, OrderStatus } from '@prisma/client';
import { fetchCepData } from '../utils/cep.util';

// Mock fetchCepData para evitar chamadas HTTP reais
jest.mock('../utils/cep.util', () => ({
  fetchCepData: jest.fn().mockResolvedValue({
    cep: '01310100',
    logradouro: 'Avenida Paulista',
    bairro: 'Bela Vista',
    cidade: 'São Paulo',
    uf: 'SP',
    codigoIbge: '3550308',
  }),
}));

const mockCompanyId = 'company-uuid-123';
const mockOrderId = 'order-uuid-456';
const mockNfseId = 'nfse-uuid-789';

const mockOrder = {
  id: mockOrderId,
  companyId: mockCompanyId,
  quotationId: 'quotation-1',
  status: 'COMPLETED',
  nfes: [],
  nfeOrders: [],
  nfses: [],
  nfces: [],
  items: [
    {
      id: 'item-1',
      product: {
        id: 'service-1',
        name: 'Consultoria',
        isService: true,
        fiscalData: {
          codigoServico: '1.05',
          aliquotaIss: 5,
          discriminacao: 'Serviço de consultoria em TI',
        },
      },
      quantity: 1,
      unitValue: 500,
    },
  ],
  client: {
    id: 'client-1',
    name: 'Cliente Teste',
    document: '12345678901234',
    corporateName: 'Cliente Teste LTDA',
    cnpj: '12345678901234',
    email: 'cliente@teste.com',
    address: [
      {
        street: 'Avenida Paulista',
        number: '1000',
        neighborhood: 'Bela Vista',
        city: 'São Paulo',
        state: 'SP',
        zipcode: '01310100',
      },
    ],
  },
  company: {
    id: mockCompanyId,
    name: 'Empresa Teste LTDA',
    document: '12345678000123',
  },
};

const mockNfse = {
  id: mockNfseId,
  companyId: mockCompanyId,
  orderId: mockOrderId,
  numero: 1,
  serie: 'A1',
  rpsNumero: 1,
  rpsSerie: 'A1',
  status: NfseStatus.PENDING,
  ambiente: 2,
  valorServicos: 500,
};

const mockInvoicyResponse = [
  {
    Codigo: 100,
    Descricao: 'Documentos processados com sucesso',
    Documentos: [
      {
        DocProtocolo: '123456789',
        DocIDUnico: 'unique-id-123',
        DocPDFDownload: 'https://invoicy.com/pdf/123',
        DocXMLBase64: 'base64xml',
        NFSe: {
          NFSeNumero: 1,
          NFSeCodVerificacao: 'ABC123',
        },
        Situacao: {
          SitCodigo: 100,
          SitDescricao: 'NFS-e autorizada',
        },
      },
    ],
  },
];

const mockPrismaService = {
  order: { findUnique: jest.fn(), findFirst: jest.fn() },
  company: { findUnique: jest.fn() },
  quotation: {
    findFirst: jest.fn(),
    findMany: jest.fn(),
    count: jest.fn(async (args: any) => args?.where?.id?.in?.length ?? 0),
  },
  nfse: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    count: jest.fn(),
  },
  invoicyConfig: { findFirst: jest.fn() },
  $queryRaw: jest.fn(),
  $executeRaw: jest.fn(),
  $transaction: jest.fn((callback) => callback(mockPrismaService)),
};

const mockInvoicyService = {
  getDefaultConfig: jest.fn(),
  getConfig: jest.fn(),
  incrementRpsNumber: jest.fn(),
  incrementNfseRpsNumber: jest.fn().mockResolvedValue(1),
};

const mockFiscalCredentialResolver = {
  resolveEnvironmentFromConfig: jest.fn().mockReturnValue('HOMOLOGACAO'),
  assertEnvironmentReady: jest.fn().mockResolvedValue(undefined),
  reserveNfseRpsNumber: jest
    .fn()
    .mockResolvedValue({ reservedNumber: 1, series: 'A1' }),
};

const mockInvoicyApiService = {
  emitNfse: jest.fn(),
  cancelNfse: jest.fn(),
  getStatusNfse: jest.fn(),
  consultNfse: jest.fn(),
};

describe('NfseService', () => {
  let service: NfseService;
  let prisma: typeof mockPrismaService;
  let invoicyApiService: typeof mockInvoicyApiService;
  let mailService: { sendEmail: jest.Mock };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockPrismaService.$transaction.mockImplementation((callback) =>
      callback(mockPrismaService),
    );
    mockPrismaService.$queryRaw.mockResolvedValue([
      { id: 'config-1', proximoRpsNfse: 1, serieNfse: 'A1' },
    ]);
    mockPrismaService.$executeRaw.mockResolvedValue(1);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NfseService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: InvoicyService, useValue: mockInvoicyService },
        { provide: InvoicyApiService, useValue: mockInvoicyApiService },
        {
          provide: FiscalCredentialResolverService,
          useValue: mockFiscalCredentialResolver,
        },
        {
          provide: MailService,
          useValue: { sendEmail: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: ProductFiscalService,
          useValue: { avaliarCadastroFiscal: jest.fn().mockReturnValue([]) },
        },
      ],
    }).compile();

    service = module.get<NfseService>(NfseService);
    prisma = module.get(PrismaService);
    invoicyApiService = module.get(InvoicyApiService);
    mailService = module.get(MailService) as unknown as {
      sendEmail: jest.Mock;
    };
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('findAll', () => {
    it('should return paginated list of NFSes', async () => {
      prisma.nfse.findMany.mockResolvedValue([mockNfse]);
      prisma.nfse.count.mockResolvedValue(1);

      const result = await service.findAll(mockCompanyId, {});

      expect(result.items).toHaveLength(1);
      expect(result.total).toBe(1);
    });
  });

  describe('findById', () => {
    it('should return NFSe when found', async () => {
      prisma.nfse.findFirst.mockResolvedValue(mockNfse);

      const result = await service.findById(mockNfseId, mockCompanyId);

      expect(result.id).toBe(mockNfseId);
    });

    it('should throw NotFoundException when not found', async () => {
      prisma.nfse.findFirst.mockResolvedValue(null);

      await expect(service.findById('invalid', mockCompanyId)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('emitFromOrder', () => {
    beforeEach(() => {
      // Mock quotation para emitFromOrder
      prisma.quotation.findFirst.mockResolvedValue({
        id: 'quotation-1',
        companyId: mockCompanyId,
        order: mockOrder,
        client: mockOrder.client,
        quotationProduct: [
          {
            id: 'qp-1',
            productId: 'service-1',
            quantity: 1,
            finalValue: 500,
            totalValue: 500,
            product: mockOrder.items[0].product,
          },
        ],
      });
      prisma.order.findUnique.mockResolvedValue(mockOrder);
      prisma.order.findFirst.mockResolvedValue(mockOrder);
      prisma.company.findUnique.mockResolvedValue(mockOrder.company);
      mockInvoicyService.getConfig.mockResolvedValue({
        id: 'config-1',
        serieNfse: 'A1',
        proximoRpsNfse: 1,
        activeNumbering: {
          nfe: { environment: 'HOMOLOGACAO', series: 1, nextNumber: 1 },
          nfce: { environment: 'HOMOLOGACAO', series: 1, nextNumber: 1 },
          nfse: { environment: 'HOMOLOGACAO', series: 'A1', nextNumber: 1 },
        },
        ambiente: 2,
        isActive: true,
        ibgeCode: '4314902',
        aliquotaIss: 5,
        codigoServico: '1.05',
        emitCrt: 1,
        company: {
          cnpj: '12345678000123',
          legalName: 'Empresa Teste LTDA',
          name: 'Empresa Teste',
          municipalRegistration: '12345',
          stateRegistration: '1234567890',
          address: {
            street: 'Rua Teste',
            number: '100',
            neighborhood: 'Centro',
            city: 'Porto Alegre',
            state: 'RS',
            zipcode: '90000000',
          },
        },
      });
      mockInvoicyService.getDefaultConfig.mockResolvedValue({
        serieNfse: 'A1',
        proximoRpsNfse: 1,
        ambiente: 2,
      });
      invoicyApiService.emitNfse.mockResolvedValue(mockInvoicyResponse);
      prisma.nfse.create.mockResolvedValue(mockNfse);
      prisma.nfse.update.mockResolvedValue({
        ...mockNfse,
        status: NfseStatus.AUTHORIZED,
      });
    });

    /**
     * finNFSe e' 1-1 no layout da Reforma do provedor e vem logo depois de
     * tpAmb no XSD. Omitido, o provedor preenchia sozinho — e no emissor fora
     * do Simples escrevia a tag fora de posicao no DPS (E1235).
     */
    it('declara a finalidade da NFS-e como regular', async () => {
      await service.emitFromOrder(mockCompanyId, {
        orderId: mockOrderId,
        codigoServico: '1.05',
        discriminacao: 'Serviço de consultoria em TI',
      });

      const [, documentos] = invoicyApiService.emitNfse.mock.calls.at(-1);
      expect(documentos[0].Documento.RPS[0].finNFSe).toBe(0);
    });

    it('should emit NFSe from order', async () => {
      const result = await service.emitFromOrder(mockCompanyId, {
        orderId: mockOrderId,
        codigoServico: '1.05',
        discriminacao: 'Serviço de consultoria em TI',
      });

      expect(result).toBeDefined();
      expect(invoicyApiService.emitNfse).toHaveBeenCalled();
    });

    it('should retry without provider municipal registration when city rejects IM', async () => {
      mockInvoicyApiService.emitNfse
        .mockImplementationOnce(async (_companyId, payloads) => {
          expect(payloads[0].Documento.RPS[0].Prestador.IM).toBe('12345');
          return [
            {
              Codigo: 100,
              Descricao: 'Documentos processados com sucesso',
              Documentos: [
                {
                  Situacao: {
                    SitCodigo: 2,
                    SitDescricao:
                      'Pendente - [#inv0405] - Mensagem retornada pela prefeitura: Código: E0120, Mensagem: IM do prestador nao deve ser informado',
                  },
                },
              ],
            },
          ];
        })
        .mockImplementationOnce(async (_companyId, payloads) => {
          expect(payloads[0].Documento.RPS[0].Prestador.IM).toBeUndefined();
          return mockInvoicyResponse;
        });

      const result = await service.emitFromOrder(mockCompanyId, {
        orderId: mockOrderId,
        codigoServico: '1.05',
        discriminacao: 'Serviço de consultoria em TI',
      });

      expect(result).toBeDefined();
      expect(invoicyApiService.emitNfse).toHaveBeenCalledTimes(2);
    });

    /**
     * cIndOp e' obrigatorio no layout da Reforma e estavel para a maioria dos
     * emissores — sem padrao, o usuario digitava a cada nota.
     */
    /**
     * A prévia roda o mesmo montador do RPS que a emissão. Se alguém
     * acrescentar uma regra só no caminho da emissão, a nota passa a sair
     * diferente do que o usuário conferiu — e é este teste que quebra.
     */
    describe('preview', () => {
      const dtoDaOrdem = {
        orderId: mockOrderId,
        codigoServico: '1.05',
        discriminacao: 'Servico de consultoria em TI',
      };

      beforeEach(() => {
        // dEmis/dCompetencia usam `new Date()`: sem relógio fixo, prévia e
        // emissão diferem por milissegundos.
        jest.useFakeTimers().setSystemTime(new Date('2026-09-08T12:00:00Z'));
      });

      afterEach(() => {
        jest.useRealTimers();
      });

      const rpsEnviado = () =>
        invoicyApiService.emitNfse.mock.calls.at(-1)[1][0];

      it('gera o mesmo RPS que a emissão a partir da ordem', async () => {
        const previa = await service.previewFromOrder(
          mockCompanyId,
          dtoDaOrdem as any,
        );
        await service.emitFromOrder(mockCompanyId, dtoDaOrdem as any);

        expect(previa.payloadInvoicy).toEqual(rpsEnviado());
      });

      it('não reserva RPS, não cria registro e não chama a prefeitura', async () => {
        await service.previewFromOrder(mockCompanyId, dtoDaOrdem as any);

        expect(
          mockFiscalCredentialResolver.reserveNfseRpsNumber,
        ).not.toHaveBeenCalled();
        expect(prisma.nfse.create).not.toHaveBeenCalled();
        expect(prisma.nfse.update).not.toHaveBeenCalled();
        expect(invoicyApiService.emitNfse).not.toHaveBeenCalled();
      });

      it('usa o próximo RPS do emissor e diz que ele é previsto', async () => {
        const previa = await service.previewFromOrder(
          mockCompanyId,
          dtoDaOrdem as any,
        );

        expect(previa.documento?.rpsPrevisto).toBe(1);
        expect(previa.documento?.rpsSerie).toBe('A1');
        // Quem numera a NFS-e é a prefeitura, no retorno da recepção.
        expect(previa.documento?.numeroNfse).toBeNull();
        expect(previa.avisos.join(' ')).toMatch(/previsto/i);
      });

      /**
       * O grupo IBSCBS e' tudo ou nada, entao os indicadores da Reforma sao
       * descartados quando o servico nao tem CST e cClassTrib. O descarte
       * evita o E1235, mas passaria despercebido: a conferencia precisa
       * dizer, inclusive quando o valor vinha do padrao do emissor.
       */
      it('avisa quando os indicadores da Reforma serao descartados', async () => {
        const configBase = await mockInvoicyService.getConfig();
        mockInvoicyService.getConfig.mockResolvedValue({
          ...configBase,
          indicadorOperacaoNfse: '100301',
        });

        const previa = await service.previewFromOrder(
          mockCompanyId,
          dtoDaOrdem as any,
        );

        expect(previa.avisos.join(' ')).toMatch(
          /não serão enviados.*CST e Classificação/i,
        );
        expect(previa.documento?.cIndOp).toBeNull();
      });

      it('nao avisa quando o servico tem CST e classificacao', async () => {
        const configBase = await mockInvoicyService.getConfig();
        mockInvoicyService.getConfig.mockResolvedValue({
          ...configBase,
          indicadorOperacaoNfse: '100301',
        });

        const previa = await service.previewFromOrder(mockCompanyId, {
          ...(dtoDaOrdem as any),
          cstIbsCbs: '000',
          codClassificacao: '000001',
        });

        expect(previa.avisos.join(' ')).not.toMatch(/não serão enviados/i);
        expect(previa.documento?.cIndOp).toBe('100301');
      });

      it('avisa que os reenvios automáticos podem alterar o payload', async () => {
        const previa = await service.previewFromOrder(
          mockCompanyId,
          dtoDaOrdem as any,
        );

        expect(previa.avisos.join(' ')).toMatch(/E0120/);
        expect(previa.avisos.join(' ')).toMatch(/E0166/);
      });

      /** A prévia abre mesmo com a nota inválida: é para isso que ela serve. */
      it('devolve os bloqueios em vez de lançar', async () => {
        mockInvoicyService.getConfig.mockResolvedValue({
          ...(await mockInvoicyService.getConfig()),
          aliquotaIss: null,
        });

        const previa = await service.preview(mockCompanyId, {
          tomador: {
            cnpj: '12345678901234',
            razaoSocial: 'Cliente Teste LTDA',
            endereco: 'Avenida Paulista',
            numero: '1000',
            bairro: 'Bela Vista',
            cep: '01310100',
            codigoMunicipio: '3550308',
          },
          codigoServico: '1.05',
          codigoMunicipio: '4314902',
          discriminacao: 'teste',
          valorServicos: 100,
          naturezaOperacao: 1,
        } as any);

        expect(previa.podeEmitir).toBe(false);
        expect(previa.bloqueios.join(' ')).toMatch(/Alíquota de ISS/i);
        expect(previa.payloadInvoicy).toBeUndefined();
      });
    });

    describe('indicador de operacao (cIndOp)', () => {
      const rpsEnviado = () =>
        mockInvoicyApiService.emitNfse.mock.calls.at(-1)[1][0].Documento.RPS[0];

      const comIndicadorPadrao = async (indicadorOperacaoNfse: unknown) => {
        const configBase = await mockInvoicyService.getConfig();
        mockInvoicyService.getConfig.mockResolvedValue({
          ...configBase,
          indicadorOperacaoNfse,
        });
      };

      // cIndOp mora no grupo IBSCBS, que so' e' valido com os valores: os
      // testes informam CST e cClassTrib como o cadastro faz. O NBS vai
      // junto porque, declarado o grupo, a prefeitura passa a exigi-lo.
      const grupo = {
        cstIbsCbs: '000',
        codClassificacao: '000001',
        nbs: '121012200',
      };

      it('usa o padrao do emissor quando a emissao nao informa', async () => {
        await comIndicadorPadrao('100301');

        await service.emitFromOrder(mockCompanyId, {
          orderId: mockOrderId,
          codigoServico: '1.05',
          discriminacao: 'Servico de consultoria em TI',
          ...grupo,
        } as any);

        expect(rpsEnviado().cIndOp).toBe('100301');
      });

      it('deixa a emissao sobrepor o padrao', async () => {
        await comIndicadorPadrao('100301');

        await service.emitFromOrder(mockCompanyId, {
          orderId: mockOrderId,
          codigoServico: '1.05',
          discriminacao: 'Servico de consultoria em TI',
          cIndOp: '100999',
          ...grupo,
        } as any);

        expect(rpsEnviado().cIndOp).toBe('100999');
      });

      /**
       * Este e' o caso que a Clapp bateu: emissor com indicador padrao e
       * servico sem CST (o cadastro nao salvava). O provedor montava
       * <IBSCBS> so' com o cabecalho e a prefeitura recusava o esquema
       * (E1235 — "The element IBSCBS ... has incomplete content").
       */
      it('nao envia o indicador quando o servico nao tem CST nem cClassTrib', async () => {
        await comIndicadorPadrao('100301');

        await service.emitFromOrder(mockCompanyId, {
          orderId: mockOrderId,
          codigoServico: '1.05',
          discriminacao: 'Servico de consultoria em TI',
        });

        const rps = rpsEnviado();
        expect(rps).not.toHaveProperty('cIndOp');
        expect(rps.Servico).not.toHaveProperty('IBSCBS');
      });

      /** Emissor sem padrao segue como antes: o campo simplesmente nao vai. */
      it('omite o campo quando nao ha padrao nem valor na emissao', async () => {
        await comIndicadorPadrao(null);

        await service.emitFromOrder(mockCompanyId, {
          orderId: mockOrderId,
          codigoServico: '1.05',
          discriminacao: 'Servico de consultoria em TI',
        });

        expect(rpsEnviado()).not.toHaveProperty('cIndOp');
      });
    });

    /**
     * Declarado o grupo IBS/CBS, a prefeitura cobra o item da NBS (E0322) e o
     * Indicador de Operação (E0860). A Fenix descobriu os dois na recusa, uma
     * emissão queimada para cada — barrar antes evita gastar número de RPS.
     */
    describe('exigencias do grupo IBS/CBS', () => {
      const dtoComIbsCbs = (extras: Record<string, any> = {}) =>
        ({
          tomador: {
            cnpj: '12345678901234',
            razaoSocial: 'Cliente Teste LTDA',
            endereco: 'Avenida Paulista',
            numero: '1000',
            bairro: 'Bela Vista',
            cep: '01310100',
            codigoMunicipio: '3550308',
          },
          codigoServico: '1.05',
          codigoMunicipio: '4314902',
          discriminacao: 'teste',
          valorServicos: 100,
          aliquotaIss: 2,
          naturezaOperacao: 1,
          cstIbsCbs: '000',
          codClassificacao: '000001',
          ...extras,
        }) as any;

      it('barra a emissao sem Indicador de Operacao e sem NBS', async () => {
        await expect(
          service.emit(mockCompanyId, dtoComIbsCbs()),
        ).rejects.toThrow(/Indicador de Operação[\s\S]*NBS/);

        expect(invoicyApiService.emitNfse).not.toHaveBeenCalled();
        expect(prisma.nfse.create).not.toHaveBeenCalled();
      });

      it('o padrao do emissor resolve o Indicador de Operacao', async () => {
        const configBase = await mockInvoicyService.getConfig();
        mockInvoicyService.getConfig.mockResolvedValue({
          ...configBase,
          indicadorOperacaoNfse: '100301',
        });
        mockInvoicyApiService.emitNfse.mockResolvedValue(mockInvoicyResponse);

        await service.emit(mockCompanyId, dtoComIbsCbs({ nbs: '121012200' }));

        expect(invoicyApiService.emitNfse).toHaveBeenCalled();
      });

      it('NBS no item dispensa o do servico', async () => {
        mockInvoicyApiService.emitNfse.mockResolvedValue(mockInvoicyResponse);

        await service.emit(
          mockCompanyId,
          dtoComIbsCbs({
            cIndOp: '100301',
            itens: [
              {
                codigo: '1',
                descricao: 'servico',
                quantidade: 1,
                valorUnitario: 100,
                nbs: '121012200',
              },
            ],
          }),
        );

        expect(invoicyApiService.emitNfse).toHaveBeenCalled();
      });

      // A base de hoje: quase todo serviço não tem CST. Esses não podem ser
      // barrados por campos que a prefeitura só cobra de quem declara o grupo.
      it('servico sem CST continua emitindo sem NBS nem cIndOp', async () => {
        mockInvoicyApiService.emitNfse.mockResolvedValue(mockInvoicyResponse);

        await service.emit(
          mockCompanyId,
          dtoComIbsCbs({ cstIbsCbs: undefined, codClassificacao: undefined }),
        );

        expect(invoicyApiService.emitNfse).toHaveBeenCalled();
      });

      it('a previa reprova a nota com o mesmo motivo', async () => {
        const previa = await service.preview(mockCompanyId, dtoComIbsCbs());

        expect(previa.podeEmitir).toBe(false);
        expect(previa.bloqueios.join(' ')).toMatch(/Indicador de Operação/);
        expect(previa.bloqueios.join(' ')).toMatch(/NBS/);
      });
    });

    describe('reenvio do E0166 (RegApuracao)', () => {
      const rejeicaoE0166 = [
        {
          Codigo: 100,
          Descricao: 'Documentos processados com sucesso',
          Documentos: [
            {
              Situacao: {
                SitCodigo: 2,
                SitDescricao:
                  'Pendente - Mensagem retornada pela prefeitura: Codigo: E0166, Mensagem: Regime de apuracao obrigatorio',
              },
            },
          ],
        },
      ];

      /**
       * Emissor com `emitCrt` nulo e' o caso que motivou o fallback: o payload
       * nao leva regApTribSN, a prefeitura recusa, e o reenvio o acrescenta.
       * Com CRT 1 o campo ja' vai no primeiro envio e nao ha' o que reenviar.
       */
      it('reenvia declarando o Simples quando o emissor nao tem CRT definido', async () => {
        const configBase = await mockInvoicyService.getConfig();
        mockInvoicyService.getConfig.mockResolvedValue({
          ...configBase,
          emitCrt: null,
        });
        mockInvoicyApiService.emitNfse
          .mockResolvedValueOnce(rejeicaoE0166)
          .mockResolvedValueOnce(mockInvoicyResponse);

        await service.emitFromOrder(mockCompanyId, {
          orderId: mockOrderId,
          codigoServico: '1.05',
          discriminacao: 'Servico de consultoria em TI',
        });

        expect(invoicyApiService.emitNfse).toHaveBeenCalledTimes(2);
        const reenvio =
          mockInvoicyApiService.emitNfse.mock.calls[1][1][0].Documento.RPS[0];
        expect(reenvio.regApTribSN).toBe(1);
        expect(reenvio.OptSN).toBe(1);
      });

      /**
       * O reenvio declara a empresa como ME/EPP optante do Simples. Para um
       * emissor do Regime Normal isso e' declaracao falsa numa nota fiscal —
       * a rejeicao tem de subir em vez de ser contornada.
       */
      it('nao reenvia declarando Simples para emissor do Regime Normal', async () => {
        const configBase = await mockInvoicyService.getConfig();
        mockInvoicyService.getConfig.mockResolvedValue({
          ...configBase,
          emitCrt: 3,
        });
        mockInvoicyApiService.emitNfse.mockResolvedValue(rejeicaoE0166);

        // A rejeicao sobe para o usuario: e' ele quem sabe o que o municipio
        // exige de uma empresa fora do Simples.
        await expect(
          service.emitFromOrder(mockCompanyId, {
            orderId: mockOrderId,
            codigoServico: '1.05',
            discriminacao: 'Servico de consultoria em TI',
          }),
        ).rejects.toThrow(/E0166/);

        expect(invoicyApiService.emitNfse).toHaveBeenCalledTimes(1);
        const enviado =
          mockInvoicyApiService.emitNfse.mock.calls[0][1][0].Documento.RPS[0];
        expect(enviado.OptSN).toBe(2);
        expect(enviado.regApTribSN).toBeUndefined();
      });

      /**
       * O reenvio acrescenta regApTribSN e RegEspTrib 6, que sao os campos de
       * ME/EPP. Para um MEI isso trocaria o regime dele por outro so' para
       * vencer a rejeicao — o payload dele ja' sai completo, com OptSN 1 e
       * RegEspTrib 5, entao nao ha' o que reenviar.
       */
      it('nao reenvia declarando ME/EPP para emissor MEI', async () => {
        const configBase = await mockInvoicyService.getConfig();
        mockInvoicyService.getConfig.mockResolvedValue({
          ...configBase,
          emitCrt: 4,
          regimeEspecialTributacao: null,
        });
        mockInvoicyApiService.emitNfse.mockResolvedValue(rejeicaoE0166);

        await expect(
          service.emitFromOrder(mockCompanyId, {
            orderId: mockOrderId,
            codigoServico: '1.05',
            discriminacao: 'Servico de consultoria em TI',
          }),
        ).rejects.toThrow(/E0166/);

        expect(invoicyApiService.emitNfse).toHaveBeenCalledTimes(1);
        const enviado =
          mockInvoicyApiService.emitNfse.mock.calls[0][1][0].Documento.RPS[0];
        expect(enviado.OptSN).toBe(1);
        expect(enviado.RegEspTrib).toBe(5);
        expect(enviado.regApTribSN).toBeUndefined();
      });
    });

    it('should only include service items', async () => {
      const orderWithProducts = {
        ...mockOrder,
        items: [
          ...mockOrder.items,
          { product: { isService: false }, quantity: 1, unitValue: 100 },
        ],
      };
      prisma.order.findUnique.mockResolvedValue(orderWithProducts);

      await service.emitFromOrder(mockCompanyId, {
        orderId: mockOrderId,
        codigoServico: '1.05',
        discriminacao: 'Serviço de consultoria em TI',
      });

      // Verify emitNfse was called with InvoicyNfseRequest structure,
      // repassando emissor e ambiente resolvidos para o transporte.
      expect(invoicyApiService.emitNfse).toHaveBeenCalledWith(
        mockCompanyId,
        expect.arrayContaining([
          expect.objectContaining({
            Documento: expect.objectContaining({
              ModeloDocumento: 'NFSE',
              RPS: expect.any(Array),
            }),
          }),
        ]),
        'config-1',
        'HOMOLOGACAO',
      );
    });

    it('orçamento de outra empresa no corpo, sem a ordem: 404 antes de emitir', async () => {
      prisma.quotation.count.mockResolvedValueOnce(0);

      await expect(
        service.emit(mockCompanyId, {
          quotationId: 'orcamento-de-outra-empresa',
          codigoServico: '1.05',
          codigoMunicipio: '4314902',
          discriminacao: 'teste',
          valorServicos: 10,
          naturezaOperacao: 1,
        } as any),
      ).rejects.toThrow(new NotFoundException('Orçamento não encontrado.'));
      expect(prisma.quotation.count).toHaveBeenCalledWith({
        where: {
          id: { in: ['orcamento-de-outra-empresa'] },
          companyId: mockCompanyId,
        },
      });
      expect(invoicyApiService.emitNfse).not.toHaveBeenCalled();
    });

    it('arredonda valores monetários antes de enviar ao Invoicy', async () => {
      // (0.01 * 2.53) / 100 === 0.00025299999999999997 em ponto flutuante.
      // O Invoicy responde HTTP 500 a decimais com 20 dígitos significativos.
      await service.emit(mockCompanyId, {
        tomador: {
          cnpj: '12345678901234',
          razaoSocial: 'Cliente Teste LTDA',
          endereco: 'Avenida Paulista',
          numero: '1000',
          bairro: 'Bela Vista',
          cep: '01310100',
          codigoMunicipio: '3550308',
        },
        codigoServico: '1.05',
        codigoMunicipio: '4314902',
        discriminacao: 'teste',
        valorServicos: 0.01,
        aliquotaIss: 2.53,
        naturezaOperacao: 1,
      } as any);

      const [, documentos] = invoicyApiService.emitNfse.mock.calls.at(-1);
      const rps = documentos[0].Documento.RPS[0];

      const casasDecimais = (n: number) =>
        (String(n).split('.')[1] || '').length;

      expect(casasDecimais(rps.Servico.Valores.ValISS)).toBeLessThanOrEqual(2);
      expect(casasDecimais(rps.ListaItens[0].ItemvIss)).toBeLessThanOrEqual(2);
      expect(JSON.stringify(rps.Servico.Valores.ValISS)).not.toContain(
        '0000000',
      );
    });

    it('omite a alíquota para ME/EPP do Simples sem retenção de ISSQN', async () => {
      // E0625: com opSimpNac=3 e tpRetISSQN=1 a prefeitura recusa pAliq.
      await service.emit(mockCompanyId, {
        tomador: {
          cnpj: '12345678901234',
          razaoSocial: 'Cliente Teste LTDA',
          endereco: 'Avenida Paulista',
          numero: '1000',
          bairro: 'Bela Vista',
          cep: '01310100',
          codigoMunicipio: '3550308',
        },
        codigoServico: '1.05',
        codigoMunicipio: '4314902',
        discriminacao: 'teste',
        valorServicos: 100,
        aliquotaIss: 2.5,
        issRetido: false,
        naturezaOperacao: 1,
      } as any);

      const [, documentos] = invoicyApiService.emitNfse.mock.calls.at(-1);
      const rps = documentos[0].Documento.RPS[0];

      expect(rps.Servico.Valores).not.toHaveProperty('ValAliqISS');
      expect(rps.ListaItens[0]).not.toHaveProperty('ItemAliquota');
    });

    it('mantém a alíquota quando o ISSQN é retido pelo tomador', async () => {
      await service.emit(mockCompanyId, {
        tomador: {
          cnpj: '12345678901234',
          razaoSocial: 'Cliente Teste LTDA',
          endereco: 'Avenida Paulista',
          numero: '1000',
          bairro: 'Bela Vista',
          cep: '01310100',
          codigoMunicipio: '3550308',
        },
        codigoServico: '1.05',
        codigoMunicipio: '4314902',
        discriminacao: 'teste',
        valorServicos: 100,
        aliquotaIss: 2.5,
        issRetido: true,
        naturezaOperacao: 1,
      } as any);

      const [, documentos] = invoicyApiService.emitNfse.mock.calls.at(-1);
      const rps = documentos[0].Documento.RPS[0];

      expect(rps.Servico.Valores.ValAliqISS).toBe(2.5);
      expect(rps.ListaItens[0].ItemAliquota).toBe(2.5);
    });

    it('envia a classificação fiscal cadastrada no serviço', async () => {
      // NBS, cód. nacional/municipal, CNAE e classificação IBS/CBS já eram
      // cadastrados em ProductFiscalData e descartados na montagem do payload.
      prisma.quotation.findFirst.mockResolvedValue({
        id: 'quotation-1',
        companyId: mockCompanyId,
        order: mockOrder,
        client: mockOrder.client,
        quotationProduct: [
          {
            id: 'qp-1',
            productId: 'service-1',
            quantity: 1,
            finalValue: 500,
            totalValue: 500,
            product: {
              ...mockOrder.items[0].product,
              fiscalData: {
                codigoServico: '1.05',
                aliquotaIss: 5,
                discriminacao: 'Serviço de consultoria em TI',
                nbs: '121012200',
                codTribNacional: '230101',
                codTribMunicipio: '001',
                cnae: '329900',
                cstIbsCbs: '000',
                codClassificacao: '000001',
              },
            },
          },
        ],
      });

      await service.emitFromOrder(mockCompanyId, {
        orderId: mockOrderId,
        codigoServico: '1.05',
        discriminacao: 'Serviço de consultoria em TI',
        // Obrigatorio junto do grupo IBS/CBS (E0860).
        cIndOp: '100301',
      } as any);

      const [, documentos] = invoicyApiService.emitNfse.mock.calls.at(-1);
      const servico = documentos[0].Documento.RPS[0].Servico;

      expect(servico.CodigoNBS).toBe('121012200');
      expect(servico.codTributNacional).toBe('230101');
      expect(servico.Cnae).toBe(329900);
      // O grupo precisa sair completo: CSTIBSCBS é obrigatório junto de
      // cClassTrib no schema do provedor.
      expect(servico.IBSCBS).toEqual({
        CSTIBSCBS: '000',
        cClassTrib: '000001',
      });
      expect(servico.CodigoNBS).toBe('121012200');
      // Código de tributação do município vai como texto, com os zeros: o
      // DPS nacional exige cTribMun de 3 dígitos. Como número (1) o InvoiCy
      // o descartava e o Rio recusava 130501 com E0312.
      expect(servico.TributMunicipio).toBe('001');
      const [item] = documentos[0].Documento.RPS[0].ListaItens;
      expect(item.ItemTributMunicipio).toBe('001');
    });

    /**
     * A Fenix cadastrou "24.01.02", que e' como a lista de servicos exibe o
     * codigo. O campo e' C(6) no provedor: ele cortou em "24.01." e a
     * prefeitura recebeu um cTribNac sem sentido.
     */
    it('manda o codigo de tributacao nacional sem pontuacao', async () => {
      prisma.quotation.findFirst.mockResolvedValue({
        id: 'quotation-1',
        companyId: mockCompanyId,
        order: mockOrder,
        client: mockOrder.client,
        quotationProduct: [
          {
            id: 'qp-1',
            productId: 'service-1',
            quantity: 1,
            finalValue: 500,
            totalValue: 500,
            product: {
              ...mockOrder.items[0].product,
              fiscalData: {
                codigoServico: '24.01',
                aliquotaIss: 5,
                discriminacao: 'Comunicação visual',
                codTribNacional: '24.01.02',
              },
            },
          },
        ],
      });

      await service.emitFromOrder(mockCompanyId, {
        orderId: mockOrderId,
        codigoServico: '24.01',
        discriminacao: 'Comunicação visual',
      });

      const [, documentos] = invoicyApiService.emitNfse.mock.calls.at(-1);
      expect(documentos[0].Documento.RPS[0].Servico.codTributNacional).toBe(
        '240102',
      );
    });

    it('omite a classificação fiscal quando o serviço não a cadastra', async () => {
      // Sem cadastro o payload não pode mudar: quem emite hoje continua igual.
      await service.emitFromOrder(mockCompanyId, {
        orderId: mockOrderId,
        codigoServico: '1.05',
        discriminacao: 'Serviço de consultoria em TI',
      });

      const [, documentos] = invoicyApiService.emitNfse.mock.calls.at(-1);
      const servico = documentos[0].Documento.RPS[0].Servico;

      expect(servico).not.toHaveProperty('CodigoNBS');
      expect(servico).not.toHaveProperty('codTributNacional');
      expect(servico).not.toHaveProperty('IBSCBS');
      expect(servico.TributMunicipio).toBe(4314902);
      expect(
        documentos[0].Documento.RPS[0].ListaItens[0].ItemTributMunicipio,
      ).toBe(4314902);
    });

    /**
     * O schema InvoiCy_NFSe_Reforma_tributaria.xsd marca CSTIBSCBS como
     * obrigatório dentro de IBSCBS. Enviar apenas cClassTrib gera grupo
     * incompleto — a mesma classe de defeito que causou a rejeição de schema
     * em locPrest (E1235). Como codClassificacao tem valor padrão no cadastro,
     * isso saía em praticamente toda NFS-e.
     */
    /**
     * O grupo de valores do IBS/CBS é opcional no layout e o retorno do
     * provedor não devolve esses valores. Ligá-lo por engano mudaria a nota de
     * todo mundo, então o default tem de continuar desligado.
     */
    /**
     * Fora do Simples não há regime especial a declarar. O padrão anterior
     * mandava 1 = "Microempresa Municipal" para qualquer não-optante, o que é
     * falso para uma empresa de Lucro Presumido ou Real.
     */
    describe('regime especial de tributação', () => {
      const regimeEnviado = () => {
        const [, documentos] = invoicyApiService.emitNfse.mock.calls.at(-1);
        return documentos[0].Documento.RPS[0];
      };

      const emitirCom = async (patch: Record<string, unknown>) => {
        const base = await mockInvoicyService.getConfig();
        mockInvoicyService.getConfig.mockResolvedValue({ ...base, ...patch });
        await service.emitFromOrder(mockCompanyId, {
          orderId: mockOrderId,
          codigoServico: '1.05',
          discriminacao: 'Serviço de consultoria em TI',
        });
      };

      it('declara ME/EPP do Simples para optante', async () => {
        await emitirCom({ emitCrt: 1, regimeEspecialTributacao: null });
        expect(regimeEnviado().RegEspTrib).toBe(6);
      });

      it('omite a tag fora do Simples em vez de declarar microempresa municipal', async () => {
        await emitirCom({ emitCrt: 3, regimeEspecialTributacao: null });
        expect(regimeEnviado()).not.toHaveProperty('RegEspTrib');
      });

      it('respeita o regime configurado no emissor', async () => {
        await emitirCom({ emitCrt: 3, regimeEspecialTributacao: 4 });
        expect(regimeEnviado().RegEspTrib).toBe(4);
      });

      /**
       * MEI tem faixa propria na tabela do provedor (5), diferente do 6 de
       * ME/EPP, e e' optante — mandar OptSN 2 contradiz o cadastro da empresa
       * no Simples Nacional. Ja' o regApTribSN e' campo de quem ultrapassa
       * sublimite, que o MEI nao tem.
       */
      /**
       * regApIBSCBSSN nunca vai, nem para optante. O DPS que o ADN valida e' o
       * 1.01, onde <regTrib> so' aceita regApTribSN e regEspTrib: quando o
       * provedor escreve a tag, a nota e' recusada com E1235 ("expected
       * regApTribSN, regEspTrib"). Foi assim com a Fenix (RPS 106-108, fora do
       * Simples) e, desde 09/12/2026, com a Clapp e a Armazem — optantes cujo
       * DPS nao trazia a tag ate' 17/11 e passou a trazer sem que o nosso envio
       * mudasse. O que o provedor descartava, agora ele escreve.
       */
      it('nao declara regime de apuracao do IBS/CBS fora do Simples', async () => {
        await emitirCom({ emitCrt: 3, regimeEspecialTributacao: null });
        const rps = regimeEnviado();
        expect(rps).not.toHaveProperty('regApIBSCBSSN');
        expect(rps.OptSN).toBe(2);
      });

      it('nao declara regime de apuracao do IBS/CBS nem para optante', async () => {
        await emitirCom({ emitCrt: 1, regimeEspecialTributacao: null });
        const rps = regimeEnviado();
        expect(rps).not.toHaveProperty('regApIBSCBSSN');
        // O optante continua identificado pelos campos que o 1.01 aceita.
        expect(rps.OptSN).toBe(1);
        expect(rps.regApTribSN).toBe(1);
      });

      it('declara MEI com regime 5, como optante e sem regApTribSN', async () => {
        await emitirCom({ emitCrt: 4, regimeEspecialTributacao: null });
        const rps = regimeEnviado();
        expect(rps.RegEspTrib).toBe(5);
        expect(rps.OptSN).toBe(1);
        expect(rps).not.toHaveProperty('regApTribSN');
      });
    });

    it('não envia valores de IBS/CBS enquanto o emissor não habilitar', async () => {
      await service.emitFromOrder(mockCompanyId, {
        orderId: mockOrderId,
        codigoServico: '1.05',
        discriminacao: 'Serviço de consultoria em TI',
      });

      const [, documentos] = invoicyApiService.emitNfse.mock.calls.at(-1);
      const valores = documentos[0].Documento.RPS[0].Servico.Valores;

      expect(valores).not.toHaveProperty('IBSCBS');
    });

    /**
     * As alíquotas de IBS/CBS que o sistema conhece são as da fase de teste
     * de 2026. De 2027 em diante a emissão com valores é barrada até as
     * alíquotas novas entrarem (`aliquotasVigentes`), então os testes que
     * conferem os valores enviados rodam com o relógio em 2026.
     */
    const naFaseDe2026 = () =>
      jest.useFakeTimers().setSystemTime(new Date('2026-09-08T12:00:00Z'));

    afterEach(() => {
      jest.useRealTimers();
    });

    it('envia os valores de IBS/CBS quando o emissor habilita', async () => {
      naFaseDe2026();
      const configBase = await mockInvoicyService.getConfig();
      mockInvoicyService.getConfig.mockResolvedValue({
        ...configBase,
        ibsCbsEnviarValores: true,
        emitCrt: 1,
      });

      await service.emitFromOrder(mockCompanyId, {
        orderId: mockOrderId,
        codigoServico: '1.05',
        discriminacao: 'Serviço de consultoria em TI',
        valorServicos: 55,
        aliquotaIss: 4.4,
      } as any);

      const [, documentos] = invoicyApiService.emitNfse.mock.calls.at(-1);
      const grupo = documentos[0].Documento.RPS[0].Servico.Valores.IBSCBS;

      // Os percentuais de diferimento são obrigatórios dentro de IBS e CBS.
      expect(grupo.IBS.ValpDifUF).toBe(0);
      expect(grupo.IBS.ValpDifMun).toBe(0);
      expect(grupo.CBS.ValpDifCBS).toBe(0);
      // Optante do Simples usa os campos próprios, nunca os do regime regular.
      expect(grupo.IBS).toHaveProperty('ValIBSSN');
      expect(grupo.IBS).not.toHaveProperty('ValIBSTot');
      expect(grupo.CBS).toHaveProperty('ValCBSSN');
      expect(grupo.CBS).not.toHaveProperty('ValCBS');
      expect(typeof grupo.ValBCIBSCBS).toBe('number');
    });

    /**
     * regApIBSCBSSN decide POR TRIBUTO qual regime apura. No regime 2 a CBS
     * sai pelos campos do Simples e o IBS pelos do regime regular — um
     * booleano único produziria a combinação errada.
     */
    it('separa IBS e CBS conforme o regime de apuração do Simples', async () => {
      naFaseDe2026();
      const configBase = await mockInvoicyService.getConfig();
      mockInvoicyService.getConfig.mockResolvedValue({
        ...configBase,
        ibsCbsEnviarValores: true,
        emitCrt: 1,
        regApIbsCbsSn: 2,
      });

      await service.emitFromOrder(mockCompanyId, {
        orderId: mockOrderId,
        codigoServico: '1.05',
        discriminacao: 'Serviço de consultoria em TI',
      });

      const documentos = mockInvoicyApiService.emitNfse.mock.calls.at(-1)[1];
      const rps = documentos[0].Documento.RPS[0];
      const grupo = rps.Servico.Valores.IBSCBS;

      // O regime continua decidindo os VALORES, mesmo sem a tag no RPS.
      expect(rps).not.toHaveProperty('regApIBSCBSSN');
      // CBS pelo Simples, IBS pelo regime regular.
      expect(grupo.CBS).toHaveProperty('ValCBSSN');
      expect(grupo.CBS).not.toHaveProperty('ValCBS');
      expect(grupo.IBS).toHaveProperty('ValIBSTot');
      expect(grupo.IBS).not.toHaveProperty('ValIBSSN');
    });

    it('usa os campos regulares quando o optante apura tudo pelo regime regular', async () => {
      naFaseDe2026();
      const configBase = await mockInvoicyService.getConfig();
      mockInvoicyService.getConfig.mockResolvedValue({
        ...configBase,
        ibsCbsEnviarValores: true,
        emitCrt: 1,
        regApIbsCbsSn: 3,
      });

      await service.emitFromOrder(mockCompanyId, {
        orderId: mockOrderId,
        codigoServico: '1.05',
        discriminacao: 'Serviço de consultoria em TI',
      });

      const rps =
        mockInvoicyApiService.emitNfse.mock.calls.at(-1)[1][0].Documento.RPS[0];
      const grupo = rps.Servico.Valores.IBSCBS;

      expect(rps).not.toHaveProperty('regApIBSCBSSN');
      expect(grupo.IBS).toHaveProperty('ValIBSTot');
      expect(grupo.CBS).toHaveProperty('ValCBS');
    });

    it('não envia o grupo IBSCBS pela metade quando falta o CST', async () => {
      prisma.quotation.findFirst.mockResolvedValue({
        id: 'quotation-1',
        companyId: mockCompanyId,
        order: mockOrder,
        client: mockOrder.client,
        quotationProduct: [
          {
            id: 'qp-1',
            productId: 'service-1',
            quantity: 1,
            finalValue: 500,
            totalValue: 500,
            product: {
              ...mockOrder.items[0].product,
              fiscalData: {
                codigoServico: '1.05',
                aliquotaIss: 5,
                discriminacao: 'Serviço de consultoria em TI',
                codClassificacao: '000001',
                // sem cstIbsCbs
              },
            },
          },
        ],
      });

      await service.emitFromOrder(mockCompanyId, {
        orderId: mockOrderId,
        codigoServico: '1.05',
        discriminacao: 'Serviço de consultoria em TI',
      });

      const [, documentos] = invoicyApiService.emitNfse.mock.calls.at(-1);
      const servico = documentos[0].Documento.RPS[0].Servico;

      expect(servico).not.toHaveProperty('IBSCBS');
    });

    it('leva o NBS do serviço para cada item da lista', async () => {
      prisma.quotation.findFirst.mockResolvedValue({
        id: 'quotation-1',
        companyId: mockCompanyId,
        order: mockOrder,
        client: mockOrder.client,
        quotationProduct: [
          {
            id: 'qp-1',
            productId: 'service-1',
            quantity: 1,
            finalValue: 500,
            totalValue: 500,
            product: {
              ...mockOrder.items[0].product,
              fiscalData: {
                codigoServico: '1.05',
                aliquotaIss: 5,
                discriminacao: 'Serviço de consultoria em TI',
                nbs: '114061100',
                cstIbsCbs: '000',
                codClassificacao: '000001',
              },
            },
          },
        ],
      });

      await service.emitFromOrder(mockCompanyId, {
        orderId: mockOrderId,
        codigoServico: '1.05',
        discriminacao: 'Serviço de consultoria em TI',
        cIndOp: '100301',
      } as any);

      const [, documentos] = invoicyApiService.emitNfse.mock.calls.at(-1);
      const rps = documentos[0].Documento.RPS[0];

      expect(rps.Servico.CodigoNBS).toBe('114061100');
      for (const item of rps.ListaItens.Item ?? rps.ListaItens) {
        expect(item.ItemNBS).toBe('114061100');
      }
    });

    it('envia os campos da Reforma Tributária quando informados', async () => {
      // Nomes conforme Layout_Recepcao_NFSe_Reforma_Tributaria v4:
      // cIndOp/indFinal/indDest/tpEnteGov/tpOper no RPS; ValRetFederais/
      // Estaduais/Municipais e ValAliqINSS (decimal) em Valores.
      await service.emit(mockCompanyId, {
        tomador: {
          cnpj: '12345678901234',
          razaoSocial: 'Cliente Teste LTDA',
          endereco: 'Avenida Paulista',
          numero: '1000',
          bairro: 'Bela Vista',
          cep: '01310100',
          codigoMunicipio: '3550308',
        },
        codigoServico: '1.05',
        codigoMunicipio: '4314902',
        discriminacao: 'teste',
        valorServicos: 100,
        aliquotaIss: 2.5,
        naturezaOperacao: 1,
        // O grupo IBSCBS e' tudo ou nada: sem CST e cClassTrib estes campos
        // nao vao (a DPS sairia com <IBSCBS> sem <valores>).
        cstIbsCbs: '000',
        codClassificacao: '000001',
        nbs: '121012200',
        cIndOp: '100301',
        indFinal: 0,
        indDest: 0,
        tpEnteGov: 4,
        tpOper: 1,
        tribAproxFederal: 1.5,
        tribAproxEstadual: 0.5,
        tribAproxMunicipal: 2.5,
        aliquotaInss: 5,
        valorInss: 3.21,
      } as any);

      const [, documentos] = invoicyApiService.emitNfse.mock.calls.at(-1);
      const rps = documentos[0].Documento.RPS[0];

      expect(rps.cIndOp).toBe('100301');
      expect(rps.indFinal).toBe(0);
      expect(rps.indDest).toBe(0);
      expect(rps.tpEnteGov).toBe(4);
      expect(rps.tpOper).toBe(1);
      expect(rps.Servico.Valores.ValRetFederais).toBe(1.5);
      expect(rps.Servico.Valores.ValRetEstaduais).toBe(0.5);
      expect(rps.Servico.Valores.ValRetMunicipais).toBe(2.5);
      // 5% vira 0.05 — o layout pede decimal
      expect(rps.Servico.Valores.ValAliqINSS).toBe(0.05);
      expect(rps.Servico.Valores.ValINSS).toBe(3.21);
    });

    it('omite os campos da Reforma quando não informados', async () => {
      await service.emit(mockCompanyId, {
        tomador: {
          cnpj: '12345678901234',
          razaoSocial: 'Cliente Teste LTDA',
          endereco: 'Avenida Paulista',
          numero: '1000',
          bairro: 'Bela Vista',
          cep: '01310100',
          codigoMunicipio: '3550308',
        },
        codigoServico: '1.05',
        codigoMunicipio: '4314902',
        discriminacao: 'teste',
        valorServicos: 100,
        aliquotaIss: 2.5,
        naturezaOperacao: 1,
      } as any);

      const [, documentos] = invoicyApiService.emitNfse.mock.calls.at(-1);
      const rps = documentos[0].Documento.RPS[0];

      for (const campo of [
        'cIndOp',
        'indFinal',
        'indDest',
        'tpEnteGov',
        'tpOper',
      ]) {
        expect(rps).not.toHaveProperty(campo);
      }
      for (const campo of [
        'ValRetFederais',
        'ValRetEstaduais',
        'ValRetMunicipais',
        'ValAliqINSS',
      ]) {
        expect(rps.Servico.Valores).not.toHaveProperty(campo);
      }
    });

    /**
     * tpOper ("Operação com Entes Governamentais" no InvoiCy Web) e' 0-1 na
     * raiz do RPS e cobre tambem "outros servicos sobre bens imoveis": vale
     * sem ente governamental. O gate antigo (so' com tpEnteGov) descartava o
     * valor nos tres caminhos de emissao.
     */
    /**
     * Caso Terabyte, 10/12/2026: o Ambiente Nacional recusou com E0245 porque
     * o municipio do endereco do tomador nao batia com o cadastro do CPF dele
     * na base federal — com o CEP comprovadamente certo (56120-000 =
     * Verdejante/PE, confirmado no ViaCEP e no BrasilAPI). Todo o grupo
     * Tomador e' 0-1 no layout do provedor, entao a saida e' nao mandar
     * endereco de pessoa fisica: sem o dado, nao ha o que divergir. O imposto
     * nao depende disso — quem define a incidencia e' o local da prestacao.
     */
    describe('tomador pessoa fisica', () => {
      const comTomador = (tomador: Record<string, unknown>) => ({
        tomador,
        codigoServico: '1.05',
        codigoMunicipio: '4314902',
        discriminacao: 'teste',
        valorServicos: 100,
        aliquotaIss: 2,
        naturezaOperacao: 1,
      });

      const enderecoCompleto = {
        endereco: 'Projetada Sitio Cedro Velho',
        numero: '135',
        bairro: 'Cedro Velho',
        cep: '56120000',
        codigoMunicipio: '2616100',
        municipio: 'Verdejante',
        uf: 'PE',
      };

      const tomadorEnviado = () =>
        invoicyApiService.emitNfse.mock.calls.at(-1)[1][0].Documento.RPS[0]
          .Tomador;

      it('nao leva endereco quando o tomador e CPF', async () => {
        await service.emit(
          mockCompanyId,
          comTomador({
            cpf: '07126073402',
            razaoSocial: 'Martta Magna',
            ...enderecoCompleto,
          }) as any,
        );

        const tomador = tomadorEnviado();
        expect(tomador.TomaCPF).toBe('07126073402');
        expect(tomador.TomaRazaoSocial).toBe('Martta Magna');
        for (const campo of [
          'TomaEndereco',
          'TomaNumero',
          'TomaBairro',
          'TomacMun',
          'TomaxMun',
          'TomaUF',
          'TomaCEP',
        ]) {
          expect(tomador).not.toHaveProperty(campo);
        }
      });

      /**
       * Caso Terabyte, 14/12/2026: tirar o endereco de pessoa fisica trocou o
       * E0245 pelo E0239 — com IBS/CBS declarado, o Ambiente Nacional exige o
       * tomador identificado E com endereco nacional. O endereco volta nesse
       * caso; o municipio precisa bater com o cadastro do CPF, e isso e' dado
       * de quem emite, nao do sistema.
       */
      it('leva o endereco da pessoa fisica quando a nota declara IBS/CBS', async () => {
        await service.emit(mockCompanyId, {
          ...comTomador({
            cpf: '07126073402',
            razaoSocial: 'Martta Magna',
            ...enderecoCompleto,
          }),
          cstIbsCbs: '000',
          codClassificacao: '000001',
          nbs: '121012200',
          cIndOp: '100301',
        } as any);

        const tomador = tomadorEnviado();
        expect(tomador.TomaCPF).toBe('07126073402');
        expect(tomador.TomacMun).toBe(2616100);
        expect(tomador.TomaCEP).toBe(56120000);
      });

      // No dev, a checagem do destinatario (recipient-check) ja pede o CEP de
      // todo tomador antes da guarda da nota, entao o texto e' o dela. A guarda
      // nova so' fala aqui quando o CEP existe e nao e' encontrado (abaixo).
      it('pede o CEP da pessoa fisica quando a nota declara IBS/CBS', async () => {
        await expect(
          service.emit(mockCompanyId, {
            ...comTomador({
              cpf: '07126073402',
              razaoSocial: 'Martta Magna',
            }),
            cstIbsCbs: '000',
            codClassificacao: '000001',
            nbs: '121012200',
            cIndOp: '100301',
          } as any),
        ).rejects.toThrow(/Faltam dados do tomador para emitir a NFS-e: CEP/);
      });

      /**
       * CEP preenchido que a consulta nao resolve: a mensagem nao pode mandar
       * informar o CEP, porque ele ja' esta' na tela. O que falta e' o
       * municipio, que sai dele.
       */
      it('manda conferir o CEP quando a consulta nao resolve o municipio', async () => {
        (fetchCepData as jest.Mock).mockResolvedValueOnce(null);

        await expect(
          service.emit(mockCompanyId, {
            ...comTomador({
              cpf: '07126073402',
              razaoSocial: 'Martta Magna',
              cep: '56120000',
            }),
            cstIbsCbs: '000',
            codClassificacao: '000001',
            nbs: '121012200',
            cIndOp: '100301',
          } as any),
        ).rejects.toThrow(/Confira o CEP do tomador/);
        expect(invoicyApiService.emitNfse).not.toHaveBeenCalled();
      });

      // O CEP e' exigencia daqui (recipient-check), e nao do main, e e' dele
      // que sai o municipio: nos dois casos abaixo, o CEP nao e' encontrado.
      it('emite mesmo sem o municipio do tomador pessoa fisica', async () => {
        (fetchCepData as jest.Mock).mockResolvedValueOnce(null);
        await service.emit(
          mockCompanyId,
          comTomador({
            cpf: '07126073402',
            razaoSocial: 'Martta Magna',
            cep: '56120000',
          }) as any,
        );

        expect(invoicyApiService.emitNfse).toHaveBeenCalled();
      });

      // Pessoa juridica segue como antes: o endereco vai, e a falta do
      // municipio continua barrando antes de transmitir.
      it('mantem o endereco quando o tomador e CNPJ', async () => {
        await service.emit(
          mockCompanyId,
          comTomador({
            cnpj: '12345678901234',
            razaoSocial: 'Cliente Teste LTDA',
            ...enderecoCompleto,
          }) as any,
        );

        const tomador = tomadorEnviado();
        expect(tomador.TomacMun).toBe(2616100);
        expect(tomador.TomaCEP).toBe(56120000);
        expect(tomador.TomaEndereco).toBe('Projetada Sitio Cedro Velho');
      });

      it('recusa pessoa juridica sem o municipio do tomador', async () => {
        (fetchCepData as jest.Mock).mockResolvedValueOnce(null);
        await expect(
          service.emit(
            mockCompanyId,
            comTomador({
              cnpj: '12345678901234',
              razaoSocial: 'Cliente Teste LTDA',
              cep: '56120000',
            }) as any,
          ),
        ).rejects.toThrow(/município do tomador/);
      });
    });

    describe('tpOper sem tpEnteGov', () => {
      const rpsEnviado = () =>
        invoicyApiService.emitNfse.mock.calls.at(-1)[1][0].Documento.RPS[0];

      it('vai no RPS da emissão avulsa', async () => {
        await service.emit(mockCompanyId, {
          tomador: {
            cnpj: '12345678901234',
            razaoSocial: 'Cliente Teste LTDA',
            endereco: 'Avenida Paulista',
            numero: '1000',
            bairro: 'Bela Vista',
            cep: '01310100',
            codigoMunicipio: '3550308',
          },
          codigoServico: '1.05',
          codigoMunicipio: '4314902',
          discriminacao: 'teste',
          valorServicos: 100,
          aliquotaIss: 2.5,
          naturezaOperacao: 1,
          cstIbsCbs: '000',
          codClassificacao: '000001',
          nbs: '121012200',
          cIndOp: '100301',
          tpOper: 3,
        } as any);

        expect(rpsEnviado().tpOper).toBe(3);
        expect(rpsEnviado()).not.toHaveProperty('tpEnteGov');
      });

      it('vai no RPS da emissão por ordem', async () => {
        await service.emitFromOrder(mockCompanyId, {
          orderId: mockOrderId,
          codigoServico: '1.05',
          discriminacao: 'Servico de consultoria em TI',
          cstIbsCbs: '000',
          codClassificacao: '000001',
          nbs: '121012200',
          cIndOp: '100301',
          tpOper: 3,
        } as any);

        expect(rpsEnviado().tpOper).toBe(3);
        expect(rpsEnviado()).not.toHaveProperty('tpEnteGov');
      });
    });

    it('should throw if order not found', async () => {
      prisma.quotation.findFirst.mockResolvedValue(null);

      await expect(
        service.emitFromOrder(mockCompanyId, {
          orderId: 'invalid',
          codigoServico: '1.05',
          discriminacao: 'Teste',
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('should reject emission for canceled order', async () => {
      prisma.quotation.findFirst.mockResolvedValueOnce({
        id: 'quotation-1',
        companyId: mockCompanyId,
        order: { ...mockOrder, status: OrderStatus.CANCELED },
        client: mockOrder.client,
        quotationProduct: [
          {
            id: 'qp-1',
            productId: 'service-1',
            quantity: 1,
            finalValue: 500,
            totalValue: 500,
            product: mockOrder.items[0].product,
          },
        ],
      });

      await expect(
        service.emitFromOrder(mockCompanyId, {
          orderId: mockOrderId,
          codigoServico: '1.05',
          discriminacao: 'Teste',
        }),
      ).rejects.toThrow(BadRequestException);

      expect(invoicyApiService.emitNfse).not.toHaveBeenCalled();
    });

    it('should reject emission when order already has active fiscal document', async () => {
      prisma.quotation.findFirst.mockResolvedValueOnce({
        id: 'quotation-1',
        companyId: mockCompanyId,
        order: {
          ...mockOrder,
          nfses: [{ id: 'nfse-existing', status: NfseStatus.AUTHORIZED }],
        },
        client: mockOrder.client,
        quotationProduct: [
          {
            id: 'qp-1',
            productId: 'service-1',
            quantity: 1,
            finalValue: 500,
            totalValue: 500,
            product: mockOrder.items[0].product,
          },
        ],
      });

      await expect(
        service.emitFromOrder(mockCompanyId, {
          orderId: mockOrderId,
          codigoServico: '1.05',
          discriminacao: 'Teste',
        }),
      ).rejects.toThrow(ConflictException);

      expect(invoicyApiService.emitNfse).not.toHaveBeenCalled();
    });

    /**
     * Caso Armazem 76, O.S. V1-290: a nota nº 35 foi emitida, cancelada tres
     * minutos depois e a ordem ficou presa — a trava olhava so' o numero, e
     * cancelar e' exatamente o que a mensagem dela manda fazer. A tela ainda
     * mostrava a ordem como "Nao emitida", entao as duas coisas se
     * contradiziam.
     */
    it('nota cancelada nao impede a ordem de emitir de novo', async () => {
      prisma.quotation.findFirst.mockResolvedValueOnce({
        id: 'quotation-1',
        companyId: mockCompanyId,
        order: {
          ...mockOrder,
          nfses: [
            {
              id: 'nfse-cancelada',
              status: NfseStatus.CANCELLED,
              numero: 35,
            },
          ],
        },
        client: mockOrder.client,
        quotationProduct: [
          {
            id: 'qp-1',
            productId: 'service-1',
            quantity: 1,
            finalValue: 500,
            totalValue: 500,
            product: mockOrder.items[0].product,
          },
        ],
      });

      await service.emitFromOrder(mockCompanyId, {
        orderId: mockOrderId,
        codigoServico: '1.05',
        discriminacao: 'Reemissao apos cancelamento',
      });

      expect(invoicyApiService.emitNfse).toHaveBeenCalled();
    });

    // A protecao de verdade e' o filtro: a cancelada nem chega a ser lida.
    it('o filtro da ordem nao traz nota cancelada', async () => {
      await service.emitFromOrder(mockCompanyId, {
        orderId: mockOrderId,
        codigoServico: '1.05',
        discriminacao: 'Teste',
      });

      const { include } = prisma.quotation.findFirst.mock.calls.at(-1)[0];
      for (const where of [
        include.order.include.nfses.where,
        include.order.include.nfseOrders.where.nfse,
      ]) {
        const porNumero = where.OR.find((clausula) => clausula.numero);
        expect(porNumero.status).toEqual({ not: NfseStatus.CANCELLED });
        expect(where.OR[0].status.in).not.toContain(NfseStatus.CANCELLED);
      }
    });

    /**
     * Ordem coberta por uma NFS-e consolidada: a nota mora no vinculo, nao em
     * `order.nfses`, que so' enxerga a ordem principal. Sem ler o vinculo a
     * guarda liberava uma segunda nota para servico ja' faturado — foi o que
     * deixou 12 das 13 O.S. de uma consolidada emitiveis de novo.
     */
    it('recusa emissão para ordem já coberta por NFS-e consolidada', async () => {
      prisma.quotation.findFirst.mockResolvedValueOnce({
        id: 'quotation-1',
        companyId: mockCompanyId,
        order: {
          ...mockOrder,
          nfses: [],
          nfseOrders: [
            {
              nfse: {
                id: 'nfse-consolidada',
                status: NfseStatus.AUTHORIZED,
                numero: 171,
              },
            },
          ],
        },
        client: mockOrder.client,
        quotationProduct: [
          {
            id: 'qp-1',
            productId: 'service-1',
            quantity: 1,
            finalValue: 500,
            totalValue: 500,
            product: mockOrder.items[0].product,
          },
        ],
      });

      await expect(
        service.emitFromOrder(mockCompanyId, {
          orderId: mockOrderId,
          codigoServico: '1.05',
          discriminacao: 'Teste',
        }),
      ).rejects.toThrow(/171/);

      expect(invoicyApiService.emitNfse).not.toHaveBeenCalled();
    });

    it('libera a ordem quando o provedor não conhece o RPS em processamento', async () => {
      // Emissão que falhou no transporte fica em PROCESSING e travava a ordem
      // para sempre. Se o provedor não registrou o RPS, não há nota em voo.
      prisma.quotation.findFirst.mockResolvedValueOnce({
        id: 'quotation-1',
        companyId: mockCompanyId,
        order: {
          ...mockOrder,
          nfses: [{ id: 'nfse-presa', status: NfseStatus.PROCESSING }],
        },
        client: mockOrder.client,
        quotationProduct: [
          {
            id: 'qp-1',
            productId: 'service-1',
            quantity: 1,
            finalValue: 500,
            totalValue: 500,
            product: mockOrder.items[0].product,
          },
        ],
      });

      prisma.nfse.findFirst.mockResolvedValue({
        ...mockNfse,
        id: 'nfse-presa',
        status: NfseStatus.PROCESSING,
        rpsNumero: 7,
        rpsSerie: 'A1',
        ambiente: 2,
      });
      invoicyApiService.consultNfse.mockResolvedValue([
        { Codigo: 100, Documentos: [] },
      ]);
      prisma.nfse.update.mockResolvedValue({ ...mockNfse });

      await service.emitFromOrder(mockCompanyId, {
        orderId: mockOrderId,
        codigoServico: '1.05',
        discriminacao: 'Teste',
      });

      expect(invoicyApiService.consultNfse).toHaveBeenCalled();
      expect(invoicyApiService.emitNfse).toHaveBeenCalled();
    });

    it('mantém o bloqueio quando o provedor conhece o RPS em processamento', async () => {
      prisma.quotation.findFirst.mockResolvedValueOnce({
        id: 'quotation-1',
        companyId: mockCompanyId,
        order: {
          ...mockOrder,
          nfses: [{ id: 'nfse-presa', status: NfseStatus.PROCESSING }],
        },
        client: mockOrder.client,
        quotationProduct: [
          {
            id: 'qp-1',
            productId: 'service-1',
            quantity: 1,
            finalValue: 500,
            totalValue: 500,
            product: mockOrder.items[0].product,
          },
        ],
      });

      prisma.nfse.findFirst.mockResolvedValue({
        ...mockNfse,
        id: 'nfse-presa',
        status: NfseStatus.PROCESSING,
        rpsNumero: 7,
        rpsSerie: 'A1',
        ambiente: 2,
      });
      invoicyApiService.consultNfse.mockResolvedValue([
        {
          Codigo: 100,
          Documentos: [
            {
              Situacao: { SitCodigo: 100, SitDescricao: 'NFS-e autorizada' },
              NFSe: { NFSeNumero: 9, NFSeCodVerificacao: 'X' },
            },
          ],
        },
      ]);
      prisma.nfse.update.mockImplementation(({ data }) =>
        Promise.resolve({ ...mockNfse, ...data }),
      );

      await expect(
        service.emitFromOrder(mockCompanyId, {
          orderId: mockOrderId,
          codigoServico: '1.05',
          discriminacao: 'Teste',
        }),
      ).rejects.toThrow(ConflictException);

      expect(invoicyApiService.emitNfse).not.toHaveBeenCalled();
    });

    it('não libera a ordem quando a consulta ao provedor falha', async () => {
      // Sem saber o que aconteceu, bloquear é o lado seguro: nota duplicada
      // na prefeitura é dano permanente.
      prisma.quotation.findFirst.mockResolvedValueOnce({
        id: 'quotation-1',
        companyId: mockCompanyId,
        order: {
          ...mockOrder,
          nfses: [{ id: 'nfse-presa', status: NfseStatus.PROCESSING }],
        },
        client: mockOrder.client,
        quotationProduct: [
          {
            id: 'qp-1',
            productId: 'service-1',
            quantity: 1,
            finalValue: 500,
            totalValue: 500,
            product: mockOrder.items[0].product,
          },
        ],
      });

      prisma.nfse.findFirst.mockResolvedValue({
        ...mockNfse,
        id: 'nfse-presa',
        status: NfseStatus.PROCESSING,
        rpsNumero: 7,
        rpsSerie: 'A1',
        ambiente: 2,
      });
      invoicyApiService.consultNfse.mockRejectedValue(new Error('timeout'));

      await expect(
        service.emitFromOrder(mockCompanyId, {
          orderId: mockOrderId,
          codigoServico: '1.05',
          discriminacao: 'Teste',
        }),
      ).rejects.toThrow(ConflictException);

      expect(invoicyApiService.emitNfse).not.toHaveBeenCalled();
    });

    /**
     * O provedor recusa o lote antes de mandar para a prefeitura devolvendo um
     * Codigo diferente de 100 — resultado conhecido. Enquanto isso virava Error
     * puro, o classificador do catch não achava `error.response` e tratava como
     * transporte: a nota ficava PROCESSING travando a ordem e a tela dizia
     * "Falha de comunicação", escondendo o motivo acionável (série A1).
     */
    it('recusa do provedor (Codigo != 100) vira REJECTED com o motivo real', async () => {
      mockInvoicyApiService.emitNfse.mockResolvedValueOnce([
        {
          Codigo: 357,
          Descricao:
            '[#inv0357] - O valor informado no campo série é incorreto. A série deve conter apenas números.',
          Documentos: [],
        },
      ]);

      await expect(
        service.emitFromOrder(mockCompanyId, {
          orderId: mockOrderId,
          codigoServico: '1.05',
          discriminacao: 'Serviço de consultoria em TI',
        }),
      ).rejects.toThrow(/série deve conter apenas números/);

      expect(prisma.nfse.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: NfseStatus.REJECTED }),
        }),
      );
      expect(prisma.nfse.update).not.toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: NfseStatus.PROCESSING }),
        }),
      );
    });

    it('should reserve RPS number inside transaction before calling Invoicy', async () => {
      await service.emitFromOrder(mockCompanyId, {
        orderId: mockOrderId,
        codigoServico: '1.05',
        discriminacao: 'Serviço de consultoria em TI',
      });

      expect(prisma.$transaction).toHaveBeenCalled();
      // A reserva atômica vive no resolver e é escopada por ambiente.
      expect(
        mockFiscalCredentialResolver.reserveNfseRpsNumber,
      ).toHaveBeenCalledWith(expect.anything(), 'config-1', 'HOMOLOGACAO');
      expect(mockInvoicyService.incrementNfseRpsNumber).not.toHaveBeenCalled();
    });
  });

  /**
   * O findMany das cotacoes nao tem orderBy: o banco devolve na ordem dele,
   * nao na da selecao. Com uma O.S. so' isso nunca aparecia (este caminho
   * exige duas), mas com duas o fullDto saia com o orderId de uma e o
   * quotationId de outra, e a propria emissao recusava o par.
   */
  describe('emitFromOrders', () => {
    const quotationDe = (id: string, orderId: string) => ({
      id,
      companyId: mockCompanyId,
      clientId: 'client-1',
      client: mockOrder.client,
      order: { ...mockOrder, id: orderId, quotationId: id },
      quotationProduct: [
        {
          id: `qp-${orderId}`,
          productId: 'service-1',
          quantity: 1,
          finalValue: 500,
          totalValue: 500,
          product: mockOrder.items[0].product,
        },
      ],
    });

    beforeEach(() => {
      const quotA = quotationDe('quot-A', 'order-A');
      const quotB = quotationDe('quot-B', 'order-B');
      // Ordem invertida de proposito: e' o que o banco pode devolver.
      prisma.quotation.findMany.mockResolvedValue([quotB, quotA]);
      prisma.order.findFirst.mockImplementation(({ where }: any) =>
        Promise.resolve(where.id === 'order-A' ? quotA.order : quotB.order),
      );
      prisma.company.findUnique.mockResolvedValue(mockOrder.company);
      invoicyApiService.emitNfse.mockResolvedValue(mockInvoicyResponse);
      prisma.nfse.create.mockResolvedValue(mockNfse);
      prisma.nfse.update.mockResolvedValue({
        ...mockNfse,
        status: NfseStatus.AUTHORIZED,
      });
      mockInvoicyService.getConfig.mockResolvedValue({
        id: 'config-1',
        serieNfse: '1',
        proximoRpsNfse: 1,
        ambiente: 2,
        isActive: true,
        ibgeCode: '4314902',
        aliquotaIss: 5,
        codigoServico: '1.05',
        emitCrt: 1,
        company: {
          cnpj: '12345678000123',
          legalName: 'Empresa Teste LTDA',
          name: 'Empresa Teste',
          municipalRegistration: '12345',
          address: {
            street: 'Rua Teste',
            number: '100',
            neighborhood: 'Centro',
            city: 'Porto Alegre',
            state: 'RS',
            zipcode: '90000000',
          },
        },
      });
    });

    /**
     * O vinculo e' o que tira as demais O.S. do estado "Nao emitida" e barra
     * uma segunda nota para o mesmo servico. Antes so' a ordem principal
     * ficava em `Nfse.orderId` e o resto vivia no draftData, que nenhuma
     * consulta lia.
     */
    it('vincula todas as ordens à nota, não só a principal', async () => {
      await service.emitFromOrders(mockCompanyId, {
        orderIds: ['order-A', 'order-B'],
        codigoServico: '1.05',
        discriminacao: 'Crachas',
      } as any);

      expect(prisma.nfse.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            nfseOrders: {
              create: [{ orderId: 'order-A' }, { orderId: 'order-B' }],
            },
          }),
        }),
      );
    });

    it('casa o orcamento com a primeira ordem selecionada', async () => {
      await expect(
        service.emitFromOrders(mockCompanyId, {
          orderIds: ['order-A', 'order-B'],
          codigoServico: '1.05',
          discriminacao: 'Crachas',
        } as any),
      ).resolves.toBeDefined();

      expect(invoicyApiService.emitNfse).toHaveBeenCalled();
      // As duas O.S. continuam na nota consolidada.
      expect(prisma.nfse.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            draftData: expect.objectContaining({
              consolidatedOrderIds: ['order-A', 'order-B'],
            }),
          }),
        }),
      );
    });
  });

  describe('cancel', () => {
    const authorizedNfse = {
      ...mockNfse,
      status: NfseStatus.AUTHORIZED,
      codigoVerificacao: 'ABC123',
    };

    beforeEach(() => {
      prisma.nfse.findFirst.mockResolvedValue(authorizedNfse);
      mockInvoicyService.getConfig.mockResolvedValue({
        id: 'config-1',
        serieNfse: 'A1',
        ambiente: 2,
        isActive: true,
      });
      invoicyApiService.cancelNfse.mockResolvedValue([
        {
          Codigo: 100,
          Descricao: 'Documentos processados com sucesso',
          Documentos: [
            {
              DocProtocolo: '123456789',
              Situacao: {
                SitCodigo: 101,
                SitDescricao: 'Cancelamento homologado',
              },
            },
          ],
        },
      ]);
      prisma.nfse.update.mockResolvedValue({
        ...authorizedNfse,
        status: NfseStatus.CANCELLED,
      });
    });

    it('should cancel authorized NFSe', async () => {
      const result = await service.cancel(mockNfseId, mockCompanyId, {
        justificativa: 'Cancelamento por erro de digitação',
      });

      expect(result.status).toBe(NfseStatus.CANCELLED);
    });

    it('should throw if NFSe not authorized', async () => {
      prisma.nfse.findFirst.mockResolvedValue(mockNfse); // PENDING

      await expect(
        service.cancel(mockNfseId, mockCompanyId, {
          justificativa: 'Teste cancelamento',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    /**
     * O evento ia como `{ Documento: { Cancelamento: {...} } }`, nomes que nao
     * existem no dicionario do provedor: toda tentativa voltava com a frase
     * generica "verifique os dados enviados" e nenhuma NFS-e foi cancelada.
     * A forma correta esta em Eventos/Layouts/Layout eventos NFSe.xlsx.
     */
    it('identifica a nota como o layout de eventos manda', async () => {
      mockInvoicyService.getConfig.mockResolvedValue({
        id: 'config-1',
        ambiente: 1,
        company: { cnpj: '01.327.126/0001-38' },
      });
      prisma.nfse.findFirst.mockResolvedValue({
        ...authorizedNfse,
        numero: 184,
        rpsNumero: 195,
        rpsSerie: '1',
        ambiente: 1,
        protocolo: 'protocolo-1',
        invoicyConfigId: 'config-1',
      });

      await service.cancel(mockNfseId, mockCompanyId, {
        justificativa: 'Cancelamento por erro de digitacao',
      });

      const [, documento, motivo, codigo, ambiente] =
        invoicyApiService.cancelNfse.mock.calls.at(-1);
      expect(documento).toEqual({
        cnpj: '01.327.126/0001-38',
        nfseNumero: 184,
        rpsNumero: 195,
        rpsSerie: '1',
        codigoVerificacao: 'ABC123',
        protocolo: 'protocolo-1',
        invoicyConfigId: 'config-1',
      });
      expect(motivo).toBe('Cancelamento por erro de digitacao');
      expect(codigo).toBe('1');
      expect(ambiente).toBe(1);
    });

    it('leva o codigo de cancelamento informado', async () => {
      await service.cancel(mockNfseId, mockCompanyId, {
        justificativa: 'Servico nao foi prestado ao cliente',
        codigoCancelamento: '2',
      });

      expect(invoicyApiService.cancelNfse.mock.calls.at(-1)[3]).toBe('2');
    });

    // EveMotivo e' C(100): acima disso o provedor recusa ou corta o texto que
    // fica registrado na prefeitura.
    it('recusa justificativa acima de 100 caracteres', async () => {
      await expect(
        service.cancel(mockNfseId, mockCompanyId, {
          justificativa: 'x'.repeat(101),
        }),
      ).rejects.toThrow(/100 caracteres/);

      expect(invoicyApiService.cancelNfse).not.toHaveBeenCalled();
    });

    /**
     * A frase generica do provedor nao diz nada a quem cancelou; o codigo e a
     * mensagem especifica precisam chegar na tela.
     */
    it('nao repassa a frase generica do provedor sozinha', async () => {
      invoicyApiService.cancelNfse.mockResolvedValue([
        {
          Codigo: 606,
          Descricao:
            'Não foi possível processar a operação, verifique os dados enviados e tente novamente.',
        },
      ]);

      await expect(
        service.cancel(mockNfseId, mockCompanyId, {
          justificativa: 'Cancelamento por erro de digitacao',
        }),
      ).rejects.toThrow(/código 606/);
    });

    it('usa a situacao devolvida quando o provedor explica a recusa', async () => {
      invoicyApiService.cancelNfse.mockResolvedValue([
        {
          Codigo: 100,
          Descricao: 'Documentos processados com sucesso',
          Documentos: [
            {
              Situacao: {
                SitCodigo: 2,
                SitDescricao: 'Prazo de cancelamento expirado',
              },
            },
          ],
        },
      ]);

      await expect(
        service.cancel(mockNfseId, mockCompanyId, {
          justificativa: 'Cancelamento por erro de digitacao',
        }),
      ).rejects.toThrow(/Prazo de cancelamento expirado/);
    });
  });

  describe('consultStatus', () => {
    beforeEach(() => {
      mockInvoicyService.getConfig.mockResolvedValue({
        id: 'config-1',
        ambiente: 2,
      });
    });

    /**
     * Caso Armazem 76 / Plottec: a consulta voltou sem `Situacao` legivel e o
     * ternario antigo caia em REJECTED, com update incondicional e motivo
     * NULL. Quatro notas autorizadas (numero e chave gravados) viraram
     * "Rejeitada" na tela — e o usuario reemitiu, gerando duas NFS-e de
     * R$ 8.920 para a mesma O.S.
     */
    it('nao rebaixa nota autorizada quando a consulta vem sem situacao', async () => {
      prisma.nfse.findFirst.mockResolvedValue({
        ...mockNfse,
        status: NfseStatus.AUTHORIZED,
        numero: 2,
        codigoVerificacao: 'CHAVE',
      });
      invoicyApiService.consultNfse.mockResolvedValue([
        { Codigo: 100, Documentos: [{ NFSe: { NFSeNumero: 2 } }] },
      ]);

      const result = await service.consultStatus(mockNfseId, mockCompanyId);

      expect(result.inconclusivo).toBe(true);
      expect(result.statusAlterado).toBe(false);
      expect(prisma.nfse.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.not.objectContaining({ status: expect.anything() }),
        }),
      );
    });

    /** Rejeicao de verdade vem com motivo; sem motivo a consulta nao conclui. */
    it('nao grava rejeicao sem motivo', async () => {
      prisma.nfse.findFirst.mockResolvedValue({
        ...mockNfse,
        status: NfseStatus.PROCESSING,
        numero: 0,
      });
      prisma.nfse.update.mockResolvedValue({
        ...mockNfse,
        status: NfseStatus.PROCESSING,
        numero: 0,
      });
      invoicyApiService.consultNfse.mockResolvedValue([
        { Codigo: 100, Documentos: [{ Situacao: { SitCodigo: 999 } }] },
      ]);

      const result = await service.consultStatus(mockNfseId, mockCompanyId);

      expect(result.inconclusivo).toBe(true);
      expect(result.status).toBe(NfseStatus.PROCESSING);
    });

    /** A prefeitura nao numera o que recusou: numero > 0 nunca vira rejeicao. */
    it('nao rebaixa nota ja numerada mesmo com rejeicao descrita', async () => {
      prisma.nfse.findFirst.mockResolvedValue({
        ...mockNfse,
        status: NfseStatus.AUTHORIZED,
        numero: 4,
      });
      prisma.nfse.update.mockResolvedValue({
        ...mockNfse,
        status: NfseStatus.AUTHORIZED,
        numero: 4,
      });
      invoicyApiService.consultNfse.mockResolvedValue([
        {
          Codigo: 100,
          Documentos: [
            { Situacao: { SitCodigo: 999, SitDescricao: 'Rejeitado - X' } },
          ],
        },
      ]);

      const result = await service.consultStatus(mockNfseId, mockCompanyId);

      expect(result.inconclusivo).toBe(true);
      expect(result.status).toBe(NfseStatus.AUTHORIZED);
    });

    /** O provedor ja' devolveu o codigo como string nesta rota. */
    it('aceita SitCodigo como texto', async () => {
      prisma.nfse.findFirst.mockResolvedValue({
        ...mockNfse,
        status: NfseStatus.PROCESSING,
        numero: 0,
      });
      prisma.nfse.update.mockResolvedValue({
        ...mockNfse,
        status: NfseStatus.AUTHORIZED,
        numero: 7,
      });
      invoicyApiService.consultNfse.mockResolvedValue([
        {
          Codigo: 100,
          Documentos: [
            {
              Situacao: { SitCodigo: '100', SitDescricao: 'Efetivado' },
              NFSe: { NFSeNumero: 7 },
            },
          ],
        },
      ]);

      const result = await service.consultStatus(mockNfseId, mockCompanyId);

      expect(result.status).toBe(NfseStatus.AUTHORIZED);
      expect(result.inconclusivo).toBe(false);
    });

    it('reconcilia nota autorizada no provedor que estava REJECTED local', async () => {
      // Caso real: a prefeitura autorizou a nota, mas o sistema gravou a
      // rejeição de uma tentativa anterior do mesmo RPS.
      prisma.nfse.findFirst.mockResolvedValue({
        ...mockNfse,
        status: NfseStatus.REJECTED,
        numero: 0,
        rpsNumero: 26,
        rpsSerie: '1',
        ambiente: 2,
      });
      invoicyApiService.consultNfse.mockResolvedValue([
        {
          Codigo: 100,
          Documentos: [
            {
              Situacao: { SitCodigo: 100, SitDescricao: 'NFS-e autorizada' },
              NFSe: { NFSeNumero: 1, NFSeCodVerificacao: 'ABC123' },
              DocPDFDownload: 'https://invoicy.com/pdf/1',
            },
          ],
        },
      ]);
      prisma.nfse.update.mockImplementation(({ data }) =>
        Promise.resolve({ ...mockNfse, ...data }),
      );

      const result = await service.consultStatus(mockNfseId, mockCompanyId);

      expect(result.encontradoNoProvedor).toBe(true);
      expect(result.statusAlterado).toBe(true);
      expect(result.status).toBe(NfseStatus.AUTHORIZED);
      expect(result.numero).toBe(1);
      expect(prisma.nfse.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: NfseStatus.AUTHORIZED,
            numero: 1,
            motivoRejeicao: null,
          }),
        }),
      );
    });

    it('RPS ausente no provedor: PROCESSING vira REJECTED', async () => {
      // Emissão que falhou no transporte — nenhuma nota foi gerada.
      prisma.nfse.findFirst.mockResolvedValue({
        ...mockNfse,
        status: NfseStatus.PROCESSING,
        numero: 0,
        rpsNumero: 32,
        rpsSerie: '1',
        ambiente: 2,
      });
      invoicyApiService.consultNfse.mockResolvedValue([
        { Codigo: 100, Documentos: [] },
      ]);
      prisma.nfse.update.mockResolvedValue({ ...mockNfse });

      const result = await service.consultStatus(mockNfseId, mockCompanyId);

      expect(result.encontradoNoProvedor).toBe(false);
      expect(result.status).toBe(NfseStatus.REJECTED);
      expect(result.statusAlterado).toBe(true);
    });

    it('consulta o provedor pela faixa do próprio RPS', async () => {
      prisma.nfse.findFirst.mockResolvedValue({
        ...mockNfse,
        rpsNumero: 32,
        rpsSerie: '1',
        ambiente: 2,
      });
      invoicyApiService.consultNfse.mockResolvedValue([
        { Codigo: 100, Documentos: [] },
      ]);
      prisma.nfse.update.mockResolvedValue({ ...mockNfse });

      await service.consultStatus(mockNfseId, mockCompanyId);

      expect(invoicyApiService.consultNfse).toHaveBeenCalledWith(
        mockCompanyId,
        32,
        32,
        '1',
        2,
        'config-1',
      );
    });
  });

  describe('getPdfUrl', () => {
    it('should return PDF URL', async () => {
      prisma.nfse.findFirst.mockResolvedValue({
        ...mockNfse,
        pdfUrl: 'https://invoicy.com/pdf/123',
      });

      const result = await service.getPdfUrl(mockNfseId, mockCompanyId);

      expect(result.url).toBe('https://invoicy.com/pdf/123');
    });

    // DocPDFDownload aponta para uma pagina do portal do InvoiCy (HTML +
    // reCAPTCHA), nao para o arquivo: aberta pelo navegador numa aba criada
    // por script, ela nao entregava PDF nenhum. Os bytes vem da consulta.
    it('busca os bytes do PDF no provedor', async () => {
      prisma.nfse.findFirst.mockResolvedValue({
        ...mockNfse,
        pdfUrl: 'https://invoicy.com/pdf/123',
      });
      const pdf = Buffer.from('%PDF-1.4 conteudo');
      invoicyApiService.consultNfse.mockResolvedValue([
        { Documentos: [{ DocPDFBase64: pdf.toString('base64') }] },
      ]);

      const result = await service.getPdfUrl(mockNfseId, mockCompanyId);

      expect(invoicyApiService.consultNfse).toHaveBeenCalledWith(
        mockCompanyId,
        mockNfse.rpsNumero,
        mockNfse.rpsNumero,
        mockNfse.rpsSerie,
        mockNfse.ambiente,
        undefined,
        { pdfBase64: true },
      );
      expect(Buffer.from(result.pdfBase64, 'base64').toString()).toBe(
        '%PDF-1.4 conteudo',
      );
    });

    it('ignora retorno que nao e PDF e cai no link do portal', async () => {
      prisma.nfse.findFirst.mockResolvedValue({
        ...mockNfse,
        pdfUrl: 'https://invoicy.com/pdf/123',
      });
      invoicyApiService.consultNfse.mockResolvedValue([
        {
          Documentos: [
            {
              DocPDFBase64: Buffer.from('<html>erro</html>').toString('base64'),
            },
          ],
        },
      ]);

      const result = await service.getPdfUrl(mockNfseId, mockCompanyId);

      expect(result.pdfBase64).toBeNull();
      expect(result.url).toBe('https://invoicy.com/pdf/123');
    });

    it('falha do provedor nao derruba a abertura do PDF', async () => {
      prisma.nfse.findFirst.mockResolvedValue({
        ...mockNfse,
        pdfUrl: 'https://invoicy.com/pdf/123',
      });
      invoicyApiService.consultNfse.mockRejectedValue(new Error('timeout'));

      const result = await service.getPdfUrl(mockNfseId, mockCompanyId);

      expect(result.pdfBase64).toBeNull();
      expect(result.url).toBe('https://invoicy.com/pdf/123');
    });
  });

  /**
   * Caso GEN/Carbel, 22/12/2026: a tomadora recebeu o e-mail com o XML e um
   * link que e' pagina de portal com reCAPTCHA, nao o arquivo, e pediu o PDF
   * de volta a quem emitiu. O PDF passa a ir anexado.
   */
  describe('sendAuthorizedEmail', () => {
    const nfseAutorizada = {
      ...mockNfse,
      status: NfseStatus.AUTHORIZED,
      numero: 242,
      serie: '1',
      pdfUrl: 'https://consulta.invoicy.com.br/DownloadPDF.aspx?ParmCript=xyz',
      xmlRetorno: Buffer.from('<NFSe>ok</NFSe>').toString('base64'),
      draftData: {
        tomador: { email: 'cliente@exemplo.com', razaoSocial: 'Carbel' },
      },
    };

    const contexto = () => mailService.sendEmail.mock.calls.at(-1)[3];
    const anexos = () => mailService.sendEmail.mock.calls.at(-1)[4];

    beforeEach(() => {
      prisma.nfse.findFirst.mockResolvedValue(nfseAutorizada);
      prisma.nfse.update.mockResolvedValue(nfseAutorizada);
      mockInvoicyService.getConfig.mockResolvedValue({
        id: 'config-1',
        company: { legalName: 'GEN COMUNICACAO' },
      });
    });

    it('anexa o PDF buscado no provedor, junto do XML', async () => {
      const pdf = Buffer.from('%PDF-1.4 danfse');
      invoicyApiService.consultNfse.mockResolvedValue([
        { Documentos: [{ DocPDFBase64: pdf.toString('base64') }] },
      ]);

      await service.sendAuthorizedEmail(mockNfseId, mockCompanyId);

      expect(anexos().map((anexo: any) => anexo.filename)).toEqual([
        'NFSe_242_1.pdf',
        'NFSe_242_1.xml',
      ]);
      expect(anexos()[0].contentType).toBe('application/pdf');
      expect(anexos()[0].content.subarray(0, 5).toString()).toBe('%PDF-');
      expect(contexto().hasDanfeAnexo).toBe(true);
      expect(contexto().hasDanfe).toBe(false);
    });

    it('cai no link do portal quando o provedor nao devolve o PDF', async () => {
      invoicyApiService.consultNfse.mockRejectedValue(new Error('timeout'));

      await service.sendAuthorizedEmail(mockNfseId, mockCompanyId);

      expect(anexos().map((anexo: any) => anexo.filename)).toEqual([
        'NFSe_242_1.xml',
      ]);
      expect(contexto().hasDanfeAnexo).toBe(false);
      expect(contexto().hasDanfe).toBe(true);
      expect(contexto().danfeUrl).toContain('DownloadPDF');
    });

    // O template e' o mesmo da NF-e: sem os rotulos, a NFS-e saia' dizendo
    // "A NF-e 242/1 ... foi autorizada" e oferecendo o "DANFE".
    it('trata o documento como NFS-e, e nao como NF-e', async () => {
      invoicyApiService.consultNfse.mockRejectedValue(new Error('timeout'));

      await service.sendAuthorizedEmail(mockNfseId, mockCompanyId);

      expect(contexto().documentoLabel).toBe('NFS-e');
      expect(contexto().danfeLabel).toBe('DANFSe');
    });
  });

  describe('getXml', () => {
    // O provedor devolve DocXMLBase64 e e' assim que fica gravado. A API
    // devolvia a string crua, e o arquivo salvo pelo navegador abria com
    // "Start tag expected, '<' not found".
    it('decodifica o XML gravado em base64', async () => {
      const xml = '<?xml version="1.0"?><NFSe><numero>1</numero></NFSe>';
      prisma.nfse.findFirst.mockResolvedValue({
        ...mockNfse,
        xmlRetorno: Buffer.from(xml).toString('base64'),
      });

      const result = await service.getXml(mockNfseId, mockCompanyId);

      expect(result.xml).toBe(xml);
    });

    it('devolve como esta o XML ja gravado em texto', async () => {
      const xml = '<NFSe><numero>1</numero></NFSe>';
      prisma.nfse.findFirst.mockResolvedValue({
        ...mockNfse,
        xmlRetorno: xml,
      });

      const result = await service.getXml(mockNfseId, mockCompanyId);

      expect(result.xml).toBe(xml);
    });

    it('nota sem XML responde 404', async () => {
      prisma.nfse.findFirst.mockResolvedValue({
        ...mockNfse,
        xmlRetorno: null,
      });

      await expect(service.getXml(mockNfseId, mockCompanyId)).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
