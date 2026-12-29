import { Module, forwardRef } from '@nestjs/common';
import { SignupProtectionModule } from '../signup-protection/signup-protection.module';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { JwtModule } from '@nestjs/jwt';
import { jwtConstants } from './constants';
import { UserModule } from '../user/user.module';
import { PassportModule } from '@nestjs/passport';
import { JwtStrategy } from './strategies/jwt.strategy';
import { JwtRefreshStrategy } from './strategies/jwt-refresh.strategy';
import { LocalStrategy } from './strategies/local.strategy';
import { AbacService } from './abac/abac.service';
import { TenantGuard } from './guards/tenant.guard';
import { PrismaModule } from 'nestjs-prisma';
import { PlanControlModule } from '../plan/plan-control.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { ActivityMonitorModule } from '../activity-monitor/activity-monitor.module';
import { SessionAccessService } from './session-access.service';
import { BetaChannelService } from './beta-channel.service';
import { BetaHandoffService } from './beta-handoff.service';
import { BetaChannelController } from './beta-channel.controller';
import { ProviderAuthService } from './provider/provider-auth.service';
import { ProviderTokenService } from './provider/provider-token.service';

@Module({
  imports: [
    PrismaModule,
    PassportModule,
    JwtModule.register({
      global: true,
      secret: jwtConstants.secret,
      signOptions: { expiresIn: '4h' },
    }),
    forwardRef(() => UserModule),
    PlanControlModule,
    forwardRef(() => SubscriptionsModule),
    ActivityMonitorModule,
    SignupProtectionModule,
  ],
  controllers: [AuthController, BetaChannelController],
  providers: [
    AuthService,
    AbacService,
    TenantGuard,
    JwtStrategy,
    JwtRefreshStrategy,
    LocalStrategy,
    SessionAccessService,
    BetaChannelService,
    BetaHandoffService,
    ProviderTokenService,
    ProviderAuthService,
  ],
  exports: [
    AuthService,
    AbacService,
    TenantGuard,
    SessionAccessService,
    BetaChannelService,
  ],
})
export class AuthModule {}
