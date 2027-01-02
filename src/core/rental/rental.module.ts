import { Module } from '@nestjs/common';
import { PrismaModule } from 'nestjs-prisma';
import { AuthModule } from '../auth/auth.module';
import { PlanControlModule } from '../plan/plan-control.module';
import {
  RentalAssetController,
  RentalContractModelController,
  RentalController,
  RentalOngoingController,
} from './rental.controller';
import { RentalService } from './rental.service';
import { ContractModelService } from './contract-model.service';

/** A locação do LITE em diante (área 14, 28/11/2026). */
@Module({
  imports: [AuthModule, PrismaModule, PlanControlModule],
  controllers: [
    RentalController,
    RentalAssetController,
    RentalContractModelController,
    RentalOngoingController,
  ],
  providers: [RentalService, ContractModelService],
  exports: [RentalService],
})
export class RentalModule {}
