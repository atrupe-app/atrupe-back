import { SalariesService } from './salaries.service';

describe('SalariesService.findAll', () => {
  const comSetorECargo = {
    id: 'emp-1',
    name: 'Ana',
    avatarUrl: null,
    sector: { id: 'setor-1', name: 'Produção' },
    role: { id: 'cargo-1', name: 'Impressor' },
    PayrollSetup: [
      { id: 'p-2', name: 'Vale transporte', amount: 200 },
      { id: 'p-1', name: 'Salário base', amount: 2500 },
    ],
  };
  const semSetorNemCargo = {
    id: 'emp-2',
    name: 'Bruno',
    avatarUrl: null,
    sector: null,
    role: null,
    PayrollSetup: [],
  };

  const montar = (employees: unknown[]) => {
    const prisma = {
      employee: {
        findMany: jest.fn().mockResolvedValue(employees),
        count: jest.fn().mockResolvedValue(employees.length),
      },
    };
    return new SalariesService(prisma as any);
  };

  it('lista o colaborador sem setor ou cargo, com os campos vazios', async () => {
    const service = montar([comSetorECargo, semSetorNemCargo]);

    const r = await service.findAll({ companyId: 'c-1' } as any);

    expect(r.total).toBe(2);
    expect(r.data[1]).toMatchObject({
      id: 'emp-2',
      sectorId: null,
      roleId: null,
      sectorName: null,
      roleName: null,
      items: [],
    });
  });

  it('mantém o setor, o cargo e o salário base primeiro para quem tem', async () => {
    const service = montar([comSetorECargo]);

    const r = await service.findAll({ companyId: 'c-1' } as any);

    expect(r.data[0]).toMatchObject({
      sectorId: 'setor-1',
      roleId: 'cargo-1',
      sectorName: 'Produção',
      roleName: 'Impressor',
    });
    expect(r.data[0].items.map((i: { name: string }) => i.name)).toEqual([
      'Salário base',
      'Vale transporte',
    ]);
  });
});
