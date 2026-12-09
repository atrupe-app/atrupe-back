import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/config/prisma/prisma.module';
import { AccountReviewService } from './account-review.service';
import { SignupProtectionController } from './signup-protection.controller';
import { SignupProtectionService } from './signup-protection.service';
import { TurnstileService } from './turnstile.service';

/**
 * Proteção do cadastro de teste (09/12/2026): e-mail da empresa, Termos de
 * Uso do teste, verificação contra robôs e o bloqueio da conta suspeita de
 * existir só para copiar o sistema.
 */
@Module({
  imports: [PrismaModule],
  controllers: [SignupProtectionController],
  providers: [SignupProtectionService, AccountReviewService, TurnstileService],
  exports: [SignupProtectionService, AccountReviewService, TurnstileService],
})
export class SignupProtectionModule {}
