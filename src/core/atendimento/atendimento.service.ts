import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomBytes, randomUUID } from 'crypto';
import {
  AtendimentoEscolhas,
  AtendimentoKit,
  ChatwootClients,
  loadAtendimentoKit,
  readEscolhas,
} from './atendimento-kit';
import {
  ParsedSupportBase,
  TEAM_HOURS,
  applySupportBase,
  parseSupportBase,
  readDefaultSupportBase,
} from './atendimento-base-suporte';
import {
  AvisoPendente,
  CanalOficial,
  INTERVALO_POR_CONVERSA_MIN,
  LEMBRETE_APOS_MIN,
  MAX_NUMEROS,
  MODELO_AVISO,
  NumeroAviso,
  RegistroAvisos,
  ResultadoEnvio,
  SituacaoModelo,
  UltimoEnvio,
  assuntoDoAviso,
  clienteDoAviso,
  enviarModelo,
  linkDaConversa,
  numeroDoAviso,
  pedirModelo,
  semVencidos,
  situacaoDoModelo,
  telefoneLegivel,
  variavelDoModelo,
} from './atendimento-avisos';
import { AtendimentoTools, PERFIS_DECLARADOS } from './atendimento-tools';
import {
  AtendimentoPerson,
  AtendimentoStore,
  PLATFORM_TENANT,
} from './atendimento.store';

import type {
  BotRequest,
  GapEventPayload,
  ProjectTool,
} from '../../../atendimento/base/server/bot-contract.mjs';
import type { SupportState } from '../../../atendimento/base/server/provision.mjs';
import type {
  AiSettings,
  DeclaredProfile,
  PlatformSettings,
  Scope,
} from '../../../atendimento/base/shared/settings.mjs';

/**
 * Os perfis de quem escreve que o Atrupe sabe dizer (perfilDoContato). O
 * superadmin escreve na tela do robô o que muda em cada um.
 */
const DECLARED_PROFILES: DeclaredProfile[] = PERFIS_DECLARADOS.map(
  ({ key, label, description }) => ({ key, label, description }),
);

/** Como o serviço obtém a base do kit e as escolhas; trocado nos testes. */
export const ATENDIMENTO_KIT = Symbol('ATENDIMENTO_KIT');
export interface AtendimentoKitSource {
  load(): Promise<AtendimentoKit>;
  escolhas(): AtendimentoEscolhas;
  /** A base de suporte que acompanha o código (atendimento/conhecimento). */
  defaultBase(): ParsedSupportBase | null;
}
export const defaultKitSource: AtendimentoKitSource = {
  load: loadAtendimentoKit,
  escolhas: readEscolhas,
  defaultBase: readDefaultSupportBase,
};

export interface Answer {
  status: number;
  body: unknown;
}

/** Falta configuração do atendimento neste ambiente (homolog, máquina local). */
export class AtendimentoNaoConfigurado extends Error {
  readonly code = 'nao_configurado';
  constructor(readonly missing: string) {
    super(`Falta a variável de ambiente ${missing} do atendimento.`);
  }
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new AtendimentoNaoConfigurado(name);
  return value;
}

/** Lidas na hora do uso: a API sobe sem elas e o resto do sistema segue. */
const env = {
  chatwootUrl: () => required('CHATWOOT_URL'),
  chatwootPublicUrl: () => required('CHATWOOT_PUBLIC_URL'),
  platformToken: () => required('CHATWOOT_PLATFORM_TOKEN'),
  botPublicUrl: () => required('SUPPORT_BOT_PUBLIC_URL'),
  botSecret: () => required('SUPPORT_BOT_SECRET'),
  serviceEmailDomain: () => required('SUPPORT_SERVICE_EMAIL_DOMAIN'),
  openwaUrl: () => required('OPENWA_URL'),
  openwaPublicUrl: () => required('OPENWA_PUBLIC_URL'),
  openwaApiKey: () => required('OPENWA_API_KEY'),
};

/**
 * Os avisos que o sistema liga no celular de quem cria a senha do app: a
 * conversa que o robô passou para a equipe (para o Chatwoot, "conversa
 * criada": a que está com o robô fica pendente e não avisa), a conversa
 * atribuída à pessoa, a mensagem nova nas conversas dela e nas que ela
 * acompanha, e a menção. A pessoa nasce no Chatwoot só com o aviso de
 * conversa atribuída.
 */
export const AVISOS_NO_CELULAR = [
  'push_conversation_creation',
  'push_conversation_assignment',
  'push_assigned_conversation_new_message',
  'push_conversation_mention',
  'push_participating_conversation_new_message',
];

/**
 * A senha do app segue a regra do Chatwoot (devise, 6 a 128, com maiúscula,
 * minúscula, número e símbolo), com o mínimo de 8 do Atrupe. Devolve a frase
 * do que falta, ou nulo.
 */
export function problemaDaSenhaDoApp(senha: unknown): string | null {
  if (typeof senha !== 'string' || senha.length < 8) {
    return 'A senha precisa de pelo menos 8 caracteres.';
  }
  if (senha.length > 128) return 'A senha aceita até 128 caracteres.';
  if (
    !/[a-z]/.test(senha) ||
    !/[A-Z]/.test(senha) ||
    !/\d/.test(senha) ||
    !/[^A-Za-z0-9\s]/.test(senha)
  ) {
    return 'A senha precisa de letra maiúscula, letra minúscula, número e símbolo (como ! @ # ou %).';
  }
  return null;
}

/** O atendimento está ligado neste ambiente (as variáveis do Chatwoot existem). */
export function atendimentoConfigurado(): boolean {
  return [
    'CHATWOOT_URL',
    'CHATWOOT_PLATFORM_TOKEN',
    'SUPPORT_BOT_SECRET',
  ].every((name) => Boolean(process.env[name]?.trim()));
}

/**
 * O provedor de IA padrão do robô. O kit sugere Anthropic; dá para trocar
 * pelo ambiente sem mexer no código, por exemplo para o OpenRouter:
 * SUPPORT_AI_PROVIDER=openai, SUPPORT_AI_BASE_URL=https://openrouter.ai/api/v1,
 * SUPPORT_AI_KEY_ENV=OPENROUTER_API_KEY e SUPPORT_AI_MODEL=<modelo>.
 */
function defaultAi(): Partial<AiSettings> {
  const provider = (process.env.SUPPORT_AI_PROVIDER?.trim() ||
    'anthropic') as AiSettings['provider'];
  const ai: Partial<AiSettings> = {
    provider,
    model:
      process.env.SUPPORT_AI_MODEL?.trim() ||
      (provider === 'anthropic' ? 'claude-opus-5-5' : null),
    effort:
      process.env.SUPPORT_AI_EFFORT?.trim() ||
      (provider === 'anthropic' ? 'low' : null),
  };
  // A parte fixa do prompt (persona, instruções e base) fica no cache do
  // provedor. Com poucas conversas, uma hora rende mais leituras do cache que
  // os 5 minutos padrão (decisão de 16/11/2026); SUPPORT_AI_CACHE_TTL=5m volta.
  const cacheTtl =
    process.env.SUPPORT_AI_CACHE_TTL?.trim() ||
    (provider === 'anthropic' ? '1h' : '');
  if (cacheTtl === '1h' || cacheTtl === '5m') ai.cache_ttl = cacheTtl;
  if (process.env.SUPPORT_AI_BASE_URL?.trim()) {
    ai.base_url = process.env.SUPPORT_AI_BASE_URL.trim();
  }
  if (process.env.SUPPORT_AI_KEY_ENV?.trim()) {
    ai.key_env = process.env.SUPPORT_AI_KEY_ENV.trim();
  }
  return ai;
}

const forbidden = (message: string): Answer => ({
  status: 403,
  body: { code: 'forbidden', message },
});

const invalid = (code: string, message: string): Answer => ({
  status: 400,
  body: { code, message },
});

/** O número cadastrado com o jeito de ler, para a tela. */
const comLegivel = (item: { numero: string }) => ({
  ...item,
  legivel: telefoneLegivel(item.numero),
});

function comLegiveis(ultimo: UltimoEnvio | null) {
  if (!ultimo) return null;
  return { ...ultimo, resultados: ultimo.resultados.map(comLegivel) };
}

const CONTACT_CACHE_MS = 60_000;

/** Só os dígitos, com o código do país: é o que o link wa.me aceita. */
export function whatsappDigits(phone: string | null | undefined) {
  const digits = String(phone ?? '').replace(/\D/g, '');
  return digits.length >= 10 && digits.length <= 15 ? digits : null;
}

