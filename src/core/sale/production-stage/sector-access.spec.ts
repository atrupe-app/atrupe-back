import { ProductionStageService } from './production-stage.service';

/**
 * Quem vê cada setor na lista de trabalhos (gerenciador simplificado do
 * LITE, 26/12/2026). null = todos.
 */
describe('ProductionStageService: acesso por setor', () => {
  const build = (over: {
    roleAdmin?: boolean;
    profile?: 'MANAGER' | 'OPERATOR' | null;
    mine?: string[];
    closed?: string[];
  }) => {
    const prisma = {
      role: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ isAdmin: over.roleAdmin ?? false }),
      },
      employee: {
        findFirst: jest.fn().mockResolvedValue({
          productionProfile: over.profile ? { role: over.profile } : null,
          sectorAccesses: (over.mine ?? []).map((sectorId) => ({ sectorId })),
        }),
      },
      sectorAccess: {
        findMany: jest
          .fn()
          .mockResolvedValue(
            (over.closed ?? []).map((sectorId) => ({ sectorId })),
          ),
      },
      companySector: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'cnc' }, { id: 'imp' }, { id: 'prod' }]),
      },
    };
    return new ProductionStageService(prisma as never);
  };
  const viewer = { companyId: 'c-1', userId: 'u-1', role: 'r-1' };

  it('o administrador vê todos, pelo usuário ou pelo cargo', async () => {
    expect(
      await build({ closed: ['cnc'] }).allowedSectors({
        ...viewer,
        isAdmin: true,
      }),
    ).toBeNull();
    expect(
      await build({ closed: ['cnc'], roleAdmin: true }).allowedSectors(viewer),
    ).toBeNull();
  });

  it('o gerente de produção vê todos', async () => {
    expect(
      await build({ closed: ['cnc'], profile: 'MANAGER' }).allowedSectors(
        viewer,
      ),
    ).toBeNull();
  });

  it('sem ninguém marcado em setor nenhum, todos veem tudo', async () => {
    expect(await build({}).allowedSectors(viewer)).toBeNull();
  });

  it('o setor com gente marcada some para quem não está nele; os outros seguem abertos', async () => {
    expect(await build({ closed: ['cnc'] }).allowedSectors(viewer)).toEqual([
      'imp',
      'prod',
    ]);
  });

  it('quem está marcado no setor vê esse e os abertos', async () => {
    expect(
      await build({
        closed: ['cnc', 'imp'],
        mine: ['cnc'],
        profile: 'OPERATOR',
      }).allowedSectors(viewer),
    ).toEqual(['cnc', 'prod']);
  });
});
