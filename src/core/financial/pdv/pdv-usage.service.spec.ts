import { ForbiddenException } from '@nestjs/common';
import { PdvUsageService } from './pdv-usage.service';

describe('PdvUsageService (usar a frente de caixa, 11/12/2026)', () => {
  const build = (info: unknown) => {
    const prisma = { company: { update: jest.fn().mockResolvedValue({}) } };
    const planControl = {
      getCompanyPlanInfo: jest.fn().mockResolvedValue(info),
    };
    const service = new PdvUsageService(prisma as any, planControl as any);
    return { service, prisma };
  };

  it('o plano tem e a empresa não ligou: disponível e desligada', async () => {
    const { service } = build({ features: {}, turnedOff: ['pdv_screen'] });
    await expect(service.get('c1')).resolves.toEqual({
      available: true,
      enabled: false,
    });
  });

  it('ligada: disponível e ligada', async () => {
    const { service } = build({ features: { pdv_screen: true } });
    await expect(service.get('c1')).resolves.toEqual({
      available: true,
      enabled: true,
    });
  });

  it('liga e desliga na empresa', async () => {
    const { service, prisma } = build({
      features: {},
      turnedOff: ['pdv_screen'],
    });
    await expect(service.set('c1', true)).resolves.toEqual({
      available: true,
      enabled: true,
    });
    expect(prisma.company.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { usesCashFront: true },
    });
  });

  it('sem a frente de caixa no plano, não liga', async () => {
    const { service, prisma } = build({ features: {}, turnedOff: [] });
    await expect(service.set('c1', true)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(prisma.company.update).not.toHaveBeenCalled();
  });
});
