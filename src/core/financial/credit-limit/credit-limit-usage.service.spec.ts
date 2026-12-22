import { ForbiddenException } from '@nestjs/common';
import { CreditLimitUsageService } from './credit-limit-usage.service';

describe('CreditLimitUsageService (usar o limite de crédito, 22/12/2026)', () => {
  const build = (info: unknown) => {
    const prisma = { company: { update: jest.fn().mockResolvedValue({}) } };
    const planControl = {
      getCompanyPlanInfo: jest.fn().mockResolvedValue(info),
    };
    const service = new CreditLimitUsageService(
      prisma as any,
      planControl as any,
    );
    return { service, prisma };
  };

  it('o plano tem e a empresa não ligou: disponível e desligado', async () => {
    const { service } = build({
      features: {},
      turnedOff: ['credit_limit_enforcement'],
    });
    await expect(service.get('c1')).resolves.toEqual({
      available: true,
      enabled: false,
    });
  });

  it('ligado: disponível e ligado', async () => {
    const { service } = build({ features: { credit_limit_enforcement: true } });
    await expect(service.get('c1')).resolves.toEqual({
      available: true,
      enabled: true,
    });
  });

  it('liga e desliga na empresa', async () => {
    const { service, prisma } = build({
      features: {},
      turnedOff: ['credit_limit_enforcement'],
    });
    await expect(service.set('c1', true)).resolves.toEqual({
      available: true,
      enabled: true,
    });
    expect(prisma.company.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { usesCreditLimit: true },
    });
  });

  it('sem o limite de crédito no plano, não liga', async () => {
    const { service, prisma } = build({ features: {}, turnedOff: [] });
    await expect(service.set('c1', true)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(prisma.company.update).not.toHaveBeenCalled();
  });
});
