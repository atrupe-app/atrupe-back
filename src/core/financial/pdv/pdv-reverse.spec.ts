import { ForbiddenException } from '@nestjs/common';
import { PdvService } from './pdv.service';

jest.mock('../../production/production-follow', () => ({
  ...jest.requireActual('../../production/production-follow'),
  cancelProjectOfQuotationInTx: jest.fn(),
}));

/**
 * Cancelar a venda paga na frente de caixa (FC-13, D3, 03/12/2026): quem
 * opera cancela a venda recebida no próprio caixa aberto; recebida em outro
 * caixa, só com "Cancelar venda paga"; recebida num caixa já fechado, só o
 * administrador. O cancelamento grava quem e quando.
 */
describe('PdvService.reverse', () => {
  const actor = { id: 'u1', name: 'Caixa' } as any;
  const mySession = {
    id: 'caixa-aberto',
    openedAt: new Date(),
    openingBalance: 0,
    movements: [],
  };

  const pix = {
    method: 'PIX',
    paymentConditionId: 'pix',
    bankAccountId: 'conta',
    amount: 1000,
  };

  function setup({
    elsewhere = 0,
    closed = 0,
    parts = [pix] as Record<string, unknown>[],
    compensated = 0,
  }: {
    elsewhere?: number;
    closed?: number;
    parts?: Record<string, unknown>[];
    compensated?: number;
  } = {}) {
    const tx = {
      cashSessionMovement: {
        create: jest.fn().mockResolvedValue({ id: 'estorno-1' }),
      },
      receivable: { findMany: jest.fn().mockResolvedValue([]) },
      receivableInstallment: { updateMany: jest.fn() },
      deliverySchedule: { updateMany: jest.fn() },
      order: { updateMany: jest.fn(), findUnique: jest.fn() },
      pendingSale: { update: jest.fn() },
      orderHistory: { create: jest.fn() },
    };
    const prisma = {
      pendingSale: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'venda-1',
          quotationId: 'orc-1',
          total: 1000,
          paid: 1000,
          cancelled: false,
          parts,
          quotation: { quotationNumber: 7, series: { code: 'T' } },
        }),
      },
      cashSession: { findFirst: jest.fn().mockResolvedValue(mySession) },
      cashSessionMovement: {
        // Primeiro o caixa fechado, depois o outro caixa
        count: jest
          .fn()
          .mockResolvedValueOnce(closed)
          .mockResolvedValueOnce(elsewhere),
      },
      receivableInstallment: {
        count: jest.fn().mockResolvedValue(compensated),
      },
      $transaction: jest.fn(async (fn) => fn(tx)),
    };
    const service = new PdvService(
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    return { service, prisma, tx };
  }

  const operator = { userId: 'u1', companyId: 'empresa-a' } as any;
  const admin = { ...operator, isAdmin: true };

  it('recebida no próprio caixa aberto, quem opera cancela sem a permissão', async () => {
    const { service, tx } = setup();
    await expect(
      service.reverse(operator, 'venda-1', 'Cliente desistiu', actor),
    ).resolves.toMatchObject({ reversal: { id: 'estorno-1' } });
    expect(tx.pendingSale.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          cancelled: true,
          cancelledById: 'u1',
          cancelledByName: 'Caixa',
          cancelReason: 'Cliente desistiu',
        }),
      }),
    );
  });

  it('recebida em outro caixa, sem a permissão é 403', async () => {
    const { service, tx } = setup({ elsewhere: 1 });
    await expect(
      service.reverse(operator, 'venda-1', 'Cliente desistiu', actor),
    ).rejects.toThrow(ForbiddenException);
    expect(tx.pendingSale.update).not.toHaveBeenCalled();
  });

  it('recebida em outro caixa, com "Cancelar venda paga" cancela', async () => {
    const { service, prisma, tx } = setup({ elsewhere: 1 });
    await service.reverse(operator, 'venda-1', 'Cliente desistiu', actor, true);
    // Com a permissão, nem pergunta onde foi recebida
    expect(prisma.cashSessionMovement.count).toHaveBeenCalledTimes(1);
    expect(tx.pendingSale.update).toHaveBeenCalled();
  });

  it('recebida num caixa já fechado, só o administrador', async () => {
    const semPermissao = setup({ closed: 1 });
    await expect(
      semPermissao.service.reverse(
        operator,
        'venda-1',
        'Cliente desistiu',
        actor,
        true,
      ),
    ).rejects.toThrow('caixa já fechado');

    const comoAdmin = setup({ closed: 1 });
    await expect(
      comoAdmin.service.reverse(admin, 'venda-1', 'Cliente desistiu', actor),
    ).resolves.toBeDefined();
  });

  it('o cancelamento exige justificativa', async () => {
    const { service } = setup();
    await expect(
      service.reverse(operator, 'venda-1', '  ', actor),
    ).rejects.toThrow('justificativa');
  });

  // 02/01/2027: o cartão parcelado fica em parcelas provisionadas, fora do
  // movimento do fechamento
  describe('cartão parcelado', () => {
    const parcelado = {
      method: 'CARD',
      paymentConditionId: 'credito',
      bankAccountId: 'banco',
      amount: 600,
      installments: 3,
      provisioned: true,
    };
    const aVista = {
      method: 'CARD',
      paymentConditionId: 'credito',
      bankAccountId: 'banco',
      amount: 400,
    };

    it('o estorno dele fica à parte do cartão à vista, com a marca', async () => {
      const { service, tx, prisma } = setup({ parts: [parcelado, aVista] });
      await service.reverse(operator, 'venda-1', 'Cliente desistiu', actor);
      expect(tx.cashSessionMovement.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          kind: 'REVERSAL',
          parts: [parcelado, aVista],
        }),
      });
      // Nenhuma parcela compensada: pode cancelar
      expect(prisma.receivableInstallment.count).toHaveBeenCalledWith({
        where: {
          receivable: { quotationId: 'orc-1', status: { not: 'CANCELED' } },
          status: 'PAID',
          transactionId: { not: null },
        },
      });
    });

    it('com parcela já compensada na conta, pede para desfazer a baixa antes', async () => {
      const { service, tx } = setup({ parts: [parcelado], compensated: 1 });
      await expect(
        service.reverse(operator, 'venda-1', 'Cliente desistiu', actor),
      ).rejects.toThrow(
        'Esta venda tem parcela do cartão já compensada na conta: desfaça a baixa dela em Contas a receber antes de cancelar a venda',
      );
      expect(tx.cashSessionMovement.create).not.toHaveBeenCalled();
      expect(tx.pendingSale.update).not.toHaveBeenCalled();
    });

    it('sem cartão parcelado, nem consulta as parcelas', async () => {
      const { service, prisma } = setup();
      await service.reverse(operator, 'venda-1', 'Cliente desistiu', actor);
      expect(prisma.receivableInstallment.count).not.toHaveBeenCalled();
    });
  });
});
