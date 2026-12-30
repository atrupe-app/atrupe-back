import { Injectable } from '@nestjs/common';
import { PrismaService } from 'nestjs-prisma';
import { AiDailyItem, AiDailySummaryService } from './ai-daily-summary.service';
import { nextSaoPauloMidnight, saoPauloDay } from './ai-day';
import { AiNoticeKey, isSetupNotice } from './ai-notice-ref';
import { AiPlanFeatures } from './ai-plan';
import { AiRequestUser } from './ai.types';

/**
 * seen: a pessoa viu; resolved: "Resolvido"; tomorrow: "Lembrar amanhã";
 * reopen: "Desfazer".
 */
export const AI_NOTICE_ACTIONS = [
  'seen',
  'resolved',
  'tomorrow',
  'reopen',
] as const;
export type AiNoticeAction = (typeof AI_NOTICE_ACTIONS)[number];

export interface AiNotice extends AiDailyItem {
  /** Pede ação e tem registro que a pessoa ainda não viu: vira balão. */
  isNew: boolean;
}

/** O resolvido que segue pendente no sistema volta depois disso. */
const RESOLVED_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Os avisos do assistente (29/12/2026): o resumo do dia com a memória de cada
 * pessoa. O aviso aparece como novo quando entra um registro que ela não viu;
 * "Resolvido" e "Lembrar amanhã" o tiram da frente, mas não escondem o que
 * chegar depois. Regras fixas, sem o modelo e sem gastar a cota.
 */
@Injectable()
export class AiNoticeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dailySummary: AiDailySummaryService,
  ) {}

  async today(user: AiRequestUser, features: AiPlanFeatures, now = new Date()) {
    const { userId, companyId } = user;
    const [summary, states, morningEmail] = await Promise.all([
      this.dailySummary.summary(user, features, now),
      this.prisma.aiNoticeState.findMany({ where: { userId, companyId } }),
      this.prisma.aiMorningEmail.findUnique({
        where: { userId_companyId: { userId, companyId } },
        select: { userId: true },
      }),
    ]);
    const stateOf = new Map(states.map((state) => [state.key, state]));

    const items: AiNotice[] = [];
    for (const item of summary.items) {
      const state = stateOf.get(item.key);
      const hidden =
        !!state?.hiddenRefs.length &&
        (!state.hiddenUntil || state.hiddenUntil > now) &&
        item.refs.every((ref) => state.hiddenRefs.includes(ref));
      if (hidden) continue;
      items.push({
        ...item,
        isNew:
          item.tone === 'attention' &&
          item.refs.some((ref) => !state?.seenRefs.includes(ref)),
      });
    }
    return {
      date: summary.date,
      items,
      attention: items.filter((item) => item.tone === 'attention').length,
      morningEmail: !!morningEmail,
    };
  }

  /**
   * O que a pessoa fez com os avisos. As marcas vêm da tela, e não de uma
   * nova consulta: o registro que entrou entre uma e outra segue como novo.
   */
  async mark(
    user: AiRequestUser,
    action: AiNoticeAction,
    items: { key: AiNoticeKey; refs: string[] }[],
    now = new Date(),
  ) {
    const { userId, companyId } = user;
    await this.prisma.$transaction(
      items.map(({ key, refs }) => {
        const data = this.stateFor(action, key, refs, now);
        return this.prisma.aiNoticeState.upsert({
          where: { userId_companyId_key: { userId, companyId, key } },
          create: { userId, companyId, key, ...data },
          update: data,
        });
      }),
    );
    return { saved: items.length };
  }

  private stateFor(
    action: AiNoticeAction,
    key: AiNoticeKey,
    refs: string[],
    now: Date,
  ) {
    switch (action) {
      case 'seen':
        return { seenRefs: refs };
      case 'reopen':
        return { seenRefs: refs, hiddenRefs: [], hiddenUntil: null };
      // Ao voltar, o aviso é novo de novo: por isso o visto é apagado
      case 'tomorrow':
        return {
          seenRefs: [],
          hiddenRefs: refs,
          hiddenUntil: nextSaoPauloMidnight(now),
        };
      case 'resolved':
        return {
          seenRefs: [],
          hiddenRefs: refs,
          // Quem dispensa um primeiro passo não o quer de volta
          hiddenUntil: isSetupNotice(key)
            ? null
            : new Date(now.getTime() + RESOLVED_DAYS * DAY_MS),
        };
    }
  }

  /** Liga ou desliga o resumo da manhã por e-mail, só para a própria pessoa. */
  async setMorningEmail(
    user: AiRequestUser,
    enabled: boolean,
    now = new Date(),
  ) {
    const { userId, companyId } = user;
    if (enabled) {
      await this.prisma.aiMorningEmail.upsert({
        where: { userId_companyId: { userId, companyId } },
        // O de hoje já passou ou está na tela: o primeiro é o próximo
        create: { userId, companyId, lastSentOn: saoPauloDay(now) },
        update: {},
      });
    } else {
      await this.prisma.aiMorningEmail.deleteMany({
        where: { userId, companyId },
      });
    }
    return { morningEmail: enabled };
  }
}
