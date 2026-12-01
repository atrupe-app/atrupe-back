import 'reflect-metadata';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { JwtAuthGuard } from 'src/core/auth/guards/jwt.guard';
import { TenantGuard } from 'src/core/auth/guards/tenant.guard';
import { PermissionsGuard } from 'src/core/auth/abac/permissions.guard';
import { HAS_PERMISSION_KEY } from 'src/core/auth/abac/has-permission.decorator';
import { SaleSeriesController } from './series.controller';

const PERMISSION = 'sales_settings:series';

describe('SaleSeriesController', () => {
  const req = { user: { companyId: 'c-1', userId: 'u-1', isAdmin: false } };
  let service: Record<string, jest.Mock>;
  let controller: SaleSeriesController;

  const permissionOf = (method: string) =>
    Reflect.getMetadata(
      HAS_PERMISSION_KEY,
      SaleSeriesController.prototype[method],
    );

  beforeEach(() => {
    service = {
      create: jest.fn(),
      findAll: jest.fn(),
      findOne: jest.fn(),
      update: jest.fn(),
      remove: jest.fn(),
      removeTrainingSerieData: jest.fn(),
    };
    controller = new SaleSeriesController(service as any);
  });

  it('a classe inteira passa pelo login e pela permissão', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, SaleSeriesController)).toEqual([
      JwtAuthGuard,
      PermissionsGuard,
      TenantGuard,
    ]);
  });

  it.each(['create', 'update', 'remove', 'purge'])(
    '%s exige editar séries, como a tela',
    (method) => {
      expect(permissionOf(method)).toEqual({
        action: 'edit',
        resource: PERMISSION,
      });
    },
  );

  it.each(['findAll', 'findOne'])(
    '%s fica sem permissão: o orçamento lista as séries',
    (method) => {
      expect(permissionOf(method)).toBeUndefined();
    },
  );

  it('toda rota por id usa a empresa da sessão', async () => {
    await controller.findOne(req, 's-1');
    await controller.update('s-1', { description: 'x' } as any, req);
    await controller.remove(req, 's-1');
    await controller.purge(req, 's-1');

    expect(service.findOne).toHaveBeenCalledWith('s-1', 'c-1');
    expect(service.update).toHaveBeenCalledWith(
      's-1',
      'c-1',
      { description: 'x' },
      false,
    );
    expect(service.remove).toHaveBeenCalledWith('s-1', 'c-1');
    expect(service.removeTrainingSerieData).toHaveBeenCalledWith('s-1', 'c-1');
  });
});

/**
 * As rotas por id da série não conferiam a empresa: uma conta lia, alterava,
 * inativava ou apagava os documentos da série de outra conta. O que a série
 * define (nomenclatura, validade, textos) sai na proposta que a outra conta
 * envia ao cliente.
 */
describe('SaleSeriesController: isolamento por empresa', () => {
  const rotasPorId = ['findOne', 'update', 'remove', 'purge'] as const;

  const contexto = (handler: unknown, companyId: string) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          user: { companyId, userId: 'usuario-1' },
          params: { id: 'serie-1' },
        }),
      }),
      getHandler: () => handler,
    }) as unknown as ExecutionContext;

  it('passa pelo TenantGuard depois do login', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, SaleSeriesController)).toEqual([
      JwtAuthGuard,
      PermissionsGuard,
      TenantGuard,
    ]);
  });

  it('o modelo do @TenantResource existe no Prisma (senão o guard recusa a rota)', () => {
    const delegates = Object.values(Prisma.ModelName).map(
      (modelo) => modelo[0].toLowerCase() + modelo.slice(1),
    );

    expect(delegates).toContain('saleSeries');
  });

  describe.each(rotasPorId)('%s', (rota) => {
    let guard: TenantGuard;

    beforeEach(() => {
      const prisma = {
        saleSeries: {
          findUnique: jest.fn().mockResolvedValue({ companyId: 'empresa-b' }),
        },
      };
      guard = new TenantGuard(new Reflector(), prisma as any);
    });

    it('recusa a série de outra empresa', async () => {
      const handler = SaleSeriesController.prototype[rota];

      await expect(
        guard.canActivate(contexto(handler, 'empresa-a')),
      ).rejects.toThrow(ForbiddenException);
    });

    it('deixa passar a série da própria empresa', async () => {
      const handler = SaleSeriesController.prototype[rota];

      await expect(
        guard.canActivate(contexto(handler, 'empresa-b')),
      ).resolves.toBe(true);
    });
  });
});
