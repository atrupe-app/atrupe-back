import { Strategy, ExtractJwt } from 'passport-jwt';
import { PassportStrategy } from '@nestjs/passport';
import { Injectable } from '@nestjs/common';
import { jwtConstants } from '../constants';
import { BetaChannelService } from '../beta-channel.service';

@Injectable()
export class JwtRefreshStrategy extends PassportStrategy(
  Strategy,
  'jwt-refresh',
) {
  constructor(private readonly betaChannel: BetaChannelService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: jwtConstants.refreshSecret,
    });
  }

  async validate(payload: any) {
    // Sessão não renova na versão errada (ver BetaChannelService).
    await this.betaChannel.assertChannel(payload.companyId);

    return {
      userId: payload.sub,
      username: payload.username,
      companyId: payload.companyId,
      role: payload.role,
      isAdmin: payload.isAdmin,
      employeeId: payload.employeeId,
      // A impressão da senha: a renovação confere se ainda é a gravada
      pwd: payload.pwd,
    };
  }
}
