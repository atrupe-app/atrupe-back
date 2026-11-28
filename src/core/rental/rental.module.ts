import { Module } from '@nestjs/common';
import { PrismaModule } from 'nestjs-prisma';
import { AuthModule } from '../auth/auth.module';
import { PlanControlModule } from '../plan/plan-control.module';
import { RentalBillingController, RentalController } from './rental.controller';
import { RentalService } from './rental.service';

/** A locação do LITE em diante (área 14, 28/11/2026). */
@Module({
  imports: [AuthModule, PrismaModule, PlanControlModule],
  controllers: [RentalController, RentalBillingController],
  providers: [RentalService],
  exports: [RentalService],
})
export class RentalModule {}