/**
 * O atendimento do Atrupe pelo WhatsApp, no modelo "plataforma": o Atrupe
 * atende os próprios clientes, numa conta só do Chatwoot. O contexto do robô
 * (a camada da plataforma) só o superadmin lê e grava; a equipe que entra no
 * painel são os superadmins ativos.
 *
 * Porte de `atendimento/modelos/next/lib/atendimento.ts` do kit para o Nest:
 * a regra é a da base (`atendimento/base`), que não se edita.
 */
@Injectable()
export class AtendimentoService {
  private readonly logger = new Logger(AtendimentoService.name);
  private tools: Promise<ProjectTool[]> | null = null;
  private contactCache: { at: number; value: string | null } | null = null;
  /** As conversas sendo avisadas agora: duas passagens seguidas viram um aviso. */
  private readonly avisando = new Set<string>();
  /** O relógio e a chamada à Meta, trocados nos testes. */
  private now = () => Date.now();
  private fetchImpl: typeof fetch = (input, init) => fetch(input, init);

  constructor(
    private readonly store: AtendimentoStore,
    private readonly projectTools: AtendimentoTools,
    @Inject(ATENDIMENTO_KIT) private readonly source: AtendimentoKitSource,
  ) {}

  private async kit(): Promise<AtendimentoKit> {
    const modelo = this.source.escolhas().modelo;
    if (modelo !== 'plataforma') {
      throw new Error(
        `atendimento/escolhas.json está com o modelo "${modelo}"; esta ligação implementa só o modelo "plataforma".`,
      );
    }
    return this.source.load();
  }

  private declaredTools(): Promise<ProjectTool[]> {
    if (!this.tools) {
      this.tools = this.kit().then((kit) => this.projectTools.build(kit));
      this.tools.catch(() => (this.tools = null));
    }
    return this.tools;
  }

  person(userId: string): Promise<AtendimentoPerson | null> {
    return this.store.findPerson(userId);
  }

  /**
   * A camada da plataforma. Antes do primeiro salvamento, o ponto de partida
   * é a base de suporte que acompanha o código, com o horário da equipe.
   */
  async platformSettings(): Promise<PlatformSettings> {
    const saved = await this.store.loadPlatformSettings();
    if (saved) return saved;
    const kit = await this.kit();
    const base = this.source.defaultBase();
    return {
      ...kit.settings.defaultPlatformSettings('Atrupe'),
      // Começa sugerindo à equipe, sem responder sozinho: o superadmin passa
      // para "responder" quando o conhecimento estiver bom.
      mode: 'sugestao',
      instructions: base?.instructions ?? '',
      knowledge: (base?.knowledge ?? []).map(({ q, a }) => ({ q, a })),
      hours: TEAM_HOURS,
      // A base de suporte diz que o robô não acessa a conta do cliente:
      // nenhuma consulta ligada até o superadmin decidir o contrário.
      tools_enabled: [],
    };
  }

  /**
   * Uma versão nova da base de suporte (Markdown), aplicada sobre o contexto
   * atual sem gravar: a tela mostra o resultado e o superadmin salva.
   */
  async importBase(
    person: AtendimentoPerson | null,
    markdown: unknown,
  ): Promise<Answer> {
    if (!this.canEdit(person, 'plataforma')) {
      return forbidden('Você não pode mudar esta parte do robô.');
    }
    const text = typeof markdown === 'string' ? markdown : '';
    if (!text.trim() || text.length > 400_000) {
      return {
        status: 422,
        body: {
          code: 'invalid',
          message:
            'Envie o texto da base de suporte em Markdown (até 400 mil caracteres).',
        },
      };
    }
    const parsed = parseSupportBase(text);
    if (!parsed.knowledge.length) {
      return {
        status: 422,
        body: {
          code: 'invalid',
          message:
            'Não achei tópicos (títulos ###) na base. Confira se é o texto para o agente do WhatsApp.',
        },
      };
    }
    const kit = await this.kit();
    const { settings, summary } = applySupportBase(
      await this.platformSettings(),
      parsed,
    );
    const declared = (await this.declaredTools()).map((tool) => tool.name);
    const problems = kit.settings.validateSettings(settings, {
      declaredTools: declared,
      declaredProfiles: DECLARED_PROFILES,
      scope: 'plataforma',
    });
    if (problems.length) {
      return {
        status: 422,
        body: { code: 'invalid', message: problems[0].message, problems },
      };
    }
    return { status: 200, body: { settings, summary } };
  }

  /** Só o superadmin mexe na camada da plataforma; não há camada de cliente. */
  private canEdit(person: AtendimentoPerson | null, scope: Scope): boolean {
    return scope === 'plataforma' && Boolean(person?.isSuperadmin);
  }

