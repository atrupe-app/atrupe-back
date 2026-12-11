import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from 'nestjs-prisma';
import { PlanControlService } from '../../plan/plan-control.service';

export type CashFrontUsage = {
  /** O plano inclui a frente de caixa */
  available: boolean;
  /** A empresa ligou a frente de caixa */
  enabled: boolean;
};

/**
 * Usar a frente de caixa (Maicol, 11/12/2026): ela vem desligada e a empresa
 * liga em Configurações › Financeiro › Frente de caixa. Desligada, a API tira
 * o recurso `pdv_screen` da sessão (plan-control, BUSINESS_LINE_FEATURES), e
 * o menu, as telas e as rotas a escondem.
 */
@Injectable()
export class PdvUsageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly planControl: PlanControlService,
  ) {}

  async get(companyId: string): Promise<CashFrontUsage> {
    const info = await this.planControl.getCompanyPlanInfo(companyId);
    const enabled = !!info?.features?.pdv_screen;
    const available = enabled || !!info?.turnedOff?.includes('pdv_screen');
    return { available, enabled };
  }

  async set(companyId: string, enabled: boolean): Promise<CashFrontUsage> {
    const { available } = await this.get(companyId);
    if (!available) {
      throw new ForbiddenException({
        code: 'FEATURE_NOT_AVAILABLE',
        message: 'O plano da empresa não inclui a frente de caixa',
      });
    }
    await this.prisma.company.update({
      where: { id: companyId },
      data: { usesCashFront: enabled },
    });
    return { available, enabled };
  }
}
