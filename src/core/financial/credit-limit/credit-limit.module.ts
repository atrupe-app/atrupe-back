import { Module } from '@nestjs/common';
import { PrismaModule } from 'nestjs-prisma';
import { CreditLimitService } from './credit-limit.service';
import { CreditLimitController } from './credit-limit.controller';
import { AuthModule } from '../../auth/auth.module';
import { PlanControlModule } from '../../plan/plan-control.module';
import { CreditLimitUsageController } from './credit-limit-usage.controller';
import { CreditLimitUsageService } from './credit-limit-usage.service';

@Module({
  // AuthModule fornece o AbacService, exigido pelo PermissionsGuard
  imports: [AuthModule, PrismaModule, PlanControlModule],
  controllers: [CreditLimitController, CreditLimitUsageController],
  providers: [CreditLimitService, CreditLimitUsageService],
})
export class CreditLimitModule {}
