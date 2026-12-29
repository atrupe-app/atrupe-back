import { Module } from '@nestjs/common';
import { PrismaModule } from 'nestjs-prisma';
import { AuthModule } from '../auth/auth.module';
import { AssemblyModule } from '../assembly/assembly.module';
import { ProductVariationController } from './product-variation.controller';
import { ProductVariationService } from './product-variation.service';
import { ProductComplementController } from './product-complement.controller';
import { ProductComplementService } from './product-complement.service';

@Module({
  // A linha de papel da composição acompanha a tabela (20/12/2026)
  imports: [AuthModule, PrismaModule, AssemblyModule],
  controllers: [ProductVariationController, ProductComplementController],
  providers: [ProductVariationService, ProductComplementService],
})
export class ProductVariationModule {}
