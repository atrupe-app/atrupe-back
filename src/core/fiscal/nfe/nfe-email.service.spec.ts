import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from 'nestjs-prisma';
import { NfeStatus } from '@prisma/client';

import { NfeEmailService } from './nfe-email.service';
import { MailService } from '../../mail/mail.service';

/**
 * O danfeUrl do provedor e' uma pagina de portal com reCAPTCHA, nao o arquivo.
 * Na NFS-e isso fez a tomadora pedir o PDF de volta a quem emitiu (caso
 * GEN/Carbel, 22/12/2026); a NF-e tinha o mesmo e-mail, com a diferenca de que
 * o DANFE ja' fica guardado em bytes aqui.
 */
describe('NfeEmailService', () => {
  let service: NfeEmailService;
  let prisma: any;
  let mailService: { sendEmail: jest.Mock };

  const nfeAutorizada = {
    id: 'nfe-1',
    status: NfeStatus.AUTHORIZED,
    numero: 10,
    serie: 1,
    chaveAcesso: '4226'.padEnd(44, '0'),
    valorTotal: 124,
    xmlAutorizado: '<nfeProc>ok</nfeProc>',
    danfeUrl: 'https://consulta.invoicy.com.br/DownloadPDF.aspx?ParmCript=xyz',
  };

  const contexto = () => mailService.sendEmail.mock.calls.at(-1)[3];
  const anexos = () => mailService.sendEmail.mock.calls.at(-1)[4];

  const enviar = () =>
    service.sendAuthorizedNfeEmail({
      nfe: nfeAutorizada,
      config: { company: { legalName: 'GEN COMUNICACAO' } },
      recipientEmail: 'cliente@exemplo.com',
      recipientName: 'Carbel',
    });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NfeEmailService,
        {
          provide: PrismaService,
          useValue: {
            nfe: { update: jest.fn().mockResolvedValue(nfeAutorizada) },
            nfeDanfeDocument: { findUnique: jest.fn().mockResolvedValue(null) },
            nfeCorrectionEvent: { findMany: jest.fn().mockResolvedValue([]) },
          },
        },
        {
          provide: MailService,
          useValue: { sendEmail: jest.fn().mockResolvedValue(undefined) },
        },
      ],
    }).compile();

    service = module.get(NfeEmailService);
    prisma = module.get(PrismaService);
    mailService = module.get(MailService) as unknown as {
      sendEmail: jest.Mock;
    };
  });

  it('anexa o DANFE guardado, junto do XML, em vez do link do portal', async () => {
    prisma.nfeDanfeDocument.findUnique.mockResolvedValue({
      nfeId: nfeAutorizada.id,
      pdf: Buffer.from('%PDF-1.4 danfe'),
    });

    await enviar();

    expect(anexos().map((anexo: any) => anexo.contentType)).toEqual([
      'application/pdf',
      'application/xml',
    ]);
    expect(contexto().hasDanfeAnexo).toBe(true);
    expect(contexto().hasDanfe).toBe(false);
    expect(contexto().danfeUrl).toBe('');
  });

  it('cai no link quando o DANFE nao esta guardado', async () => {
    await enviar();

    expect(anexos().map((anexo: any) => anexo.contentType)).toEqual([
      'application/xml',
    ]);
    expect(contexto().hasDanfeAnexo).toBe(false);
    expect(contexto().hasDanfe).toBe(true);
    expect(contexto().danfeUrl).toContain('DownloadPDF');
  });

  it('trata o documento como NF-e no texto do e-mail', async () => {
    await enviar();

    expect(contexto().documentoLabel).toBe('NF-e');
    expect(contexto().danfeLabel).toBe('DANFE');
  });
});
