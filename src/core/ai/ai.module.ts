import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { PrismaModule } from 'nestjs-prisma';
import { AuthModule } from '../auth/auth.module';
import { AcademyModule } from '../academy/academy.module';
import { FiscalOnboardingModule } from '../fiscal/onboarding/fiscal-onboarding.module';
import { InvoicyModule } from '../fiscal/invoicy/invoicy.module';
import { PlanControlModule } from '../plan/plan-control.module';
import { ReportModule } from '../../svc/report/report.module';
import { QuotationModule } from '../sale/quotation/quotation.module';
import { ProductModule } from '../product/product.module';
import { PayableModule } from '../financial/payable/payable.module';
import { CashControlModule } from '../financial/cash-control/cash-control.module';
import { MailModule } from '../mail/mail.module';
import { SignupProtectionModule } from '../signup-protection/signup-protection.module';
import { AiController } from './ai.controller';
import { AiActionService } from './ai-action.service';
import { AiDailySummaryService } from './ai-daily-summary.service';
import { AiMediaService } from './ai-media.service';
import { AiMorningEmailService } from './ai-morning-email.service';
import { AiNoticeService } from './ai-notice.service';
import { AiQualityService } from './ai-quality.service';
import { AiQuotationDraftService } from './ai-quotation-draft.service';
import { AiProposalsService } from './ai-proposals.service';
import { AiLiteQueryService } from './ai-lite-query.service';
import { AiFiscalCheckService } from './ai-fiscal-check.service';
import { AiHelpContentService } from './ai-help-content.service';
import { AiModelSelectionService } from './ai-model-selection.service';
import { AiOperationalQueryService } from './ai-operational-query.service';
import { AiRegistrationQueryService } from './ai-registration-query.service';
import { AiSafetyService } from './ai-safety.service';
import { AiService } from './ai.service';
import { AiToolRegistry } from './ai-tool-registry.service';
import { AiUsageService } from './ai-usage.service';
import { AI_PROVIDER } from './providers/ai-provider.interface';
import { AiProviderChain } from './providers/ai-provider-chain';
import { AiProviderKeys } from './providers/ai-provider-keys';
import { AnthropicAiProvider } from './providers/anthropic-ai.provider';
import { GeminiAiProvider } from './providers/gemini-ai.provider';
import { OpenAiProvider } from './providers/openai-ai.provider';
import { OpenRouterAiProvider } from './providers/openrouter-ai.provider';

@Module({
  imports: [
    ConfigModule,
    ScheduleModule,
    PrismaModule,
    AuthModule,
    AcademyModule,
    FiscalOnboardingModule,
    // A checagem do emissor, reusada na conferência fiscal do assistente
    InvoicyModule,
    PlanControlModule,
    ReportModule,
    // O "Aplicar" grava pelos serviços das telas: orçamento, produto e
    // contas a pagar; o controle de caixa responde a consulta do LITE
    QuotationModule,
    ProductModule,
    PayableModule,
    CashControlModule,
    // O resumo da manhã por e-mail
    MailModule,
    SignupProtectionModule,
  ],
  controllers: [AiController],
  providers: [
    AiService,
    AiDailySummaryService,
    AiNoticeService,
    AiMorningEmailService,
    AiQualityService,
    AiMediaService,
    AiActionService,
    AiQuotationDraftService,
    AiProposalsService,
    AiLiteQueryService,
    AiFiscalCheckService,
    AiModelSelectionService,
    AiHelpContentService,
    AiOperationalQueryService,
    AiRegistrationQueryService,
    AiSafetyService,
    AiToolRegistry,
    AiUsageService,
    AiProviderKeys,
    AnthropicAiProvider,
    OpenAiProvider,
    GeminiAiProvider,
    OpenRouterAiProvider,
    AiProviderChain,
    {
      provide: AI_PROVIDER,
      useExisting: AiProviderChain,
    },
  ],
})
export class AiModule {}
