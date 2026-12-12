import { Module } from '@nestjs/common';
import { ContractService } from './contract.service';
import { ContractHistoryService } from './contract-history.service';
import { ContractController } from './contract.controller';
import { PrismaModule } from 'nestjs-prisma';

@Module({
  imports: [PrismaModule],
  providers: [ContractService, ContractHistoryService],
  controllers: [ContractController],
  exports: [ContractService],
})
export class ContractModule {}
