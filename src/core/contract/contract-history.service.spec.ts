import { NotFoundException } from '@nestjs/common';
import {
  ContractHistoryService,
  versionLabel,
} from './contract-history.service';

const V1 = {
  id: 'contract-1',
  name: 'Contrato de Licença de Uso de Software e Suporte Técnico',
  version: 1,
};
const V11 = {
  id: 'contract-2',
  name: 'Contrato de Licença de Uso e Assinatura — versão 1.1',
  version: 2,
};
const V12 = {
  id: 'contract-3',
  name: 'Contrato de Licença de Uso e Assinatura — versão 1.2',
  version: 3,
};

const acceptance = (over: Record<string, unknown>) => ({
  id: 'ca-1',
  createdAt: new Date('2026-09-30T13:00:00Z'),
  context: 'NEW_CONTRACT',
  contractId: V11.id,
  acceptedByName: 'Ana',
  acceptedByEmail: 'ana@grafica.com',
  ipAddress: '1.2.3.4',
  userAgent: 'Mozilla/5.0',
  termsSha256: 'a'.repeat(64),
  contractorType: 'PJ',
  contractorName: 'Gráfica LTDA',
  contractorDocument: '00000000000100',
  contract: V11,
  ...over,
});

function makePrisma() {
  return {
    company: { findUnique: jest.fn().mockResolvedValue({ id: 'c-1' }) },
    contractAcceptance: { findMany: jest.fn().mockResolvedValue([]) },
    releaseNoteAcceptance: { findMany: jest.fn().mockResolvedValue([]) },
    employee: { findMany: jest.fn().mockResolvedValue([]) },
    subscription: { findFirst: jest.fn().mockResolvedValue(null) },
    migrationRun: { findFirst: jest.fn().mockResolvedValue(null) },
    contract: {
      findFirst: jest.fn().mockResolvedValue(V12),
      findUnique: jest.fn(),
    },
    userContract: { findMany: jest.fn().mockResolvedValue([]) },
  };
}

/**
 * O histórico do contrato (12/12/2026): o aceite do primeiro contrato e a
 * atualização para a 1.2, na conta do assinante e no Super Admin.
 */
