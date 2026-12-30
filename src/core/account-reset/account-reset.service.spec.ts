import {
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import * as argon2 from 'argon2';
import { RESET_STEPS, delegateOf } from './account-reset.plan';
import { AccountResetService } from './account-reset.service';

jest.mock('argon2', () => ({ verify: jest.fn() }));

/** Um Prisma de mentira: cada delegate conta o que o teste mandar. */
function fakePrisma(countByModel: Record<string, number> = {}) {
  const delegates: Record<string, any> = {};
  for (const step of RESET_STEPS) {
    delegates[delegateOf(step.model)] = {
      count: jest.fn().mockResolvedValue(countByModel[step.model] ?? 0),
    };
  }
  return {
    ...delegates,
    employee: {
      count: jest
        .fn()
        .mockImplementation(({ where }) =>
          Promise.resolve(where.userId ? 3 : 4),
        ),
      findFirst: jest.fn(),
    },
    digitalCertificate: { count: jest.fn().mockResolvedValue(1) },
    subscription: {
      findFirst: jest.fn().mockResolvedValue({
        status: 'ACTIVE',
        value: 217,
        cycle: 'MONTHLY',
        plan: { name: 'Atrupe Start' },
      }),
    },
    company: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'company-1',
        name: 'Empresa Modelo Ltda',
        cnpj: '11111111000111',
        ownerUserId: 'owner-1',
      }),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'admin-1',
        name: 'Superadmin',
        password: 'hash',
      }),
    },
    companyDataReset: {
      updateMany: jest.fn().mockResolvedValue({ count: 2 }),
      findUnique: jest.fn(),
    },
    $transaction: jest.fn(),
  } as any;
}

