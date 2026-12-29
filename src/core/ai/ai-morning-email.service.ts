import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from 'nestjs-prisma';
import { BetaChannelService } from '../auth/beta-channel.service';
import { MailService } from '../mail/mail.service';
import { AccountReviewService } from '../signup-protection/account-review.service';
import { saoPauloDay } from './ai-day';
import { isSetupNotice } from './ai-notice-ref';
import { AiNoticeService } from './ai-notice.service';
import { AiService } from './ai.service';
import { AiRequestUser } from './ai.types';

/**
 * O resumo da manhã por e-mail (29/12/2026), para quem ligou no assistente.
 * De segunda a sábado, pouco depois das 7h; as outras horas são a segunda
 * chance de quem o envio falhou ou da API que estava fora do ar.
 *
 * Os avisos são os mesmos da tela, com o plano da empresa e o cargo que a
 * pessoa tem na hora do envio. Só quantidades: nenhum valor e nenhum nome de
 * cliente saem no e-mail. Dia sem aviso não tem e-mail.
 */
@Injectable()
export class AiMorningEmailService {
  private readonly logger = new Logger(AiMorningEmailService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
    private readonly notices: AiNoticeService,
    private readonly betaChannel: BetaChannelService,
    private readonly accountReview: AccountReviewService,
    private readonly mail: MailService,
  ) {}

  @Cron('5 7-10 * * 1-6', {
    name: 'ai-morning-email',
    timeZone: 'America/Sao_Paulo',
  })
  async handleCron(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.sendAll(new Date());
    } catch (error) {
      this.logger.error(
        `Resumo da manhã não enviado: ${(error as Error)?.message}`,
      );
    } finally {
      this.running = false;
    }
  }

  async sendAll(now: Date): Promise<number> {
    const today = saoPauloDay(now);
    const pending = await this.prisma.aiMorningEmail.findMany({
      where: {
        OR: [{ lastSentOn: null }, { lastSentOn: { lt: today } }],
        user: { isActive: true },
        company: { blockLevel: { not: 'FULL' } },
      },
      select: { userId: true, companyId: true },
    });
    let sent = 0;
    for (const { userId, companyId } of pending) {
      try {
        if (await this.sendOne(userId, companyId, today, now)) sent += 1;
      } catch (error) {
        this.logger.warn(
          `Resumo da manhã do usuário ${userId}: ${(error as Error)?.message}`,
        );
      }
    }
    return sent;
  }

  private async sendOne(
    userId: string,
    companyId: string,
    today: string,
    now: Date,
  ): Promise<boolean> {
    // A versão de sempre e a beta usam o mesmo banco: quem manda é a API da
    // empresa, e o link do e-mail sai com o endereço certo
    if (!(await this.belongsHere(companyId))) return false;

    const employee = await this.prisma.employee.findFirst({
      where: { userId, companyId, isActive: true },
      select: {
        id: true,
        name: true,
        role: { select: { id: true, isAdmin: true } },
        user: { select: { email: true, name: true } },
        company: { select: { name: true } },
      },
    });
    if (!employee?.user?.email) return false;

    // O mesmo usuário que o login monta: o cargo de agora decide o que vai
    const user: AiRequestUser = {
      userId,
      companyId,
      username: employee.user.email,
      role: employee.role?.id,
      isAdmin: employee.role?.isAdmin ?? false,
      isSystemAdmin: false,
      employeeId: employee.id,
    };
    const { features } = await this.ai.access(user);

    // A reserva do dia: de duas APIs ao mesmo tempo, só uma muda a linha
    const claimed = await this.prisma.aiMorningEmail.updateMany({
      where: {
        userId,
        companyId,
        OR: [{ lastSentOn: null }, { lastSentOn: { lt: today } }],
      },
      data: { lastSentOn: today },
    });
    if (!claimed.count) return false;

    try {
      const { items } = await this.notices.today(user, features, now);
      const lines = items.filter((item) => !isSetupNotice(item.key));
      if (!lines.length) return false;

      const front = (process.env.FRONTEND_URL || 'https://app.atrupe.com.br')
        .trim()
        .replace(/[/]+$/, '');
      const prefix = process.env.APP_ENV === 'production' ? '' : '[Homolog] ';
      await this.mail.sendEmail(
        employee.user.email,
        `${prefix}Resumo de hoje no Atrupe: ${lines.length} ${lines.length === 1 ? 'aviso' : 'avisos'}`,
        'ai-morning-summary',
        {
          name: employee.name ?? employee.user.name,
          company: employee.company.name,
          items: lines.map((item) => ({
            title: item.title,
            detail: item.detail ?? '',
            url: `${front}${item.href}`,
          })),
          panelUrl: front,
        },
        [],
      );
      return true;
    } catch (error) {
      // Sem a reserva, a próxima hora tenta de novo
      await this.prisma.aiMorningEmail.updateMany({
        where: { userId, companyId, lastSentOn: today },
        data: { lastSentOn: null },
      });
      throw error;
    }
  }

  private async belongsHere(companyId: string): Promise<boolean> {
    try {
      await this.betaChannel.assertChannel(companyId);
      await this.accountReview.assertNotUnderReview(companyId);
      return true;
    } catch {
      return false;
    }
  }
}
