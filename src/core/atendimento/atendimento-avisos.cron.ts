import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  AtendimentoService,
  atendimentoConfigurado,
} from './atendimento.service';

/**
 * O lembrete à equipe: a conversa que o robô passou e que ninguém respondeu em
 * 30 minutos ganha um segundo aviso nos números cadastrados (pedido de
 * 09/12/2026). O primeiro aviso sai na hora da passagem, pela rota do robô.
 *
 * Roda em uma réplica só, como a conferência do número: duas ao mesmo tempo
 * mandariam o lembrete duas vezes.
 */
@Injectable()
export class AtendimentoAvisosCron {
  private readonly logger = new Logger(AtendimentoAvisosCron.name);
  private running = false;

  constructor(private readonly atendimento: AtendimentoService) {}

  @Cron('*/5 * * * *', {
    name: 'atendimento-avisos',
    timeZone: 'America/Sao_Paulo',
  })
  async handleCron(): Promise<void> {
    if (!atendimentoConfigurado() || this.running) return;
    this.running = true;
    try {
      const { lembrados } = await this.atendimento.remindWaiting();
      if (lembrados) {
        this.logger.log(
          `Avisos à equipe: lembrete de ${lembrados} conversa(s) sem resposta.`,
        );
      }
    } catch (error) {
      // Nada foi marcado como lembrado: a conversa volta na próxima.
      this.logger.warn(
        `Lembretes à equipe não conferidos: ${(error as { code?: string }).code ?? (error as Error).message}`,
      );
    } finally {
      this.running = false;
    }
  }
}
