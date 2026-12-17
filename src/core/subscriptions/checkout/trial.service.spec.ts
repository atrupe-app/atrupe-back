import { ConflictException, ForbiddenException } from '@nestjs/common';
import { TrialService } from './trial.service';

const NOW_PLUS = (days: number) => new Date(Date.now() + days * 86_400_000);

function setup(
  overrides: {
    current?: unknown;
    trial?: Record<string, unknown> | null;
    ownerUserId?: string | null;
    usersInUse?: number;
    limits?: Record<string, number>;
  } = {},
) {
  const trial =
    overrides.trial === undefined
      ? {
          id: 'sub-trial',
          planId: 'plan-TRIAL',
          trialPlanId: null,
          additionalUsers: 0,
          nextDueDate: NOW_PLUS(5),
          status: 'ACTIVE',
          updatedAt: new Date('2026-12-10T10:00:00Z'),
        }
      : overrides.trial;
  const limits = overrides.limits ?? { 'plan-TRIAL': 2, 'plan-LITE': 3 };
  const prisma: any = {
    company: {
      findUnique: jest.fn().mockResolvedValue({
        ownerUserId:
          overrides.ownerUserId === undefined
            ? 'user-1'
            : overrides.ownerUserId,
      }),
    },
    subscription: {
      findFirst: jest.fn().mockResolvedValue(trial),
      update: jest.fn().mockReturnValue('update'),
    },
    subscriptionHistory: { create: jest.fn().mockReturnValue('history') },
    plan: {
      findFirst: jest.fn().mockResolvedValue({ id: 'plan-LITE' }),
      findUnique: jest.fn(({ where }) =>
        Promise.resolve({
          planType: where.id === 'plan-LITE' ? 'LITE' : 'TRIAL',
        }),
      ),
    },
    planLimit: {
      findFirst: jest.fn(({ where }) =>
        Promise.resolve(
          where.planId in limits ? { value: limits[where.planId] } : null,
        ),
      ),
    },
    employee: {
      count: jest.fn().mockResolvedValue(overrides.usersInUse ?? 1),
    },
    user: { findUnique: jest.fn().mockResolvedValue({ name: 'Ana' }) },
    $transaction: jest.fn().mockResolvedValue([]),
  };
  const quoteService: any = {
    getBillingContext: jest
      .fn()
      .mockResolvedValue({ current: overrides.current ?? null }),
  };
  const session: any = { build: jest.fn().mockResolvedValue({ plan: {} }) };
  const service = new TrialService(prisma, quoteService, session);
  return { service, prisma, session };
}

const admin = { userId: 'user-1', companyId: 'company-1', isAdmin: true };

describe('TrialService', () => {
  it('mostra o teste em curso como START quando nada foi escolhido', async () => {
    const { service } = setup();
    await expect(service.view('company-1')).resolves.toMatchObject({
      planType: 'START',
      additionalUsers: 0,
      includedUsers: 2,
      usersInUse: 1,
    });
  });

  it('não há teste para quem já tem plano contratado', async () => {
    const { service } = setup({ current: { id: 'sub-paid' } });
    await expect(service.view('company-1')).resolves.toBeNull();
  });

  it('passa o teste para o LITE e grava no histórico, sem mexer em updatedAt', async () => {
    const { service, prisma, session } = setup();
    await service.change(admin, { planType: 'LITE' });
    expect(prisma.subscription.update).toHaveBeenCalledWith({
      where: { id: 'sub-trial' },
      data: {
        trialPlanId: 'plan-LITE',
        additionalUsers: 0,
        updatedAt: new Date('2026-12-10T10:00:00Z'),
      },
    });
    expect(prisma.subscriptionHistory.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'TRIAL_CHANGED',
        changes: {
          before: { planType: 'START', additionalUsers: 0 },
          after: { planType: 'LITE', additionalUsers: 0 },
        },
      }),
    });
    expect(session.build).toHaveBeenCalledWith('company-1', 'user-1');
  });

  it('volta do LITE para o START', async () => {
    const { service, prisma } = setup({
      trial: {
        id: 'sub-trial',
        planId: 'plan-TRIAL',
        trialPlanId: 'plan-LITE',
        additionalUsers: 1,
        nextDueDate: NOW_PLUS(3),
        status: 'ACTIVE',
        updatedAt: null,
      },
    });
    await service.change(admin, { planType: 'START' });
    expect(prisma.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          trialPlanId: null,
          additionalUsers: 1,
        }),
      }),
    );
  });

  it('inclui usuários no teste', async () => {
    const { service, prisma } = setup();
    await service.change(admin, { additionalUsers: 3 });
    expect(prisma.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          trialPlanId: null,
          additionalUsers: 3,
        }),
      }),
    );
  });

  it('não reduz abaixo dos usuários ativos', async () => {
    const { service, prisma } = setup({
      usersInUse: 4,
      trial: {
        id: 'sub-trial',
        planId: 'plan-TRIAL',
        trialPlanId: null,
        additionalUsers: 2,
        nextDueDate: NOW_PLUS(3),
        status: 'ACTIVE',
        updatedAt: null,
      },
    });
    await expect(
      service.change(admin, { additionalUsers: 1 }),
    ).rejects.toMatchObject({ response: { code: 'USERS_IN_USE' } });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('sem mudança, não grava nada', async () => {
    const { service, prisma } = setup();
    await service.change(admin, { planType: 'START', additionalUsers: 0 });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('o teste que acabou ainda diz o plano e os usuários, para a contratação', async () => {
    const { service } = setup({
      trial: {
        id: 'sub-trial',
        planId: 'plan-TRIAL',
        trialPlanId: 'plan-LITE',
        additionalUsers: 2,
        nextDueDate: NOW_PLUS(-1),
        status: 'ACTIVE',
        updatedAt: new Date('2026-12-10T10:00:00Z'),
      },
    });
    await expect(service.view('company-1')).resolves.toMatchObject({
      planType: 'LITE',
      additionalUsers: 2,
      ended: true,
    });
  });

  it('o teste em curso não vem como encerrado', async () => {
    const { service } = setup();
    await expect(service.view('company-1')).resolves.toMatchObject({
      ended: false,
    });
  });

  it('o teste que acabou não pode mais ser alterado', async () => {
    const { service, prisma } = setup({
      trial: {
        id: 'sub-trial',
        planId: 'plan-TRIAL',
        trialPlanId: null,
        additionalUsers: 0,
        nextDueDate: NOW_PLUS(-1),
        status: 'ACTIVE',
        updatedAt: new Date('2026-12-10T10:00:00Z'),
      },
    });
    await expect(service.change(admin, { planType: 'LITE' })).rejects.toThrow(
      ConflictException,
    );
    expect(prisma.subscription.update).not.toHaveBeenCalled();
  });

  it('fora do teste, recusa', async () => {
    const { service } = setup({ trial: null });
    await expect(service.change(admin, { planType: 'LITE' })).rejects.toThrow(
      ConflictException,
    );
  });

  it('só o administrador principal altera o teste', async () => {
    const { service } = setup({ ownerUserId: 'user-2' });
    await expect(service.change(admin, { planType: 'LITE' })).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('quem não é administrador não altera o teste', async () => {
    const { service } = setup();
    await expect(
      service.change({ ...admin, isAdmin: false }, { planType: 'LITE' }),
    ).rejects.toThrow(ForbiddenException);
  });
});