describe('ContractHistoryService', () => {
  let prisma: ReturnType<typeof makePrisma>;
  let service: ContractHistoryService;

  beforeEach(() => {
    prisma = makePrisma();
    service = new ContractHistoryService(prisma as any);
  });

  it('o número da versão vem do nome; a primeira é a 1.0', () => {
    expect(versionLabel(V12.name, 3)).toBe('1.2');
    expect(versionLabel('Contrato — versao 1.1', 2)).toBe('1.1');
    expect(versionLabel(V1.name, 1)).toBe('1.0');
    expect(versionLabel(null, 4)).toBe('4');
  });

  it('o primeiro contrato e a atualização para a 1.2, com a novidade e a passagem para o beta', async () => {
    prisma.contractAcceptance.findMany.mockResolvedValue([
      acceptance({}),
      acceptance({
        id: 'ca-2',
        createdAt: new Date('2026-12-12T10:00:00Z'),
        context: 'VERSION_UPDATE',
        contractId: V12.id,
        contract: V12,
      }),
    ]);
    prisma.releaseNoteAcceptance.findMany.mockResolvedValue([
      {
        id: 'rn-a-1',
        acceptedAt: new Date('2026-12-12T10:00:00Z'),
        userName: 'Ana',
        userEmail: 'ana@grafica.com',
        ipAddress: '1.2.3.4',
        userAgent: 'Mozilla/5.0',
        contractAcceptanceId: 'ca-2',
        releaseNote: {
          id: 'n-1',
          title: 'O Atrupe evoluiu.',
          version: null,
          movesToNewVersion: true,
        },
      },
    ]);

    const history = await service.history('c-1');

    expect(history.initialRecorded).toBe(true);
    expect(history.current).toMatchObject({ id: V12.id, label: '1.2' });
    expect(history.entries).toHaveLength(2);
    expect(history.entries[0]).toMatchObject({
      kind: 'ACCEPTANCE',
      context: 'NEW_CONTRACT',
      contract: { id: V11.id, label: '1.1' },
      acceptedBy: { name: 'Ana', email: 'ana@grafica.com' },
      ipAddress: '1.2.3.4',
      update: null,
    });
    expect(history.entries[1]).toMatchObject({
      kind: 'ACCEPTANCE',
      context: 'VERSION_UPDATE',
      contract: { id: V12.id, label: '1.2' },
      update: {
        id: 'n-1',
        title: 'O Atrupe evoluiu.',
        movesToNewVersion: true,
      },
    });
    // O navegador e o resumo do texto ficam para o Super Admin
    expect(history.entries[0]).not.toHaveProperty('userAgent');
    expect(history.entries[0]).not.toHaveProperty('termsSha256');
    expect(prisma.contractAcceptance.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { companyId: 'c-1' } }),
    );
  });

  it('sem o aceite do primeiro contrato registrado, vão a data da assinatura e a da carga do sistema anterior', async () => {
    prisma.contractAcceptance.findMany.mockResolvedValue([
      acceptance({
        context: 'VERSION_UPDATE',
        contractId: V12.id,
        contract: V12,
      }),
    ]);
    prisma.subscription.findFirst.mockResolvedValue({
      createdAt: new Date('2026-10-20T12:00:00Z'),
    });
    prisma.migrationRun.findFirst.mockResolvedValue({
      createdAt: new Date('2026-10-18T12:00:00Z'),
      finishedAt: new Date('2026-10-18T12:30:00Z'),
    });

    const history = await service.history('c-1');

    expect(history.initialRecorded).toBe(false);
    expect(history.subscriptionSince).toEqual(new Date('2026-10-20T12:00:00Z'));
    expect(history.legacyImportAt).toEqual(new Date('2026-10-18T12:30:00Z'));
    expect(prisma.subscription.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { companyId: 'c-1', plan: { planType: { not: 'TRIAL' } } },
        orderBy: { createdAt: 'asc' },
      }),
    );
    expect(prisma.migrationRun.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { companyId: 'c-1', dryRun: false, status: 'COMPLETED' },
      }),
    );
  });

  it('o aceite gravado antes do registro entra uma vez por versão, sem o reconstituído', async () => {
    prisma.contractAcceptance.findMany.mockResolvedValue([
      acceptance({
        createdAt: new Date('2026-12-12T10:00:00Z'),
        context: 'VERSION_UPDATE',
        contractId: V12.id,
        contract: V12,
      }),
    ]);
    prisma.employee.findMany.mockResolvedValue([
      { userId: 'u-1' },
      { userId: 'u-2' },
    ]);
    const early = (over: Record<string, unknown>) => ({
      id: 'uc-1',
      acceptedAt: new Date('2026-03-10T12:00:00Z'),
      ipAddress: '5.6.7.8',
      userAgent: 'Mozilla/5.0',
      contractId: V1.id,
      contract: V1,
      user: { name: 'Bruno', email: 'bruno@grafica.com' },
      ...over,
    });
    prisma.userContract.findMany.mockResolvedValue([
      early({ id: 'uc-jit', userAgent: 'Mozilla/5.0 (JIT Fallback)' }),
      early({ id: 'uc-1' }),
      early({ id: 'uc-2', acceptedAt: new Date('2026-04-01T12:00:00Z') }),
    ]);

    const history = await service.history('c-1');

    expect(prisma.userContract.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: { in: ['u-1', 'u-2'] },
          contractId: { notIn: [V12.id] },
        },
      }),
    );
    expect(history.entries.map((entry) => entry.id)).toEqual(['uc-1', 'ca-1']);
    expect(history.entries[0]).toMatchObject({
      kind: 'EARLY',
      contract: { id: V1.id, label: '1.0' },
      acceptedBy: { name: 'Bruno' },
    });
    expect(history.initialRecorded).toBe(true);
  });

  it('a atualização sem contrato anexado também entra', async () => {
    prisma.releaseNoteAcceptance.findMany.mockResolvedValue([
      {
        id: 'rn-a-1',
        acceptedAt: new Date('2026-12-05T10:00:00Z'),
        userName: 'Ana',
        userEmail: 'ana@grafica.com',
        ipAddress: null,
        userAgent: null,
        contractAcceptanceId: null,
        releaseNote: {
          id: 'n-0',
          title: 'Agenda nova',
          version: '2.1',
          movesToNewVersion: false,
        },
      },
    ]);
    const history = await service.history('c-1');
    expect(history.entries).toEqual([
      expect.objectContaining({
        kind: 'UPDATE',
        contract: null,
        update: expect.objectContaining({ id: 'n-0', version: '2.1' }),
      }),
    ]);
    expect(history.initialRecorded).toBe(false);
  });

  it('o detalhado leva o navegador, o resumo do texto e o contratante', async () => {
    prisma.contractAcceptance.findMany.mockResolvedValue([acceptance({})]);
    const history = await service.history('c-1', { detailed: true });
    expect(history.entries[0]).toMatchObject({
      userAgent: 'Mozilla/5.0',
      termsSha256: 'a'.repeat(64),
      contractor: {
        type: 'PJ',
        name: 'Gráfica LTDA',
        document: '00000000000100',
      },
    });
  });

  it('a empresa que não existe é 404', async () => {
    prisma.company.findUnique.mockResolvedValue(null);
    await expect(service.history('c-x')).rejects.toThrow(NotFoundException);
  });

  it('o texto de uma versão, para ler o que foi aceito', async () => {
    prisma.contract.findUnique.mockResolvedValue({
      ...V11,
      contentUrl: '<p>1.1</p>',
    });
    expect(await service.version(V11.id)).toEqual({
      id: V11.id,
      name: V11.name,
      version: 2,
      label: '1.1',
      html: '<p>1.1</p>',
    });
    prisma.contract.findUnique.mockResolvedValue(null);
    await expect(service.version('x')).rejects.toThrow(NotFoundException);
  });
});
