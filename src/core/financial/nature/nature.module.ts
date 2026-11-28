import { Module } from '@nestjs/common';
import { PrismaModule } from 'nestjs-prisma';
import { NatureService } from './nature.service';
import { NatureController } from './nature.controller';
import { AuthModule } from 'src/core/auth/auth.module';
import { CategorySuggestionController } from './category-suggestion.controller';
import { CategorySuggestionService } from './category-suggestion.service';

@Module({
  // AuthModule fornece o AbacService, exigido pelo PermissionsGuard
  imports: [AuthModule, PrismaModule],
  // A sugestão vem antes: a rota dela não pode cair no :id do plano de contas
  controllers: [CategorySuggestionController, NatureController],
  providers: [NatureService, CategorySuggestionService],
})
export class NatureModule {}
