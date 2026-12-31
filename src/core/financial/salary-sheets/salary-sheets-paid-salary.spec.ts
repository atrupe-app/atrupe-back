import { BadRequestException } from '@nestjs/common';
import { SalarySheetsService } from './salary-sheets.service';

/**
 * O salário pago fecha a folha (Maicol, 31/12/2026). A baixa já fecha; aqui
 * fica a trava da folha que sobrou aberta com o salário pago: ela não muda
 * mais, e a diferença é um lançamento novo.
 */
describe('SalarySheetsService: a folha com o salário pago não muda', () => {
  const payroll = {
    id: 'folha-1',
    status: 'OPEN',
    companyId: 'c-1',
    employeeId: 'colab-1',
    month: 11,
    year: 2026,
  };
  const build = (paid: boolean) => {
    const prisma: any = {
      payroll: {
        findUnique: jest.fn().mockResolvedValue(payroll),
        update: jest.fn().mockResolvedValue({}),
      },
      payrollItem: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'item-1',
          payrollId: 'folha-1',
          type: 'INCREASE',
          amount: 100,
          description: 'Bônus',
        }),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      payable: {
        findFirst: jest.fn().mockResolvedValue(paid ? { id: 'titulo' } : null),
      },
    };
    const service = new SalarySheetsService(prisma, {} as any, {} as any);
    return { service, prisma };
  };
  const message =
    'O salário desta folha já foi pago e a folha está fechada. Lance a diferença como um novo lançamento.';

  it('incluir, alterar e excluir item são recusados, e a folha é fechada', async () => {
    for (const run of [
      (service: SalarySheetsService) =>
        service.addSalaryItem('folha-1', {
          type: 'INCREASE',
          amount: 50,
          description: 'Hora extra',
        } as any),
      (service: SalarySheetsService) =>
        service.updateSalaryItem('item-1', { amount: 80 } as any),
      (service: SalarySheetsService) => service.deleteSalaryItem('item-1'),
    ]) {
      const { service, prisma } = build(true);
      const attempt = run(service);
      await expect(attempt).rejects.toBeInstanceOf(BadRequestException);
      await expect(attempt).rejects.toThrow(message);
      // O título de salário da folha, pago ou provisionado
      expect(prisma.payable.findFirst.mock.calls[0][0].where).toMatchObject({
        companyId: 'c-1',
        employeeId: 'colab-1',
        expenseSource: 'EMPLOYEE',
        financialType: 'MAIN',
        description: 'Folha 12/2026 - Salário',
        installments: { some: { status: { in: ['PAID', 'PROVISIONED'] } } },
      });
      expect(prisma.payroll.update).toHaveBeenCalledWith({
        where: { id: 'folha-1' },
        data: { status: 'CLOSED' },
      });
      expect(prisma.payrollItem.create).not.toHaveBeenCalled();
      expect(prisma.payrollItem.update).not.toHaveBeenCalled();
      expect(prisma.payrollItem.delete).not.toHaveBeenCalled();
    }
  });

  it('com o salário em aberto, a trava não fecha a folha', async () => {
    const { service, prisma } = build(false);
    // O que vem depois da trava não é o assunto deste teste
    await service.deleteSalaryItem('item-1').catch(() => undefined);
    expect(prisma.payable.findFirst).toHaveBeenCalled();
    expect(prisma.payroll.update).not.toHaveBeenCalled();
  });
});
