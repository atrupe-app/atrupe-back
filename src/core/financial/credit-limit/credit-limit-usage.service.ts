import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from 'nestjs-prisma';
import { PlanControlService } from '../../plan/plan-control.service';

export type CreditLimitUsage = {
  /** O plano inclui a conferência do limite */
  available: boolean;
  /** A empresa ligou o limite de crédito */
  enabled: boolean;
};

/**
 * Usar o limite de crédito (Maicol, 22/12/2026): vem desligado na empresa
 * nova, para não travar venda no começo, e a empresa liga em Configurações ›
 * Financeiro › Limite de crédito. Desligado, a API tira o recurso
 * `credit_limit_enforcement` da sessão (plan-control, BUSINESS_LINE_FEATURES):
 * nenhuma venda é barrada nem segurada pelo limite, pelas formas de pagamento
 * do cliente nem pelo pagamento antecipado (a mesma conferência, como no
 * START). O cliente bloqueado continua barrando sempre.
 */
@Injectable()
export class CreditLimitUsageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly planControl: PlanControlService,
  ) {}

  async get(companyId: string): Promise<CreditLimitUsage> {
    const info = await this.planControl.getCompanyPlanInfo(companyId);
    const enabled = !!info?.features?.credit_limit_enforcement;
    const available =
      enabled || !!info?.turnedOff?.includes('credit_limit_enforcement');
    return { available, enabled };
  }

  async set(companyId: string, enabled: boolean): Promise<CreditLimitUsage> {
    const { available } = await this.get(companyId);
    if (!available) {
      throw new ForbiddenException({
        code: 'FEATURE_NOT_AVAILABLE',
        message: 'O plano da empresa não inclui o limite de crédito',
      });
    }
    await this.prisma.company.update({
      where: { id: companyId },
      data: { usesCreditLimit: enabled },
    });
    return { available, enabled };
  }
}
