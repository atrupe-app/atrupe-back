import { Module } from '@nestjs/common';
import { PrismaModule } from 'nestjs-prisma';
import { AuthModule } from '../auth/auth.module';
import { CostBaseModule } from '../cost-base/cost-base.module';
import { PricingModule } from '../pricing/pricing.module';
import { ProductModule } from '../product/product.module';
import { PrintModule } from '../print/print.module';
import { AssemblyResourceController } from './assembly-resource.controller';
import { AssemblyResourceService } from './assembly-resource.service';
import { ProcessController } from './process.controller';
import { ProcessService } from './process.service';
import { ProductAssemblyController } from './product-assembly.controller';
import { ProductAssemblyService } from './product-assembly.service';
import { PrintStartService } from './print-start.service';
import { ProductCatalogController } from './product-catalog.controller';
import { ProductCatalogService } from './product-catalog.service';
import { ProductSaleController } from './product-sale.controller';
import { ProductSaleService } from './product-sale.service';

/**
 * Processos e composição do produto (módulo 1, parte A): o mesmo formato de
 * etapa, linhas, opções, campos e fórmulas (MS-11), e o motor de cálculo no
 * servidor (SEG-1).
 */
@Module({
  // A base de custos dá o custo-hora calculado e as máquinas (módulo 4)
  imports: [
    AuthModule,
    PrismaModule,
    PricingModule,
    ProductModule,
    CostBaseModule,
    // A tabela de papel e cores do produto do tipo Gráfica (20/12/2026)
    PrintModule,
  ],
  controllers: [
    AssemblyResourceController,
    ProcessController,
    ProductAssemblyController,
    ProductSaleController,
    ProductCatalogController,
  ],
  providers: [
    AssemblyResourceService,
    ProcessService,
    ProductAssemblyService,
    PrintStartService,
    ProductSaleService,
    ProductCatalogService,
  ],
  exports: [
    AssemblyResourceService,
    ProcessService,
    ProductAssemblyService,
    // O item do orçamento guarda a composição escolhida e o retrato (ORC-10)
    ProductSaleService,
    // A tabela de papel e cores mexe na linha de papel (20/12/2026)
    PrintStartService,
  ],
})
export class AssemblyModule {}
