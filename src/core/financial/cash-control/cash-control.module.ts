import { Module } from '@nestjs/common';
import { CashControlService } from './cash-control.service';
import { CashControlController } from './cash-control.controller';
import { CashDayService } from './cash-day.service';
import { AuthModule } from 'src/core/auth/auth.module';
import { PrismaModule } from 'nestjs-prisma';
import { ProductionStorageService } from '../../production/storage/production-storage.service';

@Module({
  imports: [AuthModule, PrismaModule],
  controllers: [CashControlController],
  providers: [CashControlService, CashDayService, ProductionStorageService],
  exports: [CashDayService],
})
export class CashControlModule {}
