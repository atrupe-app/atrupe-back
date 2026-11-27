import { Module } from '@nestjs/common';
import { ReportService } from './report.service';
import { ReportController } from './report.controller';
import { SaleModule } from '../../core/sale/sale.module';
import { FinancialModule } from '../../core/financial/financial.module';
import { AuthModule } from '../../core/auth/auth.module';
import { PrismaModule } from 'nestjs-prisma';
import { CostBaseModule } from '../../core/cost-base/cost-base.module';
import { PricingModule } from '../../core/pricing/pricing.module';
import { BreakEvenController } from './break-even.controller';
import { BreakEvenService } from './break-even.service';

@Module({
  imports: [
    SaleModule,
    FinancialModule,
    AuthModule,
    PrismaModule,
    CostBaseModule,
    PricingModule,
  ],
  controllers: [BreakEvenController, ReportController],
  providers: [ReportService, BreakEvenService],
  exports: [ReportService],
})
export class ReportModule {}
