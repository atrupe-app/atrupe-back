import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { DeliveryScheduleController } from './delivery-schedule.controller';

describe('DeliveryScheduleController: pedido do corpo', () => {
  const req = { user: { companyId: 'c-1' } };
  let prisma: any;
  let service: any;
  let planControl: any;
  let controller: DeliveryScheduleController;

  beforeEach(() => {
    prisma = {
      order: { count: jest.fn().mockResolvedValue(0) },
      deliverySchedule: {
        findFirst: jest.fn().mockResolvedValue({ id: 'ag-1' }),
      },
    };
    service = {
      create: jest.fn(),
      update: jest.fn(),
      finishMany: jest.fn().mockResolvedValue({ finished: 1, skipped: 0 }),
    };
    planControl = { hasFeature: jest.fn().mockResolvedValue(false) };
    controller = new DeliveryScheduleController(service, planControl, prisma);
  });

  it('criar a agenda no pedido de outra empresa é recusado', async () => {
    await expect(
      controller.create(req, { orderId: 'pedido-de-outra' } as any),
    ).rejects.toThrow(new NotFoundException('Pedido não encontrado.'));
    expect(prisma.order.count).toHaveBeenCalledWith({
      where: {
        id: { in: ['pedido-de-outra'] },
        quotation: { companyId: 'c-1' },
      },
    });
    expect(service.create).not.toHaveBeenCalled();
  });

  it('concluir várias entregas é só do administrador', async () => {
    await expect(
      controller.finishMany(req, { scheduleIds: ['ag-1'] }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.finishMany).not.toHaveBeenCalled();

    await controller.finishMany(
      { user: { companyId: 'c-1', isAdmin: true } },
      { scheduleIds: ['ag-1'] },
    );
    expect(service.finishMany).toHaveBeenCalledWith(['ag-1'], 'c-1');
  });

  it('com o estoque (FULL), concluir várias entregas é recusado', async () => {
    planControl.hasFeature.mockResolvedValue(true);
    await expect(
      controller.finishMany(
        { user: { companyId: 'c-1', isAdmin: true } },
        { scheduleIds: ['ag-1'] },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(planControl.hasFeature).toHaveBeenCalledWith('c-1', 'stock_control');
    expect(service.finishMany).not.toHaveBeenCalled();
  });

  it('mudar a agenda para o pedido de outra empresa é recusado', async () => {
    await expect(
      controller.update(req, 'ag-1', { orderId: 'pedido-de-outra' } as any),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(service.update).not.toHaveBeenCalled();
  });
});
