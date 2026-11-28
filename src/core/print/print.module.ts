import { Module } from '@nestjs/common';
import { PrismaModule } from 'nestjs-prisma';
import { AuthModule } from '../auth/auth.module';
import { PlanControlModule } from '../plan/plan-control.module';
import { CostBaseModule } from '../cost-base/cost-base.module';
import { PricingModule } from '../pricing/pricing.module';
import { PrintController } from './print.controller';
import { PrintService } from './print.service';
import { OffsetController } from './offset.controller';
import { OffsetService } from './offset.service';

/** A impressão da gráfica rápida no LITE (12/11/2026). */
@Module({
  imports: [
    AuthModule,
    PrismaModule,
    PlanControlModule,
    CostBaseModule,
    PricingModule,
  ],
  controllers: [PrintController, OffsetController],
  providers: [PrintService, OffsetService],
  exports: [PrintService],
})
export class PrintModule {}
