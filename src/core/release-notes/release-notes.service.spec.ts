import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ReleaseNotesService } from './release-notes.service';

/**
 * As novidades do sistema (19/11/2026): o plano decide o que a empresa vê,
 * só conta como não vista o que saiu depois de o usuário existir, e o aviso
 * do painel abre uma vez.
 */
describe('ReleaseNotesService', () => {
  let prisma: any;
  let planControl: any;
  let service: ReleaseNotesService;
  const userCreated = new Date('2026-11-01T12:00:00Z');

  beforeEach(() => {
    prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ createdAt: userCreated }),
      },
      releaseNote: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue({ id: 'n-1' }),
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn(async ({ data }) => ({ id: 'n-1', ...data })),
        update: jest.fn(async ({ data }) => ({ id: 'n-1', ...data })),
        delete: jest.fn(),
      },
      releaseNoteRead: { upsert: jest.fn((args) => args) },
      $transaction: jest.fn(async (ops) => ops),
    };
    planControl = {
      getCompanyPlanInfo: jest.fn().mockResolvedValue({ planType: 'START' }),
    };
    service = new ReleaseNotesService(prisma, planControl);
  });

  const reader = { userId: 'u-1', companyId: 'c-1' };
  const whereOf = () => prisma.releaseNote.findMany.mock.calls[0][0].where;

  it('a empresa do Start vê as de todos os planos e as do Start, publicadas', async () => {
    await service.list(reader);
    expect(whereOf()).toEqual({
      publishedAt: { not: null, lte: expect.any(Date) },
      OR: [{ plans: { isEmpty: true } }, { plans: { hasSome: ['START'] } }],
    });
  });

  it('a conta em teste vê também as do Start', async () => {
    planControl.getCompanyPlanInfo.mockResolvedValue({ planType: 'TRIAL' });
    await service.list(reader);
    expect(whereOf().OR[1]).toEqual({
      plans: { hasSome: ['TRIAL', 'START'] },
    });
  });

  it('sem plano, só as de todos os planos', async () => {
    planControl.getCompanyPlanInfo.mockResolvedValue(null);
    await service.list(reader);
    expect(whereOf().OR).toEqual([{ plans: { isEmpty: true } }]);
  });

  it('o Super Admin vê todas as publicadas, sem filtro de plano', async () => {
    await service.list({ userId: 'u-1', isSystemAdmin: true });
    expect(whereOf()).not.toHaveProperty('OR');
    expect(planControl.getCompanyPlanInfo).not.toHaveBeenCalled();
  });

  it('a lista marca vista a já lida e a anterior ao usuário', async () => {
    prisma.releaseNote.findMany.mockResolvedValue([
      {
        id: 'nova',
        publishedAt: new Date('2026-11-19T12:00:00Z'),
        reads: [],
      },
      {
        id: 'lida',
        publishedAt: new Date('2026-11-10T12:00:00Z'),
        reads: [{ seenAt: new Date() }],
      },
      {
        id: 'antiga',
        publishedAt: new Date('2026-10-01T12:00:00Z'),
        reads: [],
      },
    ]);
    const list = await service.list(reader);
    expect(list.map((note) => [note.id, note.seen])).toEqual([
      ['nova', false],
      ['lida', true],
      ['antiga', true],
    ]);
    expect(list[0]).not.toHaveProperty('reads');
  });

  it('o resumo só conta a publicada depois de o usuário existir', async () => {
    prisma.releaseNote.count.mockResolvedValue(2);
    const result = await service.summary(reader);
    expect(result.unread).toBe(2);
    const where = prisma.releaseNote.count.mock.calls[0][0].where;
    expect(JSON.stringify(where)).toContain(userCreated.toISOString());
    const announce = prisma.releaseNote.findFirst.mock.calls[0][0];
    expect(JSON.stringify(announce.where)).toContain('"highlight":true');
    expect(announce.orderBy).toEqual({ publishedAt: 'desc' });
  });

  it('o aviso do painel marca anunciada e vista', async () => {
    prisma.releaseNote.findFirst.mockResolvedValue({ id: 'n-1' });
    await service.markAnnounced(reader, 'n-1');
    const args = prisma.releaseNoteRead.upsert.mock.calls[0][0];
    expect(args.update).toEqual({
      seenAt: expect.any(Date),
      announcedAt: expect.any(Date),
    });
  });

  it('não anuncia a novidade que o plano não vê', async () => {
    prisma.releaseNote.findFirst.mockResolvedValue(null);
    await expect(service.markAnnounced(reader, 'n-2')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.releaseNoteRead.upsert).not.toHaveBeenCalled();
  });

  it('o sino aberto marca vistas as visíveis', async () => {
    prisma.releaseNote.findMany.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
    const result = await service.markSeen(reader);
    expect(result).toEqual({ seen: 2 });
    expect(prisma.releaseNoteRead.upsert).toHaveBeenCalledTimes(2);
  });

  it('a nova nasce rascunho, sem mudança vazia e sem plano repetido', async () => {
    const created = await service.create(
      {
        title: ' Orçamento mais rápido ',
        summary: ' O que muda ',
        items: [
          { kind: 'NEW', text: ' Busca no item ' },
          { kind: 'FIX', text: '   ' },
        ],
        plans: ['START', 'START'],
      },
      'Bruno',
    );
    const data = prisma.releaseNote.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      title: 'Orçamento mais rápido',
      summary: 'O que muda',
      items: [{ kind: 'NEW', text: 'Busca no item' }],
      plans: ['START'],
      highlight: true,
      createdByName: 'Bruno',
    });
    expect(data).not.toHaveProperty('publishedAt');
    expect(created.id).toBe('n-1');
  });

  it('publicar sem data publica agora; a novidade que não existe dá 404', async () => {
    await service.publish('n-1', {});
    expect(prisma.releaseNote.update.mock.calls[0][0].data.publishedAt).toEqual(
      expect.any(Date),
    );
    prisma.releaseNote.findUnique.mockResolvedValue(null);
    await expect(service.publish('x', {})).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  // O aceite do administrador (04/12/2026): a novidade com aceite que a
  // empresa ainda não aceitou, e o aceite que grava a novidade, o contrato
  // anexado (registro jurídico) e deixa a novidade vista para quem aceitou
  describe('aceite do administrador', () => {
    const note = {
      id: 'n-1',
      title: 'Atualização',
      summary: 'O que muda',
      items: [],
      plans: [],
      highlight: true,
      publishedAt: new Date('2026-12-04T10:00:00Z'),
      requiresAcceptance: true,
      contractId: 'ct-2',
      contractSummary: 'Cláusula 5.11…',
      contract: {
        id: 'ct-2',
        name: 'Contrato — versão 1.2',
        version: 2,
        contentUrl: '<p>texto</p>',
      },
    };

    it('quem não é administrador não recebe pendência', async () => {
      expect(await service.pending(reader, false)).toBeNull();
      expect(prisma.releaseNote.findFirst).not.toHaveBeenCalled();
    });

    it('a pendência é a mais nova com aceite que a empresa não aceitou', async () => {
      prisma.releaseNote.findFirst.mockResolvedValue(note);
      const pending = await service.pending(reader, true);
      const where = prisma.releaseNote.findFirst.mock.calls[0][0].where;
      expect(where.AND).toEqual(
        expect.arrayContaining([
          { requiresAcceptance: true },
          { acceptances: { none: { companyId: 'c-1' } } },
        ]),
      );
      expect(pending?.contract).toEqual({
        id: 'ct-2',
        name: 'Contrato — versão 1.2',
        version: 2,
        html: '<p>texto</p>',
      });
    });

    // A conta nova entra no beta no cadastro (09/12/2026): a novidade de
    // antes dela fala do que mudou para quem já usava
    describe('a empresa que nasceu depois da novidade', () => {
      const createdAt = new Date('2026-12-09T12:00:00Z');
      let betaChannel: any;

      beforeEach(() => {
        prisma.releaseNote.findFirst.mockResolvedValue(null);
        prisma.company = {
          findUnique: jest.fn().mockResolvedValue({ createdAt }),
        };
        betaChannel = { status: jest.fn(), isBetaApi: () => false };
        service = new ReleaseNotesService(prisma, planControl, betaChannel);
      });

      it('no beta, só recebe a novidade publicada depois de ela existir', async () => {
        betaChannel.status.mockResolvedValue({ enabled: true });
        await service.pending(reader, true);
        const where = prisma.releaseNote.findFirst.mock.calls[0][0].where;
        expect(where.AND).toContainEqual({ publishedAt: { gte: createdAt } });
        expect(betaChannel.status).toHaveBeenCalledWith('c-1');
      });

      it('fora do beta não há corte: ela ainda entra no beta pelo aceite', async () => {
        betaChannel.status.mockResolvedValue({ enabled: false });
        await service.pending(reader, true);
        const where = prisma.releaseNote.findFirst.mock.calls[0][0].where;
        expect(where.AND).not.toContainEqual({
          publishedAt: { gte: expect.any(Date) },
        });
        expect(prisma.company.findUnique).not.toHaveBeenCalled();
      });
    });

    // 11/12/2026: a conta nova assina o contrato inteiro ao entrar no beta
    describe('o contrato inteiro, para a conta nova', () => {
      const contract = {
        id: 'ct-2',
        name: 'Contrato — versão 1.2',
        version: 2,
        contentUrl: '<p>inteiro</p>',
      };
      let betaChannel: any;

      beforeEach(() => {
        prisma.releaseNote.findFirst.mockResolvedValue(null);
        prisma.company = {
          findUnique: jest.fn().mockResolvedValue({
            id: 'c-1',
            name: 'Gráfica',
            legalName: null,
            cnpj: null,
            email: null,
            createdAt: new Date('2026-12-10T12:00:00Z'),
          }),
        };
        prisma.contract = { findFirst: jest.fn().mockResolvedValue(contract) };
        prisma.contractAcceptance = {
          findFirst: jest.fn().mockResolvedValue(null),
        };
        betaChannel = {
          status: jest.fn().mockResolvedValue({ enabled: true }),
          isBetaApi: jest.fn(() => true),
          setCompany: jest.fn(),
        };
        service = new ReleaseNotesService(prisma, planControl, betaChannel);
      });

      it('no beta, sem a assinatura da versão em vigor, é pedido', async () => {
        const pending = await service.pending(reader, true);
        expect(pending).toMatchObject({
          id: 'ct-2',
          fullContract: true,
          movesToNewVersion: false,
          contract: { id: 'ct-2', version: 2, html: '<p>inteiro</p>' },
        });
        expect(prisma.contractAcceptance.findFirst).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { companyId: 'c-1', contractId: 'ct-2' },
          }),
        );
      });

      it('quem já assinou esta versão não é chamado', async () => {
        prisma.contractAcceptance.findFirst.mockResolvedValue({ id: 'ca-1' });
        expect(await service.pending(reader, true)).toBeNull();
      });

      it('fora da API do beta não é pedido', async () => {
        betaChannel.isBetaApi.mockReturnValue(false);
        expect(await service.pending(reader, true)).toBeNull();
        expect(prisma.contract.findFirst).not.toHaveBeenCalled();
      });

      it('a novidade a aceitar vem antes: ela já traz o contrato', async () => {
        prisma.releaseNote.findFirst.mockResolvedValue(note);
        const pending = await service.pending(reader, true);
        expect(pending).toMatchObject({ id: 'n-1', fullContract: false });
      });

      it('a assinatura grava o contrato, sem aceite de novidade', async () => {
        prisma.user.findUnique.mockResolvedValue({
          name: 'Ana',
          email: 'ana@x.com',
        });
        const tx = {
          contractAcceptance: {
            create: jest.fn().mockResolvedValue({ id: 'ca-1' }),
          },
          userContract: { upsert: jest.fn() },
          releaseNoteAcceptance: { create: jest.fn() },
          releaseNoteRead: { upsert: jest.fn() },
        };
        prisma.$transaction = jest.fn(async (fn) => fn(tx));
        const result = await service.accept(reader, 'ct-2', true, {
          ipAddress: '1.2.3.4',
          userAgent: 'teste',
        });
        expect(result).toMatchObject({
          id: 'ct-2',
          contractAcceptanceId: 'ca-1',
          moved: false,
        });
        expect(tx.contractAcceptance.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              contractId: 'ct-2',
              context: 'BETA_ENTRY',
              companyId: 'c-1',
              ipAddress: '1.2.3.4',
            }),
          }),
        );
        expect(tx.userContract.upsert).toHaveBeenCalled();
        expect(tx.releaseNoteAcceptance.create).not.toHaveBeenCalled();
        expect(tx.releaseNoteRead.upsert).not.toHaveBeenCalled();
        expect(betaChannel.setCompany).not.toHaveBeenCalled();
      });
    });

    it('o aceite grava a novidade, o contrato e a leitura de quem aceitou', async () => {
      prisma.releaseNote.findFirst.mockResolvedValue(note);
      prisma.company = {
        findUnique: jest.fn().mockResolvedValue({
          id: 'c-1',
          name: 'Gráfica',
          legalName: 'Gráfica LTDA',
          cnpj: '00.000.000/0001-00',
          email: 'g@x.com',
        }),
      };
      prisma.user.findUnique.mockResolvedValue({
        name: 'Ana',
        email: 'ana@x.com',
      });
      const tx = {
        contractAcceptance: {
          create: jest.fn().mockResolvedValue({ id: 'ca-1' }),
        },
        userContract: { upsert: jest.fn() },
        releaseNoteAcceptance: { create: jest.fn() },
        releaseNoteRead: { upsert: jest.fn() },
      };
      prisma.$transaction = jest.fn(async (fn) => fn(tx));
      const result = await service.accept(reader, 'n-1', true, {
        ipAddress: '1.2.3.4',
        userAgent: 'teste',
      });
      expect(result).toMatchObject({ id: 'n-1', contractAcceptanceId: 'ca-1' });
      expect(tx.contractAcceptance.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            contractId: 'ct-2',
            contractVersion: 2,
            context: 'VERSION_UPDATE',
            companyId: 'c-1',
            acceptedByUserId: 'u-1',
            acceptedByName: 'Ana',
            contractorType: 'PJ',
            contractorName: 'Gráfica LTDA',
            termsSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
          }),
        }),
      );
      expect(tx.releaseNoteAcceptance.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            releaseNoteId: 'n-1',
            companyId: 'c-1',
            contractAcceptanceId: 'ca-1',
          }),
        }),
      );
      expect(tx.releaseNoteRead.upsert).toHaveBeenCalled();
    });

    describe('com a entrada no beta', () => {
      let betaChannel: any;
      let tx: any;

      beforeEach(() => {
        prisma.releaseNote.findFirst.mockResolvedValue({
          ...note,
          movesToNewVersion: true,
        });
        prisma.company = {
          findUnique: jest.fn().mockResolvedValue({
            id: 'c-1',
            name: 'Gráfica',
            legalName: null,
            cnpj: null,
            email: null,
          }),
        };
        prisma.user.findUnique.mockResolvedValue({
          name: 'Ana',
          email: 'ana@x.com',
        });
        tx = {
          contractAcceptance: {
            create: jest.fn().mockResolvedValue({ id: 'ca-1' }),
          },
          userContract: { upsert: jest.fn() },
          releaseNoteAcceptance: { create: jest.fn() },
          releaseNoteRead: { upsert: jest.fn() },
        };
        prisma.$transaction = jest.fn(async (fn) => fn(tx));
        betaChannel = {
          setCompany: jest.fn().mockResolvedValue({ enabled: true }),
          status: jest.fn().mockResolvedValue({ enabled: true }),
        };
        service = new ReleaseNotesService(prisma, planControl, betaChannel);
      });

      it('o aceite põe a empresa no beta e a resposta diz que ela entrou', async () => {
        const result = await service.accept(reader, 'n-1', true, {});
        expect(result.moved).toBe(true);
        expect(betaChannel.setCompany).toHaveBeenCalledWith('c-1', true, 'u-1');
      });

      it('se a entrada no beta falhar, o aceite vale e a empresa fica onde está', async () => {
        betaChannel.setCompany.mockRejectedValue(new Error('BETA_NOT_OPEN'));
        const result = await service.accept(reader, 'n-1', true, {});
        expect(result.moved).toBe(false);
        expect(tx.releaseNoteAcceptance.create).toHaveBeenCalled();
      });

      it('o segundo aceite no mesmo instante não dá erro: vale o primeiro', async () => {
        tx.releaseNoteAcceptance.create.mockRejectedValue(
          new Prisma.PrismaClientKnownRequestError('Unique constraint', {
            code: 'P2002',
            clientVersion: 'teste',
          }),
        );
        const result = await service.accept(reader, 'n-1', true, {});
        expect(result).toMatchObject({ id: 'n-1', moved: true });
        expect(betaChannel.setCompany).not.toHaveBeenCalled();
        expect(betaChannel.status).toHaveBeenCalledWith('c-1');
      });

      it('outro erro ao gravar continua sendo erro', async () => {
        tx.releaseNoteAcceptance.create.mockRejectedValue(new Error('banco'));
        await expect(service.accept(reader, 'n-1', true, {})).rejects.toThrow(
          'banco',
        );
        expect(betaChannel.setCompany).not.toHaveBeenCalled();
      });
    });

    it('sem ser administrador, o aceite é recusado', async () => {
      await expect(service.accept(reader, 'n-1', false, {})).rejects.toThrow(
        'administrador',
      );
    });

    it('aceitar uma novidade que não está pendente é 404', async () => {
      prisma.releaseNote.findFirst.mockResolvedValue(null);
      await expect(service.accept(reader, 'n-1', true, {})).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
