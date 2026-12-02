import { GUARDS_METADATA } from '@nestjs/common/constants';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import {
  BetaChannelController,
  SetBetaCompanyDto,
} from './beta-channel.controller';
import { JwtAuthGuard } from './guards/jwt.guard';
import { SystemAdminGuard } from './guards/system-admin.guard';

describe('BetaChannelController', () => {
  it('só o administrador do sistema mexe na chave do beta', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, BetaChannelController);

    expect(guards).toEqual([JwtAuthGuard, SystemAdminGuard]);
  });

  it('grava quem ligou a chave', async () => {
    const service = { setCompany: jest.fn().mockResolvedValue({}) };
    const controller = new BetaChannelController(service as any);

    await controller.setCompany('c-1', { enabled: true }, {
      user: { userId: 'adm-1' },
    } as any);

    expect(service.setCompany).toHaveBeenCalledWith('c-1', true, 'adm-1');
  });

  it('o corpo pede enabled booleano', async () => {
    const errors = await validate(
      plainToInstance(SetBetaCompanyDto, { enabled: 'sim' }),
    );

    expect(errors).toHaveLength(1);
  });
});
