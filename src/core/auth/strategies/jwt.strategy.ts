import { Strategy, ExtractJwt } from 'passport-jwt';
import { PassportStrategy } from '@nestjs/passport';
import { Injectable } from '@nestjs/common';
import { jwtConstants } from '../constants';
import { SessionAccessService } from '../session-access.service';
import { BetaChannelService } from '../beta-channel.service';
import { AccountReviewService } from '../../signup-protection/account-review.service';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private readonly sessionAccess: SessionAccessService,
    private readonly betaChannel: BetaChannelService,
    private readonly accountReview: AccountReviewService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: jwtConstants.secret,
    });
  }

  async validate(payload: any) {
    // O token é sem estado: quem perdeu o acesso (uma transferência de
    // titularidade) é barrado aqui, e não só quando o token vencer.
    await this.sessionAccess.assertLinked(payload);
    // A empresa que passou para a versão beta (ou voltou dela) é levada à
    // outra API já na requisição seguinte, e não só no próximo login.
    await this.betaChannel.assertChannel(payload.companyId);
    // A conta de teste bloqueada para análise sai na requisição seguinte, e
    // não só quando o token vencer.
    await this.accountReview.assertNotUnderReview(payload.companyId);

    return {
      userId: payload.sub,
      username: payload.username,
      companyId: payload.companyId,
      role: payload.role,
      isAdmin: payload.isAdmin,
      isSystemAdmin: payload.isSystemAdmin,
      systemRole: payload.systemRole ?? null,
      employeeId: payload.employeeId,
    };
  }
}
