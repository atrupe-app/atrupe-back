import { Module } from '@nestjs/common';
import { ReceivableService } from './receivable.service';
import { ReceivableController } from './receivable.controller';
import { AuthModule } from 'src/core/auth/auth.module';
import { PrismaModule } from 'nestjs-prisma';
import { FinancialHistoryModule } from '../history/history.module';
import { ProductionStorageService } from '../../production/storage/production-storage.service';
import { BaseTransactionService } from '../utils/base-transaction.service';
import { AutoCompensateService } from './auto-compensate.service';

@Module({
  imports: [AuthModule, PrismaModule, FinancialHistoryModule],
  controllers: [ReceivableController],
  providers: [
    ReceivableService,
    BaseTransactionService,
    ProductionStorageService,
    // "Compensar sozinho na data": a rotina da madrugada (01/01/2027)
    AutoCompensateService,
  ],
  exports: [ReceivableService],
})
export class ReceivableModule {}