  /** Cria, se faltar, a conta no Chatwoot, a conta de serviço e o robô. */
  async ensureAccount(): Promise<SupportState> {
    const kit = await this.kit();
    const escolhas = this.source.escolhas();
    const current = (await this.store.loadState(PLATFORM_TENANT)) ?? {};
    const next = await kit.provision.provisionAccount({
      chatwootUrl: env.chatwootUrl(),
      platformToken: env.platformToken(),
      state: current,
      input: {
        name: (await this.platformSettings()).brand || 'Suporte Atrupe',
        locale: 'pt_BR',
        featuresOff: escolhas.chatwoot?.features_off ?? [],
        serviceEmail: `atendimento+${PLATFORM_TENANT}@${env.serviceEmailDomain()}`,
        botName: escolhas.robo?.nome ?? 'Assistente virtual',
        botUrl: env.botPublicUrl(),
        // Conversa aberta e parada volta ao robô depois deste tempo (padrão
        // da base: 8 horas; 0 desliga).
        autoResolveHours: escolhas.chatwoot?.resolver_apos_horas,
      },
    });
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      await this.store.saveState(PLATFORM_TENANT, next);
    }
    return next;
  }

  /**
   * Quem pode entrar no painel; para os outros, a resposta de recusa. Quem
   * perdeu o acesso e ainda estava na equipe sai do Chatwoot aqui; se o
   * Chatwoot não responder, a conferência diária tira depois.
   */
  private async panelRefusal(
    kit: AtendimentoKit,
    person: AtendimentoPerson | null,
  ): Promise<Answer | null> {
    if (!person) {
      return {
        status: 401,
        body: {
          code: 'unauthenticated',
          message: 'Entre no sistema para abrir o atendimento.',
        },
      };
    }
    if (kit.settings.canEnterPanel('plataforma', person)) return null;
    await this.removeFromPanel(person.key).catch(() => false);
    return {
      status: 403,
      body: {
        code: 'not_support_staff',
        message:
          'O atendimento é só para quem faz parte da equipe de atendimento.',
      },
    };
  }

  /** O link de entrada no painel, já logado (5 minutos, uso único). */
  async enterPanel(person: AtendimentoPerson | null): Promise<Answer> {
    const kit = await this.kit();
    const refusal = await this.panelRefusal(kit, person);
    if (refusal) return refusal;
    const state = await this.ensureAccount();
    // A base grava as preferências do painel lateral a cada entrada e, só na
    // primeira, a lista de conversas em "Todas": o Chatwoot abre em "Abertas",
    // e a conversa que o robô atende fica "Pendente".
    const { state: next, userId } = await kit.provision.ensureStaffUser({
      chatwootUrl: env.chatwootUrl(),
      platformToken: env.platformToken(),
      state,
      person: { key: person.key, email: person.email, name: person.name },
    });
    await this.store.saveState(PLATFORM_TENANT, next);
    const url = await kit.provision.ssoUrl({
      chatwootUrl: env.chatwootUrl(),
      platformToken: env.platformToken(),
      userId,
    });
    return { status: 200, body: { url } };
  }

  /**
   * O que a pessoa digita no app do Chatwoot no celular: o endereço da
   * instalação e o e-mail dela. A senha ela cria em saveMobileAccess.
   */
  async mobileAccess(person: AtendimentoPerson | null): Promise<Answer> {
    const kit = await this.kit();
    const refusal = await this.panelRefusal(kit, person);
    if (refusal) return refusal;
    return {
      status: 200,
      body: { endereco: env.chatwootPublicUrl(), email: person.email },
    };
  }

  /**
   * O atendimento no celular (Maicol, 30/11/2026). O app do Chatwoot entra
   * com e-mail e senha, e a pessoa da equipe nasce no painel com uma senha
   * que ninguém conhece, porque a entrada é pelo login único. Aqui ela
   * escolhe a senha do app, e o sistema liga os avisos no celular dela
   * (AVISOS_NO_CELULAR), sem tirar os que ela já tinha ligado. A entrada pelo
   * Atrupe continua igual. A senha vai direto ao Chatwoot: não é gravada nem
   * registrada aqui.
   */
  async saveMobileAccess(
    person: AtendimentoPerson | null,
    senha: unknown,
  ): Promise<Answer> {
    const kit = await this.kit();
    const refusal = await this.panelRefusal(kit, person);
    if (refusal) return refusal;
    const problema = problemaDaSenhaDoApp(senha);
    if (problema) {
      return {
        status: 422,
        body: { code: 'mobile_password_invalid', message: problema },
      };
    }
    const state = await this.ensureAccount();
    const { state: next, userId } = await kit.provision.ensureStaffUser({
      chatwootUrl: env.chatwootUrl(),
      platformToken: env.platformToken(),
      state,
      person: { key: person.key, email: person.email, name: person.name },
    });
    await this.store.saveState(PLATFORM_TENANT, next);
    const platform = kit.chatwoot.chatwootPlatform({
      url: env.chatwootUrl(),
      token: env.platformToken(),
    });
    try {
      await platform.updateUser(userId, { password: senha });
    } catch (error) {
      if ((error as { status?: number })?.status !== 422) throw error;
      return {
        status: 422,
        body: {
          code: 'mobile_password_refused',
          message:
            'O painel de atendimento não aceitou esta senha. Use letra maiúscula, letra minúscula, número e símbolo.',
        },
      };
    }
    // A senha já vale. Os avisos são gravados com o token da própria pessoa;
    // se falharem, ela liga no app, em Configurações › Notificações.
    let avisos = true;
    try {
      const token = (await platform.user(userId))?.access_token;
      if (!token) throw new Error('o Chatwoot não devolveu o token da pessoa');
      const url = `${env.chatwootUrl().replace(/\/+$/, '')}/api/v1/accounts/${Number(next.account_id)}/notification_settings`;
      const headers = kit.request.chatwootAuth(token);
      const current = await kit.request.requestJson(url, {
        headers,
        service: 'chatwoot',
      });
      const flags = (value: unknown): string[] =>
        Array.isArray(value) ? value.map(String) : [];
      await kit.request.requestJson(url, {
        method: 'PUT',
        headers,
        service: 'chatwoot',
        body: {
          notification_settings: {
            selected_email_flags: flags(current?.selected_email_flags),
            selected_push_flags: [
              ...new Set([
                ...flags(current?.selected_push_flags),
                ...AVISOS_NO_CELULAR,
              ]),
            ],
          },
        },
      });
    } catch (error) {
      avisos = false;
      this.logger.warn(
        `Atendimento: avisos no celular não ligados para ${person.key}: ${(error as Error).message}`,
      );
    }
    this.logger.log(`Senha do app do atendimento criada por ${person.key}.`);
    return {
      status: 200,
      body: {
        ok: true,
        avisos,
        endereco: env.chatwootPublicUrl(),
        email: person.email,
      },
    };
  }

  /**
   * Tira a pessoa da equipe no Chatwoot; as conversas atribuídas a ela voltam
   * para a fila. Nunca tira a conta de serviço nem a de repasse.
   */
  async removeFromPanel(personKey: string): Promise<boolean> {
    const state = await this.store.loadState(PLATFORM_TENANT);
    if (!state?.staff?.[personKey]) return false;
    const kit = await this.kit();
    const { state: next, removed } = await kit.provision.removeStaffUser({
      chatwootUrl: env.chatwootUrl(),
      platformToken: env.platformToken(),
      state,
      personKey,
    });
    await this.store.saveState(PLATFORM_TENANT, next);
    return removed !== null;
  }

  /**
   * Conferência da equipe: tira do Chatwoot quem deixou de ser superadmin
   * ativo e aponta quem está na conta sem ter sido posto pelo sistema.
   */
  async syncPanelStaff() {
    const state = await this.store.loadState(PLATFORM_TENANT);
    if (!state?.account_id) {
      return { removed: [], unknown: [], skipped: 'no_account' as const };
    }
    const kit = await this.kit();
    const result = await kit.provision.syncStaff({
      chatwootUrl: env.chatwootUrl(),
      platformToken: env.platformToken(),
      state,
      keepKeys: await this.store.listPanelPeople(),
    });
    if (result.removed.length) {
      await this.store.saveState(PLATFORM_TENANT, result.state);
    }
    return {
      removed: result.removed,
      unknown: result.unknown,
      skipped: result.skipped,
    };
  }

  async readSettings(
    person: AtendimentoPerson | null,
    scope: Scope,
  ): Promise<Answer> {
    if (!this.canEdit(person, scope)) {
      return forbidden('Você não pode ver esta parte do robô.');
    }
    const kit = await this.kit();
    const [settings, tools] = await Promise.all([
      this.platformSettings(),
      this.declaredTools(),
    ]);
    const editable = kit.settings.editableGroups(scope, 'plataforma', settings);
    return {
      status: 200,
      body: {
        model: 'plataforma',
        scope,
        settings,
        editable,
        // Os perfis de quem escreve: o cartão "Perfis" mostra um bloco para cada um.
        profiles: DECLARED_PROFILES,
        tools: tools.map(({ name, description }) => ({ name, description })),
        media: await this.mediaSupport(kit, editable, settings),
      },
    };
  }

  /**
   * O robô consegue ouvir áudio? A tela esconde "Ouvir áudios" quando ele não
   * tem quem transcreva (o /health dele diz). Sem o endereço do robô neste
   * ambiente (homolog), não se sabe: null, e a tela mostra tudo.
   */
  private async mediaSupport(
    kit: AtendimentoKit,
    editable: string[],
    settings: PlatformSettings,
  ): Promise<{ audio: boolean | null }> {
    const botUrl = process.env.SUPPORT_BOT_PUBLIC_URL?.trim();
    if (!editable.includes('midia') || !botUrl) return { audio: null };
    return kit.contract.mediaSupport({
      ai: { ...defaultAi(), ...(settings.ai ?? {}) },
      botUrl,
    });
  }

  async writeSettings(
    person: AtendimentoPerson | null,
    scope: Scope,
    incoming: unknown,
  ): Promise<Answer> {
    if (!this.canEdit(person, scope)) {
      return forbidden('Você não pode mudar esta parte do robô.');
    }
    const kit = await this.kit();
    const declared = (await this.declaredTools()).map((tool) => tool.name);
    const problems = kit.settings.validateSettings(incoming, {
      declaredTools: declared,
      declaredProfiles: DECLARED_PROFILES,
      scope,
    });
    if (problems.length) {
      return {
        status: 422,
        body: {
          code: 'invalid',
          message: 'Confira os campos marcados.',
          problems,
        },
      };
    }
    const before = await this.platformSettings();
    await this.store.savePlatformSettings(incoming as PlatformSettings);
    this.logger.log(`Camada da plataforma do robô salva por ${person.key}.`);
    const changed =
      JSON.stringify(before.groups ?? null) !==
      JSON.stringify((incoming as PlatformSettings).groups ?? null);
    const aviso = changed ? await this.applyGroups() : null;
    return { status: 200, body: { ok: true, ...(aviso ? { aviso } : {}) } };
  }

  /** O que vale para os grupos do WhatsApp: no modelo plataforma, a camada da plataforma. */
  private async groupsFor() {
    const kit = await this.kit();
    return kit.settings.groupSettings({
      model: 'plataforma',
      platform: await this.platformSettings(),
      client: null,
    });
  }

  /**
   * Grupos do WhatsApp (só na rota não oficial): liga ou desliga o repasse dos
   * grupos no OpenWA conforme a configuração do robô e dá a cada grupo, no
   * painel, o nome que ele tem no WhatsApp. Roda ao salvar a configuração e na
   * conferência de 15 minutos, que nomeia os grupos novos.
   */
  async syncWhatsappGroups() {
    const state = await this.store.loadState(PLATFORM_TENANT);
    if (
      !state?.account_id ||
      !(state.inboxes ?? []).some((inbox) => inbox.route === 'nao_oficial')
    ) {
      return { skipped: 'no_unofficial' as const };
    }
    const kit = await this.kit();
    const groups = await this.groupsFor();
    const result = await kit.provision.syncOpenWAGroups({
      chatwootUrl: env.chatwootUrl(),
      state,
      openwaUrl: env.openwaUrl(),
      openwaApiKey: env.openwaApiKey(),
      relay: groups.mode !== 'fora',
    });
    return { skipped: null, mode: groups.mode, ...result };
  }

  /** Depois de salvar uma mudança nos grupos: aplica na hora; se o OpenWA não responder, a rotina aplica depois. */
  private async applyGroups(): Promise<string | null> {
    try {
      await this.syncWhatsappGroups();
      return null;
    } catch (error) {
      this.logger.warn(
        `Grupos do WhatsApp não aplicados ao salvar: ${(error as { code?: string }).code ?? (error as Error).message}`,
      );
      return 'A configuração foi salva. A mudança nos grupos vale na próxima conferência, porque o WhatsApp não respondeu agora.';
    }
  }

  /** Os grupos da equipe e quem pode entrar neles, para a tela Grupos da equipe. */
  async teamGroups(person: AtendimentoPerson | null): Promise<Answer> {
    if (!person?.isSuperadmin) {
      return forbidden(
        'Só quem administra o atendimento cuida dos grupos da equipe.',
      );
    }
    const [state, people] = await Promise.all([
      this.store.loadState(PLATFORM_TENANT),
      this.store.teamPeople(),
    ]);
    return {
      status: 200,
      body: {
        grupos: Object.entries(state?.team_groups ?? {}).map(
          ([chave, group]) => ({
            chave,
            nome: group.name,
            membros: group.members,
            etiquetas: group.labels,
            arquivado: group.archived,
          }),
        ),
        pessoas: people.map(({ key, name }) => ({ chave: key, nome: name })),
      },
    };
  }

  /**
   * Cria (sem chave) ou muda um grupo da equipe: uma conversa interna no
   * painel, vista só por quem está nela. Só entra quem pode atender (os
   * superadmins ativos); quem ainda não abriu o painel entra na equipe agora.
   */
  async saveTeamGroup(
    person: AtendimentoPerson | null,
    body: {
      chave?: string;
      nome?: string;
      membros?: string[];
      etiquetas?: string[];
    },
  ): Promise<Answer> {
    if (!person?.isSuperadmin) {
      return forbidden('Você não pode mudar os grupos da equipe.');
    }
    const kit = await this.kit();
    const people = new Map(
      (await this.store.teamPeople()).map((item) => [item.key, item]),
    );
    const members = (Array.isArray(body.membros) ? body.membros : []).filter(
      (key) => typeof key === 'string' && people.has(key),
    );
    let state = await this.ensureAccount();
    for (const key of members) {
      if (state.staff?.[key]) continue;
      const item = people.get(key)!;
      state = (
        await kit.provision.ensureStaffUser({
          chatwootUrl: env.chatwootUrl(),
          platformToken: env.platformToken(),
          state,
          person: { key, email: item.email, name: item.name },
        })
      ).state;
    }
    await this.store.saveState(PLATFORM_TENANT, state);
    const chave =
      (typeof body.chave === 'string' && body.chave.trim()) ||
      `g-${randomUUID().slice(0, 8)}`;
    const result = await kit.provision.saveTeamGroup({
      chatwootUrl: env.chatwootUrl(),
      state,
      group: {
        key: chave,
        name: typeof body.nome === 'string' ? body.nome : '',
        members,
        labels: Array.isArray(body.etiquetas) ? body.etiquetas : [],
      },
    });
    await this.store.saveState(PLATFORM_TENANT, result.state);
    this.logger.log(`Grupo da equipe ${chave} salvo por ${person.key}.`);
    return { status: 200, body: { ok: true, chave, fora: result.missing } };
  }

  /** Arquiva um grupo da equipe: todos saem dele e o histórico fica guardado. */
  async archiveTeamGroup(
    person: AtendimentoPerson | null,
    chave: string,
  ): Promise<Answer> {
    if (!person?.isSuperadmin) {
      return forbidden('Você não pode mudar os grupos da equipe.');
    }
    const state = await this.store.loadState(PLATFORM_TENANT);
    if (!chave || !state?.team_groups?.[chave]) {
      return {
        status: 404,
        body: { code: 'not_found', message: 'Este grupo não existe.' },
      };
    }
    const kit = await this.kit();
    const result = await kit.provision.archiveTeamGroup({
      chatwootUrl: env.chatwootUrl(),
      state,
      key: chave,
    });
    await this.store.saveState(PLATFORM_TENANT, result.state);
    this.logger.log(`Grupo da equipe ${chave} arquivado por ${person.key}.`);
    return { status: 200, body: { ok: true } };
  }

  /**
   * A rotina dos grupos da equipe: reabre o grupo que a resolução automática
   * fechou e tira da lista quem saiu da equipe.
   */
  async syncTeamGroups() {
    const state = await this.store.loadState(PLATFORM_TENANT);
    if (!state?.team_groups || !state.account_id) {
      return { skipped: 'no_groups' as const, reopened: [], pruned: [] };
    }
    const kit = await this.kit();
    const result = await kit.provision.syncTeamGroups({
      chatwootUrl: env.chatwootUrl(),
      state,
    });
    if (result.pruned.length) {
      // Relê antes de gravar, como na conferência do número: o estado pode ter
      // mudado (um número conectado, um grupo salvo) enquanto o Chatwoot
      // respondia. Só os grupos podados mudam, e pela equipe relida.
      const fresh = (await this.store.loadState(PLATFORM_TENANT)) ?? state;
      const groups = { ...(fresh.team_groups ?? {}) };
      for (const key of result.pruned) {
        const group = groups[key];
        if (!group) continue;
        groups[key] = {
          ...group,
          members: (group.members ?? []).filter((member) =>
            Boolean(fresh.staff?.[member]),
          ),
        };
      }
      await this.store.saveState(PLATFORM_TENANT, {
        ...fresh,
        team_groups: groups,
      });
    }
    return {
      skipped: null,
      reopened: result.reopened,
      pruned: result.pruned,
    };
  }

  async listSuggestions(
    person: AtendimentoPerson | null,
    scope: Scope,
  ): Promise<Answer> {
    if (!this.canEdit(person, scope)) {
      return forbidden('Você não revisa estas sugestões.');
    }
    const items = await this.store.listSuggestions({ owner: 'plataforma' });
    return {
      status: 200,
      body: {
        suggestions: items.map(({ id, q, a, why, at }) => ({
          id,
          q,
          a,
          why,
          at,
          tenant: null,
        })),
      },
    };
  }

  /** Aprovar põe a pergunta e a resposta, com as edições, no conhecimento. */
  async decideSuggestion(
    person: AtendimentoPerson | null,
    id: string,
    body: { decisao?: string; q?: string; a?: string },
  ): Promise<Answer> {
    if (!['aprovar', 'descartar'].includes(String(body?.decisao))) {
      return {
        status: 400,
        body: {
          code: 'decision_missing',
          message: 'Escolha aprovar ou descartar.',
        },
      };
    }
    const pending = this.canEdit(person, 'plataforma')
      ? await this.store.listSuggestions({ owner: 'plataforma' })
      : [];
    const item = pending.find((suggestion) => suggestion.id === id);
    if (!item) {
      return {
        status: 404,
        body: { code: 'not_found', message: 'Esta sugestão não existe mais.' },
      };
    }
    if (body.decisao === 'aprovar') {
      const entry = {
        q: String(body.q ?? item.q).trim(),
        a: String(body.a ?? item.a).trim(),
      };
      if (!entry.q || !entry.a) {
        return {
          status: 422,
          body: {
            code: 'invalid',
            message: 'A pergunta e a resposta precisam de texto.',
          },
        };
      }
      const platform = await this.platformSettings();
      const next = {
        ...platform,
        knowledge: [...(platform.knowledge ?? []), entry],
      };
      const kit = await this.kit();
      const declared = (await this.declaredTools()).map((tool) => tool.name);
      const problems = kit.settings.validateSettings(next, {
        declaredTools: declared,
        declaredProfiles: DECLARED_PROFILES,
        scope: 'plataforma',
      });
      if (problems.length) {
        return {
          status: 422,
          body: {
            code: 'invalid',
            message: problems[0].message,
            problems,
          },
        };
      }
      await this.store.savePlatformSettings(next);
    }
    await this.store.takeSuggestion(id);
    return { status: 200, body: { ok: true } };
  }

  async gaps(
    person: AtendimentoPerson | null,
    scope: Scope,
    days: number,
  ): Promise<Answer> {
    if (!this.canEdit(person, scope)) {
      return forbidden('Você não vê este relatório.');
    }
    const kit = await this.kit();
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    const events = await this.store.listEvents({ since });
    return {
      status: 200,
      body: {
        groups: kit.report.summarizeGaps(events, { days }),
        categories: kit.report.GAP_CATEGORIES,
      },
    };
  }

  async whatsapp(person: AtendimentoPerson | null): Promise<Answer> {
    if (!person?.isSuperadmin) {
      return forbidden('Só quem administra o atendimento conecta o número.');
    }
    const kit = await this.kit();
    const state = (await this.store.loadState(PLATFORM_TENANT)) ?? {};
    const inboxes = kit.health.currentInboxes(state);
    if (!inboxes.length) {
      return {
        status: 200,
        body: {
          connected: false,
          route: null,
          status: null,
          qrCode: null,
          level: null,
          findings: [],
          channels: [],
          cliente: { inbox_id: null, escolhido: false, numero: null },
        },
      };
    }
    const contact = await this.customerChannels(kit, state);
    const seenPhone = (id: number) =>
      contact.channels.find((item) => item.inbox_id === id)?.phone ?? null;
    // Um item por canal: o número oficial e o do WhatsApp Web podem estar de pé
    // ao mesmo tempo. Os campos de cima repetem o canal ligado por último.
    const channels: Array<Record<string, unknown>> = [];
    for (const inbox of inboxes) {
      if (inbox.route === 'oficial') {
        const report = await kit.health.checkWhatsappHealth({
          chatwootUrl: env.chatwootUrl(),
          state,
          inboxes: [inbox],
        });
        const current = report.inboxes[0];
        channels.push({
          inbox_id: inbox.id,
          route: 'oficial',
          phone: inbox.phone ?? null,
          connected: current.level !== 'fora',
          status: null,
          qrCode: null,
          level: current.level,
          findings: current.findings,
          // O retorno a cadastrar no app da Meta, sempre à mão (antes só
          // aparecia uma vez, logo depois de conectar)
          metaWebhook: await this.metaWebhookOf(kit, state, inbox.id),
        });
      } else {
        const status = await kit.provision.whatsappStatus({
          openwaUrl: env.openwaUrl(),
          openwaApiKey: env.openwaApiKey(),
          sessionId: inbox.session_id,
        });
        channels.push({
          inbox_id: inbox.id,
          route: 'nao_oficial',
          // O WhatsApp Web não guarda o número: vem da última conferência.
          phone: inbox.phone ?? seenPhone(inbox.id),
          connected: status.status === 'ready',
          ...status,
        });
      }
    }
    const latest = { ...channels[channels.length - 1] };
    delete latest.inbox_id;
    delete latest.phone;
    // O retorno da Meta é de cada caixa: fica só no bloco dela
    delete latest.metaWebhook;
    return {
      status: 200,
      body: { ...latest, channels, cliente: contact.cliente },
    };
  }

  /**
   * Os canais de pé com o número de cada um, e o que os clientes chamam pelo
   * sistema: o escolhido pelo superadmin; sem escolha, ou se ele deixou de ser
   * usado, o único canal ou, com os dois, o oficial.
   */
  private async customerChannels(
    kit: AtendimentoKit,
    state: SupportState | null,
  ) {
    const setting = await this.store.loadCustomerContact();
    const channels = kit.health.currentInboxes(state).map((inbox) => ({
      inbox_id: inbox.id,
      route: inbox.route,
      phone:
        whatsappDigits(inbox.phone) ??
        setting.numeros[String(inbox.id)] ??
        null,
    }));
    const picked = channels.find((item) => item.inbox_id === setting.inbox_id);
    const chosen =
      picked ??
      (channels.length === 1
        ? channels[0]
        : (channels.find((item) => item.route === 'oficial') ??
          channels[channels.length - 1] ??
          null));
    return {
      channels,
      cliente: {
        inbox_id: chosen?.inbox_id ?? null,
        escolhido: Boolean(picked),
        numero: chosen?.phone ?? null,
      },
    };
  }

  /**
   * O número que o sistema mostra aos clientes: o botão do WhatsApp, o "?" e
   * as páginas de conta suspensa e de senha. Rota pública, porque é a linha do
   * suporte; guardado por um minuto para não ler o banco a cada página.
   */
  async customerContact(): Promise<{ whatsapp: string | null }> {
    const cached = this.contactCache;
    if (cached && Date.now() - cached.at < CONTACT_CACHE_MS) {
      return { whatsapp: cached.value };
    }
    let value: string | null = null;
    try {
      const kit = await this.kit();
      const state = await this.store.loadState(PLATFORM_TENANT);
      value = (await this.customerChannels(kit, state)).cliente.numero;
    } catch (error) {
      // Sem atendimento configurado neste ambiente, as telas escondem o botão.
      this.logger.warn(
        `Número do suporte para os clientes: ${(error as { code?: string }).code ?? (error as Error).message}`,
      );
    }
    this.contactCache = { at: Date.now(), value };
    return { whatsapp: value };
  }

  /** Com os dois números ligados, o superadmin escolhe qual os clientes chamam. */
  async chooseCustomerChannel(
    person: AtendimentoPerson | null,
    inboxId: unknown,
  ): Promise<Answer> {
    if (!person?.isSuperadmin) {
      return forbidden('Você não pode mudar o número.');
    }
    const kit = await this.kit();
    const id = Number(inboxId);
    const state = await this.store.loadState(PLATFORM_TENANT);
    if (!kit.health.currentInboxes(state).some((inbox) => inbox.id === id)) {
      return {
        status: 409,
        body: {
          code: 'inbox_not_connected',
          message:
            'Este número não está mais ligado ao atendimento. Atualize a tela.',
        },
      };
    }
    await this.store.saveCustomerContact({ inbox_id: id });
    this.contactCache = null;
    return { status: 200, body: { ok: true } };
  }

  /** A caixa do número oficial, pela conta de serviço do atendimento. */
  private officialAccount(kit: AtendimentoKit, state: SupportState) {
    if (!state.account_id || !state.service_token) return null;
    return kit.chatwoot.chatwootAccount({
      url: env.chatwootUrl(),
      token: state.service_token,
      accountId: state.account_id,
    });
  }

  /**
   * A URL de retorno e o token de verificação da caixa oficial. Sem resposta
   * do Chatwoot, nulo: a tela do número continua abrindo.
   */
  private async metaWebhookOf(
    kit: AtendimentoKit,
    state: SupportState,
    inboxId: number,
  ) {
    try {
      const inbox = await this.officialAccount(kit, state)?.inbox(inboxId);
      if (!inbox) return null;
      const token = inbox.provider_config?.webhook_verify_token;
      return {
        callbackUrl: inbox.callback_webhook_url ?? null,
        verifyToken: typeof token === 'string' && token ? token : null,
      };
    } catch (error) {
      this.logger.warn(
        `Atendimento: retorno da Meta não lido (caixa ${inboxId}): ${(error as Error).message}`,
      );
      return null;
    }
  }

  /**
   * Gera um token de verificação novo para a caixa oficial (Maicol,
   * 29/11/2026). O resto da configuração da caixa é lido antes e gravado
   * igual. O token só é conferido quando o retorno é cadastrado no app da
   * Meta: o cadastro que já existe continua valendo.
   */
  async renewVerifyToken(
    person: AtendimentoPerson | null,
    inboxId: unknown,
  ): Promise<Answer> {
    if (!person?.isSuperadmin) {
      return forbidden('Você não pode gerar o token.');
    }
    const kit = await this.kit();
    const id = Number(inboxId);
    const state = (await this.store.loadState(PLATFORM_TENANT)) ?? {};
    const official = kit.health
      .currentInboxes(state)
      .some((inbox) => inbox.id === id && inbox.route === 'oficial');
    const account = official ? this.officialAccount(kit, state) : null;
    if (!account) {
      return {
        status: 409,
        body: {
          code: 'inbox_not_connected',
          message:
            'Este número não está mais ligado ao atendimento. Atualize a tela.',
        },
      };
    }
    const unavailable: Answer = {
      status: 502,
      body: {
        code: 'verify_token_not_saved',
        message:
          'O painel de atendimento não gravou o token novo. O anterior continua valendo. Tente de novo.',
      },
    };
    try {
      const current = await account.inbox(id);
      if (!current?.provider_config) return unavailable;
      const verifyToken = randomBytes(16).toString('hex');
      const updated = await account.updateInbox(id, {
        channel: {
          provider_config: {
            ...current.provider_config,
            webhook_verify_token: verifyToken,
          },
        },
      });
      const saved = updated?.provider_config?.webhook_verify_token;
      // Só mostra como novo o token que o Chatwoot confirmou ter gravado
      if (saved !== verifyToken) return unavailable;
      return {
        status: 200,
        body: {
          metaWebhook: {
            callbackUrl:
              updated?.callback_webhook_url ??
              current.callback_webhook_url ??
              null,
            verifyToken,
          },
        },
      };
    } catch (error) {
      this.logger.warn(
        `Atendimento: token de verificação não gravado (caixa ${id}): ${(error as Error).message}`,
      );
      return unavailable;
    }
  }

  /**
   * O número oficial com o token e os IDs da Meta, lidos da caixa no Chatwoot:
   * o token não fica guardado no Atrupe. Nulo sem o número oficial ligado.
   */
  private async officialChannel(
    kit: AtendimentoKit,
    state: SupportState | null,
  ): Promise<CanalOficial | null> {
    if (!state) return null;
    const inbox = kit.health
      .currentInboxes(state)
      .find((item) => item.route === 'oficial');
    const account = inbox ? this.officialAccount(kit, state) : null;
    if (!inbox || !account) return null;
    const config = (await account.inbox(inbox.id))?.provider_config ?? {};
    const token = typeof config.api_key === 'string' ? config.api_key : '';
    const phoneNumberId = String(config.phone_number_id ?? '');
    if (!token || !phoneNumberId) return null;
    return {
      token,
      phoneNumberId,
      wabaId: config.business_account_id
        ? String(config.business_account_id)
        : null,
    };
  }

  /**
   * A tela "Avisar a equipe no WhatsApp" (Super Admin › Atendimento ›
   * WhatsApp): os números cadastrados, se o número oficial está ligado, em que
   * pé está o modelo na Meta e o último envio.
   */
  async teamAlerts(person: AtendimentoPerson | null): Promise<Answer> {
    if (!person?.isSuperadmin) {
      return forbidden('Só quem administra o atendimento vê estes avisos.');
    }
    const kit = await this.kit();
    const [config, registro, state, platform] = await Promise.all([
      this.store.loadTeamAlerts(),
      this.store.loadAlertLog(),
      this.store.loadState(PLATFORM_TENANT),
      this.platformSettings(),
    ]);
    let oficial = false;
    let situacao: SituacaoModelo | null = null;
    let problema: string | null = null;
    try {
      const canal = await this.officialChannel(kit, state);
      oficial = Boolean(canal);
      if (canal) {
        situacao = await situacaoDoModelo({ canal, fetchImpl: this.fetchImpl });
      }
    } catch (error) {
      problema = (error as Error).message;
    }
    return {
      status: 200,
      body: {
        numeros: config.numeros.map(comLegivel),
        oficial,
        modelo: {
          nome: MODELO_AVISO.nome,
          idioma: MODELO_AVISO.idioma,
          texto: MODELO_AVISO.texto,
          situacao,
          problema,
        },
        lembreteAposMin: LEMBRETE_APOS_MIN,
        // O robô só conta as passagens ao sistema com o relatório das lacunas
        // ligado na tela do robô; desligado, o aviso não sai.
        relatorio: platform.report?.enabled !== false,
        ultimo: comLegiveis(registro.ultimo),
      },
    };
  }

  /** Grava a lista de números avisados (até 10), no formato da Meta. */
  async saveTeamAlerts(
    person: AtendimentoPerson | null,
    body: unknown,
  ): Promise<Answer> {
    if (!person?.isSuperadmin) {
      return forbidden('Você não pode mudar estes avisos.');
    }
    const lista = (body as { numeros?: unknown } | null)?.numeros;
    if (!Array.isArray(lista)) {
      return invalid('numeros_invalidos', 'Mande a lista de números.');
    }
    if (lista.length > MAX_NUMEROS) {
      return invalid('muitos_numeros', `Cadastre até ${MAX_NUMEROS} números.`);
    }
    const numeros: NumeroAviso[] = [];
    for (const item of lista as Array<Record<string, unknown> | null>) {
      const bruto = String(item?.numero ?? '').trim();
      const numero = numeroDoAviso(bruto);
      if (!numero) {
        return invalid(
          'numero_invalido',
          `"${bruto.slice(0, 30)}" não parece um número de WhatsApp. Escreva com o DDD, por exemplo (47) 99262-1081.`,
        );
      }
      if (numeros.some((salvo) => salvo.numero === numero)) continue;
      numeros.push({
        numero,
        nome: String(item?.nome ?? '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60),
      });
    }
    await this.store.saveTeamAlerts({ numeros });
    return {
      status: 200,
      body: { ok: true, numeros: numeros.map(comLegivel) },
    };
  }

  /** acao "pedir_modelo" pede o modelo à Meta; acao "teste" manda um aviso de teste. */
  async teamAlertAction(
    person: AtendimentoPerson | null,
    acao: unknown,
  ): Promise<Answer> {
    if (!person?.isSuperadmin) {
      return forbidden('Você não pode mandar estes avisos.');
    }
    if (acao !== 'pedir_modelo' && acao !== 'teste') {
      return invalid('acao_invalida', 'Ação desconhecida.');
    }
    const kit = await this.kit();
    const state = await this.store.loadState(PLATFORM_TENANT);
    const canal = await this.officialChannel(kit, state);
    if (!canal) {
      return {
        status: 409,
        body: {
          code: 'sem_numero_oficial',
          message:
            'O aviso sai pelo número oficial do atendimento, que não está ligado. Conecte o número oficial nesta tela.',
        },
      };
    }
    if (acao === 'pedir_modelo') {
      const pedido = await pedirModelo({ canal, fetchImpl: this.fetchImpl });
      if (!pedido.ok) {
        return {
          status: 502,
          body: { code: pedido.codigo, message: pedido.erro },
        };
      }
      const situacao = await situacaoDoModelo({
        canal,
        fetchImpl: this.fetchImpl,
      }).catch(() => 'em_analise' as const);
      return { status: 200, body: { ok: true, situacao } };
    }
    const { numeros } = await this.store.loadTeamAlerts();
    if (!numeros.length) {
      return {
        status: 409,
        body: {
          code: 'sem_numeros',
          message: 'Cadastre e salve pelo menos um número antes do teste.',
        },
      };
    }
    const resultados = await this.sendToTeam(canal, numeros, [
      'teste do aviso',
      'nenhuma conversa está esperando, é só um teste',
      `${env.chatwootPublicUrl().replace(/\/+$/, '')}/app/accounts/${state?.account_id}/dashboard`,
    ]);
    this.logAlert('teste', null, resultados);
    const ultimo: UltimoEnvio = {
      em: new Date(this.now()).toISOString(),
      tipo: 'teste',
      conversa: null,
      resultados,
    };
    await this.recordAlerts((registro) => ({ ...registro, ultimo }));
    return { status: 200, body: { ultimo: comLegiveis(ultimo) } };
  }

  /**
   * O robô passou a conversa para a equipe (rota events): avisa os números
   * cadastrados. Um aviso por conversa a cada 30 minutos, porque o robô pode
   * passar a mesma conversa de novo enquanto a pessoa espera. "nao_sei" não
   * conta: nessa hora o robô só ofereceu a equipe, e a conversa segue com ele.
   * "volta" (o robô voltou porque a equipe não respondeu a pessoa a tempo)
   * avisa mesmo dentro dos 30 minutos: o robô só volta depois de uma resposta
   * da equipe, então é uma espera nova.
   */
  async notifyHandoff(accountId: number, event: GapEventPayload) {
    if (event?.kind !== 'handoff' || event.category === 'nao_sei') return;
    const conversa = Number(event.conversation_id);
    if (!Number.isInteger(conversa) || conversa <= 0) return;
    const chave = `${accountId}:${conversa}`;
    if (this.avisando.has(chave)) return;
    this.avisando.add(chave);
    try {
      const { numeros } = await this.store.loadTeamAlerts();
      if (!numeros.length) return;
      const agora = this.now();
      const antes = (await this.store.loadAlertLog()).pendentes[chave];
      if (
        antes &&
        event.category !== 'volta' &&
        agora - Date.parse(antes.desde) < INTERVALO_POR_CONVERSA_MIN * 60_000
      ) {
        return;
      }
      const kit = await this.kit();
      const state = await this.store.loadState(PLATFORM_TENANT);
      const canal = await this.officialChannel(kit, state);
      if (!canal || !state) {
        this.logger.warn(
          `Aviso à equipe (conversa ${conversa}) não saiu: o número oficial não está ligado.`,
        );
        return;
      }
      const cliente = await this.clientOf(kit, state, conversa);
      const assunto = variavelDoModelo(assuntoDoAviso(event));
      const resultados = await this.sendToTeam(canal, numeros, [
        cliente,
        assunto,
        linkDaConversa(env.chatwootPublicUrl(), accountId, conversa),
      ]);
      this.logAlert('aviso', conversa, resultados);
      const desde = new Date(agora).toISOString();
      await this.recordAlerts((registro) => ({
        pendentes: {
          ...semVencidos(registro.pendentes, agora),
          [chave]: {
            conta: accountId,
            conversa,
            desde,
            lembrado: false,
            cliente,
            assunto,
          },
        },
        ultimo: { em: desde, tipo: 'aviso', conversa, resultados },
      }));
    } finally {
      this.avisando.delete(chave);
    }
  }

  /**
   * A cada 5 minutos (AtendimentoAvisosCron): a conversa avisada há 30
   * minutos ou mais, sem resposta de uma pessoa e ainda aberta, ganha um
   * lembrete. A que foi respondida, resolvida ou adiada sai da lista; as
   * outras saem depois de 24 horas.
   */
  async remindWaiting(): Promise<{ lembrados: number; encerrados: number }> {
    const agora = this.now();
    const registro = await this.store.loadAlertLog();
    // Só o que está no prazo de guarda: depois de uma parada da API, uma
    // conversa de ontem não ganha lembrete atrasado.
    const guardados = semVencidos(registro.pendentes, agora);
    const vencidos = Object.entries(guardados).filter(
      ([, item]) =>
        !item.lembrado &&
        agora - Date.parse(item.desde) >= LEMBRETE_APOS_MIN * 60_000,
    );
    if (!vencidos.length) {
      if (
        Object.keys(guardados).length !== Object.keys(registro.pendentes).length
      ) {
        await this.recordAlerts((fresh) => ({
          ...fresh,
          pendentes: semVencidos(fresh.pendentes, agora),
        }));
      }
      return { lembrados: 0, encerrados: 0 };
    }
    const kit = await this.kit();
    const state = await this.store.loadState(PLATFORM_TENANT);
    const account = state ? this.officialAccount(kit, state) : null;
    const { numeros } = await this.store.loadTeamAlerts();
    const canal = numeros.length
      ? await this.officialChannel(kit, state).catch(() => null)
      : null;
    const mudancas = new Map<string, 'sai' | 'lembrado'>();
    let ultimo: UltimoEnvio | null = null;
    for (const [chave, item] of vencidos) {
      if (!account) break;
      let situacao: 'esperando' | 'encerrada';
      try {
        situacao = await this.waitingState(account, item);
      } catch (error) {
        // O Chatwoot não respondeu: a conversa fica para a próxima volta.
        this.logger.warn(
          `Lembrete à equipe (conversa ${item.conversa}) adiado: ${(error as Error).message}`,
        );
        continue;
      }
      if (situacao === 'encerrada') {
        mudancas.set(chave, 'sai');
        continue;
      }
      if (!canal || !state) continue;
      const resultados = await this.sendToTeam(canal, numeros, [
        item.cliente,
        variavelDoModelo(
          `lembrete, ${LEMBRETE_APOS_MIN} minutos sem resposta. ${item.assunto}`,
        ),
        linkDaConversa(env.chatwootPublicUrl(), item.conta, item.conversa),
      ]);
      this.logAlert('lembrete', item.conversa, resultados);
      mudancas.set(chave, 'lembrado');
      ultimo = {
        em: new Date(this.now()).toISOString(),
        tipo: 'lembrete',
        conversa: item.conversa,
        resultados,
      };
    }
    await this.recordAlerts((fresh) => {
      const pendentes = semVencidos(fresh.pendentes, agora);
      for (const [chave, mudanca] of mudancas) {
        const atual = pendentes[chave];
        // Uma passagem nova da mesma conversa no meio da volta fica como veio.
        if (!atual || atual.desde !== registro.pendentes[chave]?.desde) {
          continue;
        }
        if (mudanca === 'sai') delete pendentes[chave];
        else pendentes[chave] = { ...atual, lembrado: true };
      }
      return { pendentes, ultimo: ultimo ?? fresh.ultimo };
    });
    const contagem = [...mudancas.values()];
    return {
      lembrados: contagem.filter((item) => item === 'lembrado').length,
      encerrados: contagem.filter((item) => item === 'sai').length,
    };
  }

  /**
   * A conversa avisada ainda espera a equipe? Uma resposta de pessoa (pelo
   * painel ou pelo celular do número) depois do aviso, ou a conversa
   * resolvida ou adiada, encerra a espera.
   */
  private async waitingState(
    account: ReturnType<ChatwootClients['chatwootAccount']>,
    item: AvisoPendente,
  ): Promise<'esperando' | 'encerrada'> {
    const desde = Date.parse(item.desde) / 1000;
    const mensagens = await account.messages(item.conversa);
    const respondida = mensagens.some(
      (mensagem) =>
        Number(mensagem.message_type) === 1 &&
        !mensagem.private &&
        mensagem.sender?.type === 'user' &&
        Number(mensagem.created_at) >= desde,
    );
    if (respondida) return 'encerrada';
    const conversa = await account.conversation(item.conversa);
    return conversa?.status === 'resolved' || conversa?.status === 'snoozed'
      ? 'encerrada'
      : 'esperando';
  }

  /** Quem escreveu, pelo contato da conversa no Chatwoot. */
  private async clientOf(
    kit: AtendimentoKit,
    state: SupportState,
    conversa: number,
  ): Promise<string> {
    try {
      const conversation = await this.officialAccount(kit, state)?.conversation(
        conversa,
      );
      return variavelDoModelo(clienteDoAviso(conversation?.meta?.sender), 100);
    } catch {
      return 'não identificado';
    }
  }

  /** Um número por vez: são poucos, e a falha de um não impede os outros. */
  private async sendToTeam(
    canal: CanalOficial,
    numeros: NumeroAviso[],
    variaveis: string[],
  ): Promise<ResultadoEnvio[]> {
    const resultados: ResultadoEnvio[] = [];
    for (const item of numeros) {
      resultados.push(
        await enviarModelo({
          canal,
          para: item.numero,
          variaveis,
          fetchImpl: this.fetchImpl,
        }),
      );
    }
    return resultados;
  }

  private logAlert(
    tipo: UltimoEnvio['tipo'],
    conversa: number | null,
    resultados: ResultadoEnvio[],
  ) {
    const falhas = resultados.filter((item) => !item.ok);
    const resumo = `Aviso à equipe (${tipo}${conversa ? `, conversa ${conversa}` : ''}): ${resultados.length - falhas.length} de ${resultados.length} enviado(s)`;
    if (falhas.length) {
      this.logger.warn(
        `${resumo}. ${[...new Set(falhas.map((item) => item.codigo))].join(', ')}`,
      );
    } else {
      this.logger.log(resumo);
    }
  }

  /** Relê antes de gravar: o aviso, o lembrete e o teste escrevem no mesmo registro. */
  private async recordAlerts(
    change: (registro: RegistroAvisos) => RegistroAvisos,
  ) {
    const fresh = await this.store.loadAlertLog();
    await this.store.saveAlertLog(change(fresh));
  }

  /** Guarda o número que a conferência viu em cada caixa (o do WhatsApp Web só vem dela). */
  private async rememberPhones(
    seen: Array<{ inbox_id: number; phone?: string | null }>,
  ) {
    const numeros: Record<string, string> = {};
    for (const item of seen) {
      const phone = whatsappDigits(item.phone);
      if (phone) numeros[String(item.inbox_id)] = phone;
    }
    const current = await this.store.loadCustomerContact();
    const changed = Object.entries(numeros).some(
      ([id, phone]) => current.numeros[id] !== phone,
    );
    if (!changed) return;
    await this.store.saveCustomerContact({ numeros });
    this.contactCache = null;
  }

  /**
   * Deixa de usar uma rota quando o atendimento tem as duas: o número sai da
   * tela e da conferência, e o histórico fica no painel.
   */
  async retireWhatsapp(
    person: AtendimentoPerson | null,
    route: string,
  ): Promise<Answer> {
    if (!person?.isSuperadmin) {
      return forbidden('Você não pode mudar o número.');
    }
    const kit = await this.kit();
    const state = (await this.store.loadState(PLATFORM_TENANT)) ?? {};
    let next: SupportState;
    try {
      next = kit.provision.retireWhatsappRoute({
        state,
        route: route as 'oficial' | 'nao_oficial',
      });
    } catch (error) {
      // O único número, ou uma rota sem número: a tela mostra o que fazer.
      const { code, fix } = error as { code?: string; fix?: string };
      return {
        status: 409,
        body: {
          code: code ?? 'error',
          message: fix ?? 'Não deu para tirar este número agora.',
        },
      };
    }
    await this.store.saveState(PLATFORM_TENANT, next);
    // Se era o número dos clientes, eles passam a chamar o que ficou.
    this.contactCache = null;
    return { status: 200, body: { ok: true } };
  }

  /** Ler o QR de novo: retoma a sessão que a caixa já tem, sem criar outra. */
  async reconnectWhatsapp(person: AtendimentoPerson | null): Promise<Answer> {
    if (!person?.isSuperadmin) {
      return forbidden('Você não pode conectar o número.');
    }
    const kit = await this.kit();
    // O canal do WhatsApp Web, também quando o oficial foi ligado depois dele.
    const inbox = kit.health
      .currentInboxes(await this.store.loadState(PLATFORM_TENANT))
      .find((item) => item.route === 'nao_oficial');
    if (!inbox?.session_id) {
      return {
        status: 409,
        body: {
          code: 'no_session',
          message: 'Não há conexão pelo WhatsApp Web para retomar.',
        },
      };
    }
    const result = await kit.provision.reconnectOpenWA({
      openwaUrl: env.openwaUrl(),
      openwaApiKey: env.openwaApiKey(),
      sessionId: inbox.session_id,
    });
    return { status: 200, body: { ok: true, status: result.status } };
  }

  /**
   * Conferência do número: lê a sessão do OpenWA, ou a saúde que o Chatwoot
   * consulta na Meta, e avisa quando o número para, pede atenção ou volta.
   * Enquanto estiver parado, lembra uma vez por dia. Por dentro, um número que
   * caiu não mostra erro: o painel só fica vazio.
   */
  async checkWhatsapp() {
    const kit = await this.kit();
    const state = await this.store.loadState(PLATFORM_TENANT);
    // Todos os canais de pé: o número oficial e o do WhatsApp Web, quando o
    // atendimento tem os dois.
    const inboxes = kit.health.currentInboxes(state);
    if (!state?.account_id || !inboxes.length) {
      return { skipped: 'no_inbox' as const, report: null, alerts: [] };
    }
    const report = await kit.health.checkWhatsappHealth({
      chatwootUrl: env.chatwootUrl(),
      state,
      inboxes,
      // Sem exigir as variáveis: faltando, a base devolve o achado para quem
      // cuida do servidor, em vez de uma rotina que falha sem avisar ninguém.
      openwa: inboxes.some((inbox) => inbox.route === 'nao_oficial')
        ? {
            url: process.env.OPENWA_URL?.trim() ?? '',
            apiKey: process.env.OPENWA_API_KEY?.trim() ?? '',
          }
        : null,
    });
    const { alerts, health } = kit.health.healthAlerts({
      previous: state.health,
      report,
    });
    // Avisa antes de gravar: se o e-mail falhar, o aviso volta na próxima
    // conferência.
    if (alerts.length) await this.store.alertWhatsapp(PLATFORM_TENANT, alerts);
    if (JSON.stringify(health) !== JSON.stringify(state.health ?? {})) {
      // Relê antes de gravar: a conferência e o e-mail levam segundos, e gravar
      // o estado lido no começo apagaria um número conectado nesse meio-tempo.
      const fresh = (await this.store.loadState(PLATFORM_TENANT)) ?? state;
      await this.store.saveState(PLATFORM_TENANT, { ...fresh, health });
    }
    // Por último e sem derrubar a conferência: o aviso e a memória já saíram.
    await this.rememberPhones(report.inboxes).catch((error) =>
      this.logger.warn(
        `Números vistos na conferência não gravados: ${(error as Error).message}`,
      ),
    );
    return { skipped: null, report, alerts };
  }

  async connectWhatsapp(
    person: AtendimentoPerson | null,
    body: Record<string, string>,
  ): Promise<Answer> {
    if (!person?.isSuperadmin) {
      return forbidden('Você não pode conectar o número.');
    }
    if (!body || !['oficial', 'nao_oficial'].includes(body.route)) {
      return {
        status: 400,
        body: { code: 'route_missing', message: 'Escolha a forma de conexão.' },
      };
    }
    const kit = await this.kit();
    const state = await this.ensureAccount();
    if (body.route === 'oficial') {
      const cloud = {
        phoneNumber: body.phoneNumber,
        phoneNumberId: body.phoneNumberId,
        businessAccountId: body.businessAccountId,
        apiKey: body.apiKey,
        // A caixa do WhatsApp Web já se chama "WhatsApp": com os dois números,
        // a equipe distingue as conversas pelo nome da caixa no painel.
        inboxName: 'WhatsApp oficial',
      };
      // O mesmo número de novo é a troca do token: o Chatwoot aceita cada
      // número uma vez só.
      const existing = (state.inboxes ?? []).find(
        (inbox) =>
          inbox.route === 'oficial' &&
          kit.phone.samePhone(inbox.phone ?? '', cloud.phoneNumber),
      );
      const result = existing
        ? await kit.provision.updateCloudApi({
            chatwootUrl: env.chatwootUrl(),
            state,
            inboxId: existing.id,
            cloud,
          })
        : await kit.provision.connectCloudApi({
            chatwootUrl: env.chatwootUrl(),
            state,
            cloud,
          });
      await this.store.saveState(PLATFORM_TENANT, result.state);
      this.contactCache = null;
      return { status: 200, body: { metaWebhook: result.metaWebhook } };
    }
    const result = await kit.provision.connectOpenWA({
      chatwootUrl: env.chatwootUrl(),
      platformToken: env.platformToken(),
      state,
      input: {
        // Nome novo a cada conexão, porque o OpenWA recusa nome repetido: é
        // "Conectar outro número". Ler o QR de novo retoma a mesma sessão.
        sessionName: `atendimento-${PLATFORM_TENANT}-${Date.now().toString(36)}`,
        relayEmail: `repasse+${PLATFORM_TENANT}@${env.serviceEmailDomain()}`,
        chatwootPublicUrl: env.chatwootPublicUrl(),
        openwaUrl: env.openwaUrl(),
        openwaPublicUrl: env.openwaPublicUrl(),
        openwaApiKey: env.openwaApiKey(),
        // Os grupos de que o número participa só chegam ao painel se a
        // configuração do robô disser o que fazer com eles.
        relayGroups: (await this.groupsFor()).mode !== 'fora',
      },
    });
    await this.store.saveState(PLATFORM_TENANT, result.state);
    this.contactCache = null;
    return { status: 200, body: { ok: true } };
  }

  /** A configuração que o robô recebe para uma conta do Chatwoot. */
  private async configFor(accountId: number) {
    const tenantId = await this.store.tenantByAccount(accountId);
    if (!tenantId) return null;
    const [state, platform, tools, kit] = await Promise.all([
      this.store.loadState(tenantId),
      this.platformSettings(),
      this.declaredTools(),
      this.kit(),
    ]);
    if (!state?.bot_token) return null;
    return {
      tenantId,
      config: kit.settings.botConfig({
        model: 'plataforma',
        platform,
        client: null,
        state,
        tools,
        ai: defaultAi(),
        profiles: DECLARED_PROFILES,
      }),
    };
  }

  /** As rotas que o robô chama, conferidas pela assinatura HMAC. */
  async botHandler(request: BotRequest): Promise<Answer> {
    const kit = await this.kit();
    const tools = await this.declaredTools();
    const runTool = kit.contract.createToolRunner(tools, {
      isEnabled: async (accountId, name) => {
        const found = await this.configFor(accountId);
        const enabled = found?.config.tools as
          | Array<{ name: string }>
          | undefined;
        return Boolean(enabled?.some((tool) => tool.name === name));
      },
    });
    return kit.contract.handleBotRequest(request, {
      secret: env.botSecret(),
      getConfig: async (accountId) =>
        (await this.configFor(accountId))?.config ?? null,
      // O perfil de quem escreve, pelo telefone ou pela confirmação por código
      // nesta conversa. O robô espera 3 s e segue sem perfil.
      getContact: async (accountId, payload) => {
        const tenantId = await this.store.tenantByAccount(accountId);
        if (!tenantId) return null;
        return this.projectTools.perfilDoContato(kit, payload.contact, {
          accountId,
          conversationId: Number(payload.conversation_id),
        });
      },
      runTool,
      getHistory: async (accountId, conversationId, limit) => {
        const tenantId = await this.store.tenantByAccount(accountId);
        const state = tenantId ? await this.store.loadState(tenantId) : null;
        if (!state) return [];
        return kit.provision.conversationHistory({
          chatwootUrl: env.chatwootUrl(),
          state,
          conversationId,
          limit,
        });
      },
      saveEvent: async (accountId, event) => {
        const tenantId = await this.store.tenantByAccount(accountId);
        if (!tenantId) return;
        await this.store.addEvent(tenantId, event);
        // O aviso à equipe não segura a resposta ao robô.
        this.notifyHandoff(accountId, event).catch((error) =>
          this.logger.warn(
            `Aviso à equipe não saiu: ${(error as { code?: string }).code ?? (error as Error).message}`,
          ),
        );
      },
      saveSuggestions: async (accountId, payload) => {
        const tenantId = await this.store.tenantByAccount(accountId);
        if (!tenantId) return;
        const platform = await this.platformSettings();
        if (platform.learning?.enabled === false) return;
        const owner = kit.settings.knowledgeOwner('plataforma', platform);
        await this.store.addSuggestions(
          (payload.suggestions ?? []).map((suggestion) => ({
            tenantId,
            owner,
            conversationId: payload.conversation_id,
            q: suggestion.q,
            a: suggestion.a,
            why: suggestion.why,
            at: payload.at,
          })),
        );
      },
    });
  }
}
