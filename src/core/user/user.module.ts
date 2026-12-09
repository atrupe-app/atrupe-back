import { Module, forwardRef } from '@nestjs/common';
import { UserService } from './user.service';
import { UserCrudService } from './user-crud.service';
import { UserPasswordService } from './user-password.service';
import { UserRegistrationService } from './user-registration.service';
import { UserOnboardingService } from './user-onboarding.service';
import { UserController } from './user.controller';
import { PrismaModule } from 'nestjs-prisma';
import { CacheModule } from 'src/svc/cache/cache.module';
import { PlugModule } from 'src/svc/plug/plug.module';
import { AbacService } from '../auth/abac/abac.service';
import { BetaChannelService } from '../auth/beta-channel.service';
import { CompanyModule } from '../company/company.module';
import { EmployeeHistoryModule } from '../employee/history/history.module';
import { SignupProtectionModule } from '../signup-protection/signup-protection.module';

@Module({
  imports: [
    PrismaModule,
    CacheModule,
    PlugModule,
    forwardRef(() => CompanyModule),
    EmployeeHistoryModule,
    SignupProtectionModule,
  ],
  controllers: [UserController],
  providers: [
    UserService,
    UserCrudService,
    UserPasswordService,
    UserRegistrationService,
    UserOnboardingService,
    AbacService,
    // A conta nova entra no beta no cadastro. Provider próprio: o AuthModule
    // já importa este módulo, e importá-lo aqui fecharia o ciclo
    BetaChannelService,
  ],
  exports: [UserService],
})
export class UserModule {}
