import { ForbiddenException } from '@nestjs/common';
import {
  CREATE_FOR_OTHER_SELLER,
  NOT_A_SELLER,
  OTHER_SELLER,
  OTHER_SELLER_MESSAGE,
} from './other-seller';
import { QuotationController } from './quotation.controller';

/**
 * Quem não acessa as vendas dos outros vendedores (15/12/2026): a criação no
 * nome de outro vendedor é recusada na hora, e a recusa diz o que falta. Antes
 * o orçamento era criado e a tela seguinte quebrava ao abrir.
 */
describe('Orçamento: criar e abrir no nome de outro vendedor', () => {
  const service = { create: jest.fn().mockResolvedValue({ id: 'q-1' }) };
  const prisma = {
    quotation: { findUnique: jest.fn() },
    employee: { findFirst: jest.fn() },
  };
  const abac = { canAccessOtherSellers: jest.fn() };
  const controller = new QuotationController(
    service as any,
    abac as any,
    prisma as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );
  const req = (user = {}) => ({
    user: {
      userId: 'u-rafael',
      companyId: 'empresa-a',
      isAdmin: false,
      role: 'cargo-1',
      employeeId: 'e-rafael',
      ...user,
    },
  });
  const body = async (promise: Promise<unknown>) => {
    const error = await promise.then(
      () => undefined,
      (e) => e,
    );
    expect(error).toBeInstanceOf(ForbiddenException);
    return (error as ForbiddenException).getResponse() as Record<string, any>;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    abac.canAccessOtherSellers.mockResolvedValue(false);
    prisma.employee.findFirst.mockResolvedValue(null);
  });

  it('quem não está no perfil de vendedor recebe esse motivo ao criar', async () => {
    const refusal = await body(
      controller.create({ sellerId: 'e-joao' } as any, req()),
    );
    expect(refusal.code).toBe(OTHER_SELLER);
    expect(refusal.message).toBe(NOT_A_SELLER);
    expect(refusal.message).toContain('Perfil de vendedor');
    expect(service.create).not.toHaveBeenCalled();
  });

  it('o vendedor que escolhe outro vendedor recebe a permissão que falta', async () => {
    prisma.employee.findFirst.mockResolvedValue({ id: 'e-rafael' });
    const refusal = await body(
      controller.create({ sellerId: 'e-joao' } as any, req()),
    );
    expect(refusal.message).toBe(CREATE_FOR_OTHER_SELLER);
    expect(refusal.message).toContain(
      '"Vendas › Vendas de outros Vendedores" (Edita)',
    );
  });

  it('cria no próprio nome, com a permissão, e o administrador', async () => {
    await controller.create({ sellerId: 'e-rafael' } as any, req());
    abac.canAccessOtherSellers.mockResolvedValue(true);
    await controller.create({ sellerId: 'e-joao' } as any, req());
    abac.canAccessOtherSellers.mockResolvedValue(false);
    await controller.create(
      { sellerId: 'e-joao' } as any,
      req({ isAdmin: true }),
    );
    expect(service.create).toHaveBeenCalledTimes(3);
  });

  it('abrir o orçamento de outro vendedor diz a permissão de visualizar', async () => {
    prisma.quotation.findUnique.mockResolvedValue({
      companyId: 'empresa-a',
      sellerId: 'e-joao',
    });
    const refusal = await body(
      (controller as any).validateOwnership('q-1', req().user, 'view'),
    );
    expect(refusal.code).toBe(OTHER_SELLER);
    expect(refusal.message).toBe(OTHER_SELLER_MESSAGE.view);
    expect(refusal.message).toContain('(Visualiza)');
  });
});
