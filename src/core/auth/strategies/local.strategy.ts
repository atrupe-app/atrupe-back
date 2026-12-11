import { Strategy } from 'passport-local';
import { PassportStrategy } from '@nestjs/passport';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthService } from '../auth.service';
import { BetaChannelService } from '../beta-channel.service';
import { BetaHandoffService } from '../beta-handoff.service';
import { AccountReviewService } from '../../signup-protection/account-review.service';
import { browserMetaOf } from '../../signup-protection/request-meta';

@Injectable()
export class LocalStrategy extends PassportStrategy(Strategy) {
  constructor(
    private authService: AuthService,
    private betaChannel: BetaChannelService,
    private accountReview: AccountReviewService,
    private betaHandoff: BetaHandoffService,
  ) {
    super({ usernameField: 'username', passReqToCallback: true });
  }

  async validate(req: any, email: string, password: string): Promise<any> {
    const user = await this.authService.validateUser(email, password);
    if (!user) {
      throw new UnauthorizedException();
    }
    // Só depois da senha certa: a quem não é dono da conta não se conta em
    // que versão a empresa está. O login usa a primeira empresa do usuário,
    // como o AuthService.login. Quem está no beta recebe junto o ingresso, e
    // chega lá já logado.
    try {
      await this.betaChannel.assertChannel(user.employee?.[0]?.company?.id);
    } catch (error) {
      throw this.betaHandoff.withTicket(
        error,
        user.id,
        req.body?.remember === true,
      );
    }
    // Também só depois da senha certa: a conta de teste bloqueada para
    // análise é avisada (a tela leva ao suporte), e a que entra por navegador
    // automatizado é bloqueada aqui.
    await this.accountReview.checkLogin(
      {
        email: user.email,
        companyId: user.employee?.[0]?.company?.id ?? null,
        isSystemAdmin:
          user.userRole?.some((role) => role.isSystemAdmin === true) ?? false,
      },
      browserMetaOf(req),
    );
    return user;
  }
}
