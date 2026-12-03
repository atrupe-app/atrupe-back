import { Strategy } from 'passport-local';
import { PassportStrategy } from '@nestjs/passport';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthService } from '../auth.service';
import { BetaChannelService } from '../beta-channel.service';

@Injectable()
export class LocalStrategy extends PassportStrategy(Strategy) {
  constructor(
    private authService: AuthService,
    private betaChannel: BetaChannelService,
  ) {
    super({ usernameField: 'username' });
  }

  async validate(email: string, password: string): Promise<any> {
    const user = await this.authService.validateUser(email, password);
    if (!user) {
      throw new UnauthorizedException();
    }
    // Só depois da senha certa: a quem não é dono da conta não se conta em
    // que versão a empresa está. O login usa a primeira empresa do usuário,
    // como o AuthService.login.
    await this.betaChannel.assertChannel(user.employee?.[0]?.company?.id);
    return user;
  }
}
