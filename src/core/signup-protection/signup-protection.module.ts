import { Module } from '@nestjs/common';
import { PrismaModule } from 'src/config/prisma/prisma.module';
import { BetaChannelService } from '../auth/beta-channel.service';
import { AccountReviewService } from './account-review.service';
import { SignupProtectionController } from './signup-protection.controller';
import { SignupProtectionService } from './signup-protection.service';
import { TurnstileService } from './turnstile.service';

/**
 * Proteção do cadastro de teste (09/12/2026): e-mail da empresa, Termos de
 * Uso do teste, verificação contra robôs e o bloqueio da conta suspeita de
 * existir só para copiar o sistema.
 *
 * O BetaChannelService vem como provider próprio, e não pelo AuthModule, que
 * importa este módulo: a conta bloqueada sai do beta, e os Termos dizem se a
 * conta nova começa nele. Ele só depende do Prisma, e a lista é gravada com
 * a linha travada, então outra instância não perde nada.
 */
@Module({
  imports: [PrismaModule],
  controllers: [SignupProtectionController],
  providers: [
    SignupProtectionService,
    AccountReviewService,
    TurnstileService,
    BetaChannelService,
  ],
  exports: [SignupProtectionService, AccountReviewService, TurnstileService],
})
export class SignupProtectionModule {}
