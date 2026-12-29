import { Module } from '@nestjs/common';
import { PrismaModule } from 'nestjs-prisma';
import { AuthModule } from '../auth/auth.module';
import { PricingModule } from '../pricing/pricing.module';
import { MaterialFromProductController } from './from-product.controller';
import { MaterialFromProductService } from './from-product.service';
import { MaterialController } from './material.controller';
import { MaterialImportService } from './material-import.service';
import { MaterialService } from './material.service';

@Module({
  imports: [AuthModule, PrismaModule, PricingModule],
  controllers: [MaterialFromProductController, MaterialController],
  providers: [
    MaterialService,
    MaterialImportService,
    MaterialFromProductService,
  ],
  exports: [MaterialService],
})
export class MaterialModule {}