describe('AccountResetService', () => {
  const companyService = { createDefaultItems: jest.fn() } as any;

  beforeEach(() => jest.clearAllMocks());

  describe('prévia', () => {
    it('conta o que sai por grupo; notas e configurações só entram se escolhidas', async () => {
      const prisma = fakePrisma({
        Quotation: 57,
        Order: 21,
        Client: 35,
        Product: 35,
        Receivable: 27,
        Payable: 21,
        PaymentCondition: 5,
        Nfe: 2,
      });
      const service = new AccountResetService(prisma, companyService);

      const preview = await service.preview('company-1', {
        includeFiscalDocuments: false,
        restoreDefaults: false,
        keepClientsAndProducts: false,
        keepSuppliers: false,
        restartNumbering: false,
      });

      const group = (name: string) =>
        preview.groups.find((g) => g.group === name)!;
      expect(group('documents')).toMatchObject({ included: true, total: 78 });
      expect(group('fiscal')).toMatchObject({
        optional: true,
        included: false,
        total: 2,
      });
      expect(group('settings')).toMatchObject({
        optional: true,
        included: false,
        total: 5,
      });
      // Notas (2) e condições (5) ficam fora do total sem as opções.
      expect(preview.totalToDelete).toBe(57 + 21 + 35 + 35 + 27 + 21);
      expect(preview.kept).toEqual({
        registries: [],
        users: 3,
        employees: 4,
        digitalCertificates: 1,
        subscription: {
          plan: 'Atrupe Start',
          status: 'ACTIVE',
          value: 217,
          cycle: 'MONTHLY',
        },
      });
    });

    it('com as opções, notas e configurações entram no total', async () => {
      const prisma = fakePrisma({ Quotation: 1, Nfe: 2, PaymentCondition: 5 });
      const service = new AccountResetService(prisma, companyService);

      const preview = await service.preview('company-1', {
        includeFiscalDocuments: true,
        restoreDefaults: true,
        keepClientsAndProducts: false,
        keepSuppliers: false,
        restartNumbering: false,
      });

      expect(preview.totalToDelete).toBe(1 + 2 + 5);
    });

    it('mantendo clientes e produtos, eles saem da conta e aparecem no que fica', async () => {
      const prisma = fakePrisma({
        Quotation: 12,
        Client: 30,
        Supplier: 5,
        Product: 20,
        ProductItem: 40,
        Material: 4,
        Asset: 2,
      });
      const service = new AccountResetService(prisma, companyService);

      const preview = await service.preview('company-1', {
        includeFiscalDocuments: false,
        restoreDefaults: false,
        keepClientsAndProducts: true,
        keepSuppliers: false,
        restartNumbering: false,
      });

      expect(
        preview.groups.find((g) => g.group === 'registries'),
      ).toMatchObject({
        included: true,
        total: 5,
        items: [{ label: 'Fornecedores', count: 5 }],
      });
      expect(preview.totalToDelete).toBe(12 + 5);
      expect(preview.kept.registries).toEqual([
        { label: 'Clientes', count: 30 },
        { label: 'Produtos', count: 20 },
        { label: 'Processos', count: 0 },
        { label: 'Materiais', count: 4 },
        { label: 'Patrimônio', count: 2 },
      ]);
    });

    it('manter clientes e produtos e voltar ao padrão não combinam', async () => {
      const prisma = fakePrisma();
      const service = new AccountResetService(prisma, companyService);

      await expect(
        service.preview('company-1', {
          includeFiscalDocuments: false,
          restoreDefaults: true,
          keepClientsAndProducts: true,
          keepSuppliers: false,
          restartNumbering: false,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('mantendo também os fornecedores, nenhum cadastro entra na conta', async () => {
      const prisma = fakePrisma({ Quotation: 12, Client: 30, Supplier: 5 });
      const service = new AccountResetService(prisma, companyService);

      const preview = await service.preview('company-1', {
        includeFiscalDocuments: false,
        restoreDefaults: false,
        keepClientsAndProducts: true,
        keepSuppliers: true,
        restartNumbering: true,
      });

      expect(
        preview.groups.find((g) => g.group === 'registries'),
      ).toMatchObject({ included: false });
      expect(preview.totalToDelete).toBe(12);
      expect(preview.kept.registries).toEqual(
        expect.arrayContaining([
          { label: 'Clientes', count: 30 },
          { label: 'Fornecedores', count: 5 },
        ]),
      );
    });

    it('os fornecedores só ficam com os clientes e os produtos', async () => {
      const service = new AccountResetService(fakePrisma(), companyService);

      await expect(
        service.preview('company-1', {
          includeFiscalDocuments: false,
          restoreDefaults: false,
          keepClientsAndProducts: false,
          keepSuppliers: true,
          restartNumbering: false,
        }),
      ).rejects.toThrow('Os fornecedores só ficam junto');
    });
  });

  describe('confirmação', () => {
    it('senha errada não chega a apagar', async () => {
      const prisma = fakePrisma();
      (argon2.verify as jest.Mock).mockResolvedValue(false);
      const service = new AccountResetService(prisma, companyService);

      await expect(
        service.reset(
          'company-1',
          { password: 'x', confirmation: 'Empresa Modelo Ltda' },
          'admin-1',
        ),
      ).rejects.toThrow(UnauthorizedException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('nome diferente do da empresa não chega a apagar', async () => {
      const prisma = fakePrisma();
      (argon2.verify as jest.Mock).mockResolvedValue(true);
      const service = new AccountResetService(prisma, companyService);

      await expect(
        service.reset(
          'company-1',
          { password: 'x', confirmation: 'Empresa' },
          'admin-1',
        ),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('as duas opções que não combinam não chegam a apagar', async () => {
      const prisma = fakePrisma();
      (argon2.verify as jest.Mock).mockResolvedValue(true);
      const service = new AccountResetService(prisma, companyService);

      await expect(
        service.reset(
          'company-1',
          {
            password: 'x',
            confirmation: 'Empresa Modelo Ltda',
            restoreDefaults: true,
            keepClientsAndProducts: true,
          },
          'admin-1',
        ),
      ).rejects.toThrow('Desmarque uma das duas opções');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  it('descarta as cópias vencidas, e só elas', async () => {
    const prisma = fakePrisma();
    const service = new AccountResetService(prisma, companyService);
    const now = new Date('2026-11-20T12:00:00Z');

    await expect(service.purgeExpiredBackups(now)).resolves.toBe(2);
    expect(prisma.companyDataReset.updateMany).toHaveBeenCalledWith({
      where: { backupExpiresAt: { lt: now }, backup: { not: null } },
      data: { backup: null },
    });
  });

  it('cópia descartada não é baixada', async () => {
    const prisma = fakePrisma();
    prisma.companyDataReset.findUnique.mockResolvedValue({
      backup: null,
      companyId: 'company-1',
      createdAt: new Date(),
    });
    const service = new AccountResetService(prisma, companyService);

    await expect(service.backupFile('reset-1')).rejects.toThrow(
      NotFoundException,
    );
  });
});
