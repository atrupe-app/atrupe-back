import { Module } from '@nestjs/common';
import { PrismaModule } from 'nestjs-prisma';
import { PlanControlModule } from '../plan/plan-control.module';
import { AuthModule } from '../auth/auth.module';
import { ReleaseNotesController } from './release-notes.controller';
import { ReleaseNotesService } from './release-notes.service';

/** As novidades do sistema: sino, aviso do painel e página Novidades. */
@Module({
  // AuthModule: o canal da versão nova, para o aceite passar a empresa
  imports: [PrismaModule, PlanControlModule, AuthModule],
  controllers: [ReleaseNotesController],
  providers: [ReleaseNotesService],
})
export class ReleaseNotesModule {}
