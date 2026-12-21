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
import { DigitalPrintController } from './digital.controller';
import { DigitalPrintService } from './digital.service';

/** A impressão da gráfica rápida no LITE (12/11/2026). */
@Module({
  imports: [
    AuthModule,
    PrismaModule,
    PlanControlModule,
    CostBaseModule,
    PricingModule,
  ],
  controllers: [PrintController, OffsetController, DigitalPrintController],
  providers: [PrintService, OffsetService, DigitalPrintService],
  // A composição monta a tabela de papel e cores do produto (20/12/2026)
  exports: [PrintService, DigitalPrintService],
})
export class PrintModule {}
