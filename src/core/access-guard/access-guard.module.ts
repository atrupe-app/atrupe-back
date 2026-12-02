import { Module } from '@nestjs/common';
import { PrismaService } from 'src/config/prisma/prisma.service';
import { AuthModule } from '../auth/auth.module';
import { MailModule } from '../mail/mail.module';
import { AccessBlocksController } from './access-blocks.controller';
import { AccessGuardService } from './access-guard.service';
import { AccessTrapController } from './access-trap.controller';

/** Bloqueio por acesso automatizado (seguranca.md, SEG-4). */
@Module({
  imports: [AuthModule, MailModule],
  controllers: [AccessBlocksController, AccessTrapController],
  providers: [AccessGuardService, PrismaService],
  exports: [AccessGuardService],
})
export class AccessGuardModule {}
