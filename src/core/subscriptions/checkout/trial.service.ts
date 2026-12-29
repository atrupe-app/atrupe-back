import {
  ConflictException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from 'src/config/prisma/prisma.service';
import { SubscriptionQuoteService } from '../pricing/subscription-quote.service';
import { MAX_ADDITIONAL_USERS } from '../pricing/pricing.engine';
import { CompanySessionService } from './company-session.service';
import {
  assertCanContract,
  assertPrincipalAdmin,
  ContractingUser,
} from './contracting-steps';
import { TrialChangeDto } from '../dto/checkout.dto';

/** Os planos que se experimentam no teste gratuito. */
export const TRIAL_PLAN_TYPES = ['START', 'LITE'] as const;
export type TrialPlanType = (typeof TRIAL_PLAN_TYPES)[number];

/**
 * O teste gratuito (Maicol, 11/12/2026): durante os dias grátis, a empresa
 * pode experimentar o LITE e cadastrar mais usuários, sem cobrança. Ao fim do
 * teste, a contratação parte do plano e da quantidade de usuários do teste.
 *
 * A assinatura continua sendo a do plano Trial: o plano experimentado fica em
 * `trialPlanId` (nulo vale como o START) e os usuários a mais em
 * `additionalUsers`, que o limite de usuários já soma.
 */
@Injectable()
export class TrialService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly quoteService: SubscriptionQuoteService,
    private readonly session: CompanySessionService,
  ) {}

  /**
   * O teste da empresa ainda sem plano contratado; null para as demais. O
   * teste que já acabou continua vindo, com `ended`: a contratação parte do
   * plano e dos usuários experimentados nele.
   */
  async view(companyId: string, now: Date = new Date()) {
    const trial = await this.lastTrial(companyId, now);
    if (!trial) return null;
    const planType = await this.planTypeOf(trial.trialPlanId);
    const [includedUsers, usersInUse] = await Promise.all([
      this.includedUsers(trial.trialPlanId ?? trial.planId),
      this.activeUserCount(companyId),
    ]);
    return {
      planType,
      additionalUsers: trial.additionalUsers,
      maxAdditionalUsers: MAX_ADDITIONAL_USERS,
      includedUsers,
      usersInUse,
      endsAt: trial.nextDueDate.toISOString(),
      ended: trial.status !== 'ACTIVE' || trial.nextDueDate <= now,
    };
  }

  /** Troca o plano experimentado e/ou a quantidade de usuários a mais. */
  async change(user: ContractingUser, dto: TrialChangeDto) {
    assertCanContract(
      user,
      'Somente administradores da empresa podem alterar o teste.',
    );
    await assertPrincipalAdmin(
      this.prisma,
      user,
      'Somente o administrador principal da conta (Usuário nº 1) pode alterar o plano.',
    );

    const now = new Date();
    const trial = await this.activeTrial(user.companyId, now);
    if (!trial) {
      throw new ConflictException({
        code: 'TRIAL_NOT_ACTIVE',
        message: 'A empresa não está no período de teste.',
      });
    }

    let trialPlanId = trial.trialPlanId;
    if (dto.planType) {
      trialPlanId =
        dto.planType === 'START' ? null : await this.globalPlanId('LITE');
    }
    const additionalUsers = dto.additionalUsers ?? trial.additionalUsers;

    const included = await this.includedUsers(trialPlanId ?? trial.planId);
    if (included != null) {
      const allowed = included + additionalUsers;
      const inUse = await this.activeUserCount(user.companyId);
      if (inUse > allowed) {
        const excess = inUse - allowed;
        throw new UnprocessableEntityException({
          code: 'USERS_IN_USE',
          message: `A empresa tem ${inUse} usuários ativos e o teste passaria a permitir ${allowed}. Desative ${excess === 1 ? '1 usuário' : `${excess} usuários`} antes.`,
          usersInUse: inUse,
          allowedUsers: allowed,
        });
      }
    }

    const before = {
      planType: await this.planTypeOf(trial.trialPlanId),
      additionalUsers: trial.additionalUsers,
    };
    const after = {
      planType: await this.planTypeOf(trialPlanId),
      additionalUsers,
    };
    if (
      before.planType !== after.planType ||
      before.additionalUsers !== after.additionalUsers
    ) {
      const actor = await this.prisma.user.findUnique({
        where: { id: user.userId },
        select: { name: true },
      });
      await this.prisma.$transaction([
        this.prisma.subscription.update({
          where: { id: trial.id },
          // updatedAt fica como estava: a sessão usa a data da última
          // alteração do teste para saber se ele foi encerrado antes do prazo.
          data: { trialPlanId, additionalUsers, updatedAt: trial.updatedAt },
        }),
        this.prisma.subscriptionHistory.create({
          data: {
            subscriptionId: trial.id,
            action: 'TRIAL_CHANGED',
            description: `Teste gratuito: ${after.planType}, com ${additionalUsers} ${additionalUsers === 1 ? 'usuário a mais' : 'usuários a mais'}`,
            changes: { before, after },
            createdBy: user.userId,
            createdByName: actor?.name ?? null,
          },
        }),
      ]);
    }

    const [trialView, session] = await Promise.all([
      this.view(user.companyId, now),
      this.session.build(user.companyId, user.userId),
    ]);
    return { trial: trialView, session };
  }

  /** O teste ativo e no prazo, de empresa ainda sem plano contratado. */
  private async activeTrial(companyId: string, now: Date) {
    const trial = await this.lastTrial(companyId, now);
    if (!trial || trial.status !== 'ACTIVE' || trial.nextDueDate <= now) {
      return null;
    }
    return trial;
  }

  /** O último teste, no prazo ou não, de empresa sem plano contratado. */
  private async lastTrial(companyId: string, now: Date) {
    const ctx = await this.quoteService.getBillingContext(companyId, now);
    if (ctx.current) return null;
    return this.prisma.subscription.findFirst({
      where: { companyId, plan: { planType: 'TRIAL' } },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        planId: true,
        trialPlanId: true,
        additionalUsers: true,
        nextDueDate: true,
        status: true,
        updatedAt: true,
      },
    });
  }

  private async planTypeOf(trialPlanId: string | null): Promise<TrialPlanType> {
    if (!trialPlanId) return 'START';
    const plan = await this.prisma.plan.findUnique({
      where: { id: trialPlanId },
      select: { planType: true },
    });
    return plan?.planType === 'LITE' ? 'LITE' : 'START';
  }

  private async globalPlanId(planType: TrialPlanType): Promise<string> {
    const plan = await this.prisma.plan.findFirst({
      where: { planType, companyId: null, isActive: true },
      select: { id: true },
    });
    if (!plan) {
      throw new UnprocessableEntityException({
        code: 'PLAN_NOT_AVAILABLE',
        message: `O plano ${planType} não está disponível.`,
      });
    }
    return plan.id;
  }

  /** Usuários que o plano inclui; null quando não tem limite. */
  private async includedUsers(planId: string): Promise<number | null> {
    const limit = await this.prisma.planLimit.findFirst({
      where: { planId, isActive: true, limit: { key: 'max_users' } },
      select: { value: true },
    });
    if (!limit || limit.value === -1) return null;
    return limit.value;
  }

  /** A mesma conta do limite de usuários (PlanControlService). */
  private activeUserCount(companyId: string): Promise<number> {
    return this.prisma.employee.count({
      where: {
        companyId,
        isActive: true,
        userId: { not: null },
        user: { isActive: true },
      },
    });
  }
}
