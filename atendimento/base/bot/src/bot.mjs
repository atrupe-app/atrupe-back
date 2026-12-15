// O robô: recebe o aviso do Chatwoot, confere a assinatura com o segredo da conta, responde 200 na hora
// e trabalha depois, uma conversa por vez. Toda falha vira passagem para a equipe. Cada passagem vai para
// o relatório das lacunas do sistema; cada conversa passada à equipe e resolvida pode virar sugestão de
// conhecimento, que alguém aprova no sistema antes de valer. A cada leva de mensagens, o perfil de quem
// escreve vem do projeto (rota contact, com cache curto) e muda o modo, o limite, o time e o prompt.

import { providerFor } from "./ai/index.mjs";
import { runAgent } from "./agent.mjs";
import { chatwootClient } from "./chatwoot.mjs";
import { silentLogger } from "./log.mjs";
import { createMemory, createSeenSet } from "./memory.mjs";
import { NO_PROFILE, contactProfile, conversationConfig, handoffMessage, handoffSummary, ruleHandoff } from "./conversation.mjs";
import { callsBot, isGroupContact, normalizeConfig, teamAvailable } from "./policy.mjs";
import { scrub } from "./privacy.mjs";
import { projectClient } from "./project.mjs";
import { buildSuggestionPrompt, buildSystemPrompt, parseSuggestions, SUGGESTION_SCHEMA, toMessages } from "./prompt.mjs";
import { createMedia, projectTranscriber } from "./media.mjs";
import { createConversationQueue } from "./queue.mjs";
import { verifyChatwoot } from "./signature.mjs";

export const VERSION = "1.0.0";

const SUGGESTION_PREFIX = "Sugestão do robô, revise antes de enviar:";
const ROLE_LABEL = { cliente: "Cliente", robo: "Robô", equipe: "Equipe" };
/** A etiqueta das conversas de grupo, que o provisionamento cria na conta para a equipe filtrar. */
export const GROUP_LABEL = "grupo";
/** A etiqueta da conversa que recebeu resposta pelo celular do número. */
export const PHONE_LABEL = "celular";
/**
 * A etiqueta da conversa em que a pessoa espera alguém da equipe (Atrupe, 14/12/2026): o robô a põe quando
 * chama a equipe ou quando volta a responder porque a equipe não respondeu, e a tira quando uma pessoa da
 * equipe responde. No menu do painel, ela é a fila de quem precisa de uma pessoa agora.
 */
export const WAITING_LABEL = "aguardando-equipe";
/** Quanto a equipe tem para responder a pessoa, dentro do horário, antes de o robô voltar a responder. */
const RESUME_AFTER_MS = 600000;
/**
 * Resposta automática do outro lado (Atrupe, 15/12/2026): a mensagem de ausência do WhatsApp Business da pessoa
 * responde na hora a cada mensagem nossa, e sem o teto de respostas o robô e ela conversariam sem fim. Estas
 * frases (no texto sem acento e em minúsculas), chegando logo depois de uma fala nossa, marcam a resposta
 * automática: o robô não responde nem conta o prazo da equipe.
 */
const AUTO_REPLY_PATTERNS = [
  /\b(mensagem|resposta) automatica\b/,
  /\bnao estamos disponiveis\b/,
  /\bestamos (ausentes|indisponiveis)\b/,
  /\bno momento,? nao (estamos|podemos|conseguimos)\b/,
  /\bfora do (nosso )?(horario|expediente)\b/,
  /\bagradece(mos)? (a |o |pela |pelo )?(sua |seu )?(mensagem|contato)\b/,
  /\bobrigad[oa] (pela|pelo) (sua |seu )?(mensagem|contato)\b/,
  /\b(retornaremos|responderemos)\b/,
  /\bem breve (entraremos|retornaremos|responderemos|um de nossos|nossa equipe)\b/,
  /\bhorario de (atendimento|funcionamento) e\b/,
];
/** Até quanto depois da nossa fala a frase típica ou o texto repetido contam como resposta automática. */
const AUTO_REPLY_WINDOW_MS = 30000;
/** Resposta rápida demais para uma pessoa: chega até 8 segundos depois da nossa fala. */
const FAST_REPLY_MS = 8000;
/**
 * Tantas respostas rápidas seguidas e o robô para na conversa até alguém da equipe responder: é outra automação
 * conversando com ele. Não é teto de respostas: quem escreve no ritmo de uma pessoa nunca chega aqui.
 */
const FAST_RUN_LIMIT = 6;
/** A nota, uma vez por conversa: o celular não diz quem digitou, então alguém da equipe registra. */
export const PHONE_NOTE = "Esta conversa recebeu resposta pelo celular do número, que não diz quem escreveu. Quem respondeu, registre aqui numa nota.";

/**
 * Resposta de uma pessoa da equipe, pelo painel ou pelo celular do número (o adaptador do OpenWA a põe no
 * painel com a pessoa de repasse). Fora: o robô, automações e campanhas, como em human_response? do
 * Chatwoot (app/models/message.rb).
 */
function humanReply(payload) {
  return (
    payload?.sender?.type === "user" &&
    !payload?.content_attributes?.automation_rule_id &&
    !payload?.additional_attributes?.campaign_id
  );
}

function header(headers, name) {
  const value = headers?.[name] ?? headers?.[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function firstName(name) {
  const first = String(name ?? "").trim().split(/\s+/)[0];
  return first && /\p{L}/u.test(first) ? first.slice(0, 40) : null;
}

function contactOf(payload) {
  const sender = payload?.sender ?? payload?.conversation?.meta?.sender ?? payload?.meta?.sender ?? {};
  return {
    id: sender.id ?? null,
    name: sender.name ?? null,
    phone_number: sender.phone_number ?? null,
    identifier: sender.identifier ?? null,
    email: sender.email ?? null,
  };
}

/** O texto sem acento, em minúsculas e com um espaço entre as palavras, para comparar mensagens. */
function plainText(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** A mensagem tem cara de resposta automática: ausência, "agradecemos sua mensagem", "retornaremos em breve". */
export function looksAutomatic(text) {
  const value = plainText(text);
  return AUTO_REPLY_PATTERNS.some((pattern) => pattern.test(value));
}

const EMPTY_MEDIA = { images: [], texts: [], notes: [], skipped: [], documents: 0 };

/** Depois de uma falha da rota contact, quando o robô pergunta de novo; até lá vale o perfil que se conhecia. */
const PROFILE_RETRY_MS = 60000;
const MAX_PROFILES = 2000;

/**
 * Põe as imagens (fotos, prints e a grade do vídeo) na última mensagem da pessoa, em partes neutras
 * ({ type: "text" } e { type: "image", mime, data }) que cada adaptador de IA traduz para o seu formato.
 */
/**
 * A conversa mandada à IA termina sempre na fala da pessoa. A mensagem que chega enquanto o robô responde
 * a anterior entra na memória antes dessa resposta; a leva seguinte terminava na fala do robô, e a IA
 * recusava o pedido (http400): a pessoa mandava "?" logo depois de uma pergunta e a conversa ia para a
 * equipe com "Tive um problema para responder agora" (Lívia, 07/12/2026). O que esta leva trouxe volta
 * para o fim.
 */
export function endWithPerson(messages, heard = []) {
  const last = messages[messages.length - 1];
  if (!last || last.role !== "user") messages.push({ role: "user", content: heard.join("\n") || "A pessoa mandou uma imagem." });
  return messages;
}

export function attachImages(messages, images) {
  let index = messages.length - 1;
  while (index >= 0 && messages[index].role !== "user") index -= 1;
  if (index < 0) {
    messages.push({ role: "user", content: "" });
    index = messages.length - 1;
  }
  const current = messages[index].content;
  const parts = typeof current === "string" ? (current.trim() ? [{ type: "text", text: current }] : []) : [...current];
  for (const image of images) {
    if (image.caption) parts.push({ type: "text", text: image.caption });
    parts.push({ type: "image", mime: image.mime, data: image.data });
  }
  messages[index] = { ...messages[index], content: parts };
  return messages;
}

export function createBot({ env, fetchImpl = fetch, now = () => Date.now(), logger = silentLogger, chatwootFactory = chatwootClient, mediaFactory = createMedia }) {
  const mediaTools = mediaFactory({ env, fetchImpl });
  let mediaReady = null;
  let pdfReady = null;
  const project = projectClient({ baseUrl: env.projectUrl, secret: env.secret, fetchImpl });
  const memory = createMemory({ now });
  const seen = createSeenSet();
  const configs = new Map();
  // O perfil de cada conversa: { info, at, ttl }. Fica guardado depois de vencer, para mandar previous_profile.
  const profiles = new Map();
  const profileTtl = Number.isFinite(env.profileTtlMs) ? env.profileTtlMs : 300000;
  // A volta do robô à conversa que a equipe assumiu e deixou sem resposta (Atrupe, 14/12/2026). 0 desliga.
  const resumeAfter = Number.isFinite(env.resumeAfterMs) ? env.resumeAfterMs : RESUME_AFTER_MS;
  // Por conversa: o relógio que corre desde a primeira mensagem sem resposta, e as mensagens que chegaram.
  const resumes = new Map();
  // O ritmo de cada conversa (Atrupe, 15/12/2026): { run, braked }. run conta as respostas rápidas seguidas da
  // pessoa; braked diz que o robô parou porque outra automação conversa com ele. Sai quando a equipe responde.
  const paces = new Map();
  const autoReplyWindow = Number.isFinite(env.autoReplyWindowMs) ? env.autoReplyWindowMs : AUTO_REPLY_WINDOW_MS;
  const fastReply = Number.isFinite(env.fastReplyMs) ? env.fastReplyMs : FAST_REPLY_MS;
  const fastRunLimit = Number.isFinite(env.fastRunLimit) ? env.fastRunLimit : FAST_RUN_LIMIT;

  /**
   * O ritmo da mensagem da pessoa, no modo automático, quando o robô ia responder ou contar o prazo da equipe:
   * - "auto": resposta automática do outro lado (frase típica ou texto que a pessoa já mandou, logo depois de uma
   *   fala nossa). O robô não responde e não conta o prazo;
   * - "parado": o robô já parou nesta conversa e espera a equipe;
   * - "frear": é a resposta rápida que completa a sequência, e o robô para agora;
   * - null: segue normal.
   * Só a primeira mensagem da pessoa depois de uma fala nossa mede o tempo de resposta. Sem a hora da nossa fala
   * (o robô reiniciou e ainda não leu o histórico), segue normal.
   */
  function paceOf(key, text) {
    const state = paces.get(key);
    if (state?.braked) return "parado";
    const transcript = memory.transcript(key);
    const lastEntry = transcript[transcript.length - 1];
    if (!lastEntry || lastEntry.role === "cliente") return null;
    const since = now() - Date.parse(lastEntry.at);
    if (!Number.isFinite(since)) return null;
    const value = plainText(text);
    const repeated = value.length >= 15 && transcript.some((entry) => entry.role === "cliente" && plainText(entry.text) === value);
    if (since <= autoReplyWindow && (repeated || looksAutomatic(value))) return "auto";
    const run = since <= fastReply ? (state?.run ?? 0) + 1 : 0;
    paces.delete(key);
    if (run >= fastRunLimit) {
      paces.set(key, { run, braked: true });
      return "frear";
    }
    if (run) {
      paces.set(key, { run, braked: false });
      // A lista não cresce sem fim: as conversas mais antigas saem primeiro.
      if (paces.size > MAX_PROFILES) paces.delete(paces.keys().next().value);
    }
    return null;
  }

  function cancelResume(key) {
    const waiting = resumes.get(key);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    resumes.delete(key);
  }

  /**
   * A pessoa escreveu numa conversa que está com a equipe. Se ninguém da equipe responder no prazo, o robô
   * volta a responder; fora do horário de atendimento, volta na hora. A mensagem seguinte não reinicia o
   * relógio: conta o tempo desde a primeira sem resposta.
   */
  function watchResume(key, item) {
    if (resumeAfter <= 0) return;
    const waiting = resumes.get(key);
    if (waiting) {
      waiting.items.push(item);
      return;
    }
    // Fora do horário o robô volta na hora, a não ser que alguém da equipe tenha falado há pouco: aí a
    // pessoa da equipe está na conversa, e vale o prazo de dentro do horário.
    const teamIsHere = memory.transcript(key).some((entry) => entry.role === "equipe" && now() - Date.parse(entry.at) < resumeAfter);
    const outOfHours = !teamIsHere && !teamAvailable(item.config.hours, new Date(now()));
    const entry = { items: [item], outOfHours, timer: null };
    resumes.set(key, entry);
    entry.timer = setTimeout(() => {
      resumes.delete(key);
      for (const waited of entry.items) queue.push(key, { ...waited, resume: { outOfHours } });
    }, outOfHours ? 0 : resumeAfter);
    // O relógio não segura o processo de pé no desligamento.
    entry.timer.unref?.();
  }

  function rememberProfile(key, info, ttl) {
    profiles.delete(key);
    profiles.set(key, { info, at: now(), ttl });
    while (profiles.size > MAX_PROFILES) profiles.delete(profiles.keys().next().value);
  }

  /** Uma consulta pode confirmar quem é a pessoa: a próxima leva pergunta o perfil de novo ao projeto. */
  function forgetProfile(key) {
    const entry = profiles.get(key);
    if (entry) entry.ttl = 0;
  }

  /**
   * O perfil de quem escreve, pela rota contact, com cache curto por conversa. 404 ou profile null: sem
   * perfil. Outra falha: fica o perfil que se conhecia (ou nenhum) e o robô pergunta de novo em um minuto,
   * para uma falha passageira não tirar o modo desligado de um perfil bloqueado.
   */
  async function profileFor(key, { accountId, conversationId, inboxId, contact }) {
    const cached = profiles.get(key);
    if (cached && now() - cached.at < cached.ttl) return cached.info;
    const previous = cached?.info ?? null;
    let info;
    let ttl = profileTtl;
    try {
      info = contactProfile(
        await project.contact({
          account_id: accountId,
          conversation_id: conversationId,
          inbox_id: inboxId,
          contact: { id: contact.id, name: contact.name, phone: contact.phone_number, identifier: contact.identifier },
          previous_profile: previous?.key ?? null,
        }),
      );
    } catch (error) {
      if (error?.status === 404) info = NO_PROFILE;
      else {
        info = previous ?? NO_PROFILE;
        ttl = Math.min(PROFILE_RETRY_MS, profileTtl);
        logger.warn({ event: "profile_failed", account: accountId, conversation: conversationId, code: error?.code ?? "unexpected" });
      }
    }
    rememberProfile(key, info, ttl);
    if (cached && (previous?.key ?? null) !== info.key) {
      logger.info({ event: "profile_changed", account: accountId, conversation: conversationId, profile: info.key, previous: previous?.key ?? null });
    }
    return info;
  }

  async function loadConfig(accountId, { timeout } = {}) {
    const cached = configs.get(accountId);
    if (cached && now() - cached.at < env.configTtlMs) return cached.config;
    try {
      const config = normalizeConfig(await project.config(accountId, { timeout }));
      configs.set(accountId, { config, at: now() });
      return config;
    } catch (error) {
      if (cached && now() - cached.at < env.configStaleMs) return cached.config;
      throw error;
    }
  }

  /** Quem falou por último do nosso lado (robô ou equipe) na memória da conversa; null quando não se sabe. */
  function lastOurs(key) {
    const ours = memory.transcript(key).filter((entry) => entry.role === "robo" || entry.role === "equipe");
    return ours.length ? ours[ours.length - 1].role : null;
  }

  /** O histórico vem do projeto uma vez por conversa, quando a memória não tem (o robô reiniciou). */
  async function ensureHistory(key, ids, cfg) {
    if (!cfg.history_from_project || memory.seeded(key)) return;
    try {
      const history = await project.history(ids.account, ids.conversation, 20);
      memory.seed(key, Array.isArray(history) ? history : history?.messages ?? []);
    } catch {
      memory.seed(key, []);
    }
  }

  /**
   * A conversa está aberta porque o robô passou para a equipe, e ninguém da equipe respondeu ainda: a etiqueta da
   * passagem está nela e a última mensagem do nosso lado é do robô. Nesse caso o robô continua atendendo, em vez
   * de deixar a pessoa sem resposta (Atrupe, 03/12/2026). Uma resposta da equipe encerra isso.
   */
  async function waitingForTeam(cw, key, ids, cfg) {
    if (!cfg.handoff.labels.length) return false;
    let labels;
    try {
      labels = await cw.labels(ids.account, ids.conversation);
    } catch {
      return false;
    }
    if (!labels.some((label) => cfg.handoff.labels.includes(label))) return false;
    await ensureHistory(key, ids, cfg);
    return lastOurs(key) === "robo";
  }

  function classify(payload, config) {
    const conversation = payload?.event === "conversation_resolved" ? payload : payload?.conversation ?? {};
    const conversationId = Number(conversation.id);
    if (!Number.isInteger(conversationId) || conversationId <= 0) return {};
    const accountId = Number(payload.account.id);

    const group = isGroupContact(contactOf(payload));
    if (payload.event === "conversation_resolved") {
      // Conversa de grupo não vira sugestão de conhecimento: é a equipe trabalhando com quem ela convidou.
      const handedOff = (conversation.labels ?? []).some((label) => config.handoff.labels.includes(label));
      return config.learning.enabled && handedOff && !group ? { key: `aprender:${accountId}:${conversationId}`, learn: true } : {};
    }
    if (payload.event !== "message_created" || payload.private === true) return {};
    const key = `${accountId}:${conversationId}`;
    const text = String(payload.content ?? "");
    if (payload.message_type === "outgoing") {
      const role = payload.sender?.type === "agent_bot" ? "robo" : "equipe";
      const record = text.trim() ? { id: payload.id, role, text } : null;
      if (!humanReply(payload)) return { key, record };
      // Uma pessoa respondeu: a conversa é dela (invariante 15). O Chatwoot -ce não abre sozinho a conversa
      // pendente nessa hora (message.rb: captain_pending_conversation? é false fora do enterprise).
      const phone = config.chatwoot.relay_user_id !== null && Number(payload.sender?.id) === config.chatwoot.relay_user_id;
      // A pessoa deixou de esperar a equipe: o relógio da volta do robô para, e a etiqueta da espera sai.
      const answered = (conversation.labels ?? []).includes(WAITING_LABEL);
      if (!phone && conversation.status !== "pending" && !answered) return { key, record, teamReplied: true };
      return { key, record, teamReplied: true, takeover: { phone } };
    }
    if (payload.message_type !== "incoming") return {};
    const status = conversation.status;
    if (group) {
      // Num grupo, o robô só abre a conversa para a equipe e só fala quando chamado (invariante 13).
      const called = config.mode !== "desligado" && config.groups.mode === "chamado" && callsBot(text, config.groups.call_words);
      return { key, record: text.trim() ? { id: payload.id, role: "cliente", text } : null, act: status === "pending" || (status === "open" && called) };
    }
    // O modo vem do último perfil conhecido da conversa; processConversation confere com o perfil atual.
    const mode = conversationConfig(config, profiles.get(key)?.info ?? NO_PROFILE).mode;
    // Conversa aberta: a equipe atende. O robô só escreve nota interna, no modo sugestão ou, no automático, com
    // suggest_after_takeover (D32); nunca manda nada ao cliente (invariante 15).
    const drafting = (mode === "sugestao" && config.suggest_on_open) || (mode === "auto" && config.suggest_after_takeover);
    // Conversa que o robô passou e que ninguém da equipe respondeu ainda: o robô segue atendendo (processConversation
    // confere as etiquetas e o histórico de novo). A resposta de uma pessoa encerra isso (lastOurs vira "equipe").
    const handedOff = (conversation.labels ?? []).some((label) => config.handoff.labels.includes(label));
    const waiting = mode === "auto" && handedOff && lastOurs(key) !== "equipe";
    const act = status === "pending" || (status === "open" && (drafting || waiting));
    // A conversa está com a equipe (alguém da equipe falou por último, ou foi a equipe que abriu): o robô não
    // responde, mas conta o tempo. Sem resposta da equipe no prazo, ele volta (watchResume).
    const watch = status === "open" && mode === "auto" && !waiting;
    const record = text.trim() ? { id: payload.id, role: "cliente", text } : null;
    // A resposta automática do outro lado e a conversa com outra automação (Atrupe, 15/12/2026): sem o teto de
    // respostas na espera, são elas que fariam o robô conversar sem fim. A resposta automática nem entra na
    // memória, para a IA não responder a ela depois.
    if (mode === "auto" && (act || watch)) {
      const pace = paceOf(key, text);
      if (pace === "auto") return { key, record: null, autoReply: true };
      if (pace === "parado") return { key, record };
      if (pace === "frear") return { key, record, brake: true };
    }
    return { key, record, act, watch };
  }

  async function report(config, ids, { category, topic, reason, excerpt }) {
    if (!config.report.enabled) return;
    try {
      await project.event({
        kind: "handoff",
        account_id: ids.account,
        conversation_id: ids.conversation,
        category,
        topic: scrub(topic, 80),
        reason: scrub(reason, 200),
        excerpt: scrub(excerpt, 300),
        at: new Date(now()).toISOString(),
      });
    } catch (error) {
      logger.warn({ event: "report_failed", account: ids.account, conversation: ids.conversation, code: error?.code ?? "unexpected" });
    }
  }

  /**
   * Passa a conversa para a equipe. A nota interna é o resumo (handoffSummary): da IA, em summary, ou do
   * que o robô tem, numa passagem por regra (done diz o que o robô fez). O motivo vai para as lacunas.
   */
  async function handoffFlow({ cw, ids, config, pending, text, reason, category = "outro", topic = "", excerpt = "", done = "", summary = null }) {
    const { account, conversation } = ids;
    const note = handoffSummary(config, { ai: summary ?? {}, need: excerpt, done });
    if (config.mode === "sugestao") {
      const content = text ? `${SUGGESTION_PREFIX}\n\n${text}\n\nO robô sugere passar para a equipe.\n\n${note}` : `O robô sugere passar para a equipe.\n\n${note}`;
      await cw.send(account, conversation, { content, privateNote: true });
    } else {
      const publicText = handoffMessage(config, { text, now: new Date(now()) });
      if (publicText) {
        const sent = await cw.send(account, conversation, { content: publicText });
        memory.add(`${account}:${conversation}`, { id: sent?.id, role: "robo", text: publicText });
      }
      await cw.send(account, conversation, { content: note, privateNote: true });
    }
    if (pending) await cw.handoff(account, conversation);
    await markWaiting(cw, ids, config);
    if (config.handoff.team_id) {
      try {
        await cw.assignTeam(account, conversation, config.handoff.team_id);
      } catch {
        // a conversa já está aberta para a equipe toda
      }
    }
    await report(config, ids, { category, topic, reason, excerpt });
  }

  /**
   * Marca a conversa como esperando a equipe: a etiqueta da passagem (com ela o robô segue atendendo até uma
   * pessoa responder) e a da espera, que é a fila da equipe no menu do painel.
   */
  async function markWaiting(cw, ids, config) {
    if (!config.handoff.labels.length) return;
    try {
      const current = await cw.labels(ids.account, ids.conversation);
      const wanted = [...new Set([...current, ...config.handoff.labels, WAITING_LABEL])];
      if (wanted.length !== current.length) await cw.setLabels(ids.account, ids.conversation, wanted);
    } catch {
      // etiqueta é ajuda para a equipe; a passagem já aconteceu
    }
  }

  /** Conversa de grupo pendente: abre para a equipe sem escrever nada no grupo, com a etiqueta e o time. */
  async function openGroup(cw, ids, config) {
    await cw.handoff(ids.account, ids.conversation);
    try {
      const current = await cw.labels(ids.account, ids.conversation);
      if (!current.includes(GROUP_LABEL)) await cw.setLabels(ids.account, ids.conversation, [...current, GROUP_LABEL]);
    } catch {
      // etiqueta é ajuda para a equipe; a conversa já está aberta
    }
    if (config.groups.team_id) {
      try {
        await cw.assignTeam(ids.account, ids.conversation, config.groups.team_id);
      } catch {
        // a conversa já está aberta para a equipe toda
      }
    }
  }

  async function processConversation(key, items) {
    const started = now();
    const last = items[items.length - 1];
    const { accountId, config } = last;
    const conversationId = Number(last.payload.conversation.id);
    const ids = { account: accountId, conversation: conversationId };
    const cw = chatwootFactory({ baseUrl: env.chatwootUrl, token: config.chatwoot.bot_token, fetchImpl });
    // A configuração desta conversa: a da conta com o bloco do perfil de quem escreve por cima (D30).
    let cfg = config;
    // D32: a conversa que a equipe assumiu, no modo automático, só recebe sugestão de resposta.
    let afterTakeover = false;
    // A conversa que o robô passou e a equipe ainda não respondeu: o robô segue atendendo (waitingForTeam).
    let waitingTeam = false;
    // A conversa que a equipe assumiu e deixou sem resposta: o robô volta a responder (watchResume).
    const resume = items.find((item) => item.resume)?.resume ?? null;
    let resuming = false;
    const log = (fields) =>
      logger.info({ account: accountId, conversation: conversationId, mode: cfg.mode, ...(cfg.profile?.key ? { profile: cfg.profile.key } : {}), ...fields });
    let pending = last.payload.conversation.status === "pending";
    const texts = items.map((item) => String(item.payload.content ?? "").trim()).filter(Boolean);
    let excerpt = texts.join(" ");
    const contact = contactOf(last.payload);
    const group = isGroupContact(contact);
    const inboxId = last.payload.inbox?.id ?? last.payload.conversation?.inbox_id ?? null;
    let called = false;

    try {
      const fresh = await cw.show(accountId, conversationId).catch(() => null);
      const status = fresh?.status ?? last.payload.conversation.status;
      pending = status === "pending";
      if (group) {
        if (status !== "pending" && status !== "open") {
          log({ event: "skipped", status, group: true });
          return;
        }
        called = config.mode !== "desligado" && config.groups.mode === "chamado" && texts.some((text) => callsBot(text, config.groups.call_words));
        if (pending) {
          await openGroup(cw, ids, config);
          pending = false;
        }
        if (!called) {
          log({ event: "handled", action: status === "pending" ? "group_opened" : "group_quiet", group: true });
          return;
        }
      } else {
        if (status !== "pending" && status !== "open") {
          log({ event: "skipped", status });
          return;
        }
        // O perfil de quem escreve, a cada leva de mensagens (cache curto). Conversa de grupo não tem perfil.
        cfg = conversationConfig(config, await profileFor(key, { accountId, conversationId, inboxId, contact }));
        const draftingOnOpen = status === "open" && cfg.mode === "sugestao" && cfg.suggest_on_open;
        waitingTeam = status === "open" && !pending && cfg.mode === "auto" && (await waitingForTeam(cw, key, ids, cfg));
        // A volta só vale se a pessoa continua sem resposta: a última fala da conversa ainda é dela.
        if (resume && status === "open" && !waitingTeam && cfg.mode === "auto") {
          const transcript = memory.transcript(key);
          resuming = transcript.length > 0 && transcript[transcript.length - 1].role === "cliente";
          waitingTeam = resuming;
        }
        // D32: no automático, a conversa que a equipe assumiu recebe só sugestões, como no modo sugestão.
        const draftingAfterTakeover = status === "open" && !pending && !waitingTeam && cfg.mode === "auto" && cfg.suggest_after_takeover;
        if (!pending && !draftingOnOpen && !draftingAfterTakeover && !waitingTeam) {
          log({ event: "skipped", status });
          return;
        }
        if (draftingAfterTakeover) {
          cfg = { ...cfg, mode: "sugestao" };
          afterTakeover = true;
        }
        // Na espera pela equipe não há teto de respostas (Atrupe, 14/12/2026): o robô segue até uma pessoa
        // da equipe responder, para a pessoa nunca ficar sem resposta.

        if (cfg.mode === "desligado") {
          if (pending) {
            const off = ruleHandoff(cfg);
            const message = handoffMessage(cfg, { code: off.code });
            if (message) await cw.send(accountId, conversationId, { content: message });
            // O resumo ajuda quem pega a conversa; se a nota falhar, a conversa ainda vai para a equipe.
            await cw.send(accountId, conversationId, { content: handoffSummary(cfg, { need: excerpt, done: off.done }), privateNote: true }).catch(() => {});
            await cw.handoff(accountId, conversationId);
            if (cfg.handoff.team_id) await cw.assignTeam(accountId, conversationId, cfg.handoff.team_id).catch(() => {});
          }
          log({ event: "handled", action: "handoff", code: "mode_off" });
          return;
        }
      }

      // Imagem, áudio e vídeo (D28): o que der para entender entra na mensagem, e a equipe só é chamada
      // quando nada do que a pessoa mandou pôde ser lido. Num grupo, só chega aqui a mensagem que chamou o robô.
      const attachments = items.flatMap((item) => (Array.isArray(item.payload.attachments) ? item.payload.attachments : []));
      // Com ai.transcription "project", o áudio é transcrito pelo projeto, e o contêiner fica sem chave de IA.
      const transcriber =
        cfg.ai.transcription === "project"
          ? projectTranscriber((part) => project.transcribe({ account_id: accountId, conversation_id: conversationId, ...part }))
          : null;
      const media = attachments.length ? await mediaTools.prepare({ attachments, wants: cfg.media, transcriber }) : EMPTY_MEDIA;
      if (attachments.length) {
        const skipped = media.skipped.map((item) => `${item.kind}:${item.code}`).join(",");
        log({ event: "media", items: attachments.length, ...(skipped ? { code: skipped } : {}) });
      }
      for (const text of media.texts) memory.add(key, { role: "cliente", text });
      for (const image of media.images) {
        const memo = image.memo ?? "[a pessoa mandou uma imagem]";
        if (memo) memory.add(key, { role: "cliente", text: memo });
      }
      const heard = [...texts, ...media.texts];
      excerpt = heard.join(" ");
      if (!heard.length && !media.images.length) {
        if (attachments.length && pending) {
          await handoffFlow({
            cw,
            ids,
            config: cfg,
            pending,
            text: cfg.messages.anexo,
            reason: "a pessoa mandou um arquivo que o robô não conseguiu ler",
            category: "anexo",
            topic: "arquivo enviado",
            done: "A pessoa mandou um arquivo que o robô não conseguiu ler.",
          });
          log({ event: "handled", action: "handoff", code: "attachment" });
        } else log({ event: "skipped", code: "empty" });
        return;
      }
      // A transcrição também fica para a equipe, numa nota interna: quem atende lê sem ouvir.
      for (const note of media.notes) await cw.send(accountId, conversationId, { content: note, privateNote: true }).catch(() => {});

      // As palavras que chamam a equipe e o limite de respostas, com o limite do perfil quando ele tem.
      const rule = pending ? ruleHandoff(cfg, { text: excerpt, turns: memory.turns(key) }) : null;
      if (rule) {
        await handoffFlow({ cw, ids, config: cfg, pending, text: "", reason: rule.reason, category: rule.category, excerpt, done: rule.done });
        log({ event: "handled", action: "handoff", code: rule.code });
        return;
      }

      await ensureHistory(key, ids, cfg);

      // Num grupo não há consulta (invariante 14): a resposta chega a todos os participantes.
      const tools = group ? [] : cfg.tools;
      const system = buildSystemPrompt(group ? { ...config, tools } : cfg, {
        now: new Date(now()),
        contactName: !group && cfg.share_contact_name ? firstName(last.payload.sender?.name) : null,
        group,
        media: media.images.length > 0,
        documents: media.documents > 0,
        waiting: waitingTeam && !resuming,
        resumed: resuming ? { outOfHours: resume.outOfHours } : null,
      });
      const messages = endWithPerson(toMessages(memory.transcript(key)), heard);
      if (media.images.length) attachImages(messages, media.images);
      const providerGenerate = providerFor(cfg.ai.provider);
      const generate = ({ system: prompt, messages: history, schema }) =>
        providerGenerate({ ai: cfg.ai, system: prompt, messages: history, schema, keys: env.keys, fetchImpl, project, ids, tools, purpose: "acao" });
      const callTool = async (name, input) => {
        if (group) return { ok: false, code: "group_chat" };
        // Uma consulta pode confirmar quem é a pessoa (outro número, código por e-mail): o perfil é perguntado de novo na próxima leva.
        forgetProfile(key);
        return project.tool(name, { account_id: accountId, conversation_id: conversationId, inbox_id: inboxId, contact, input });
      };

      const showTyping = cfg.mode === "auto" && (pending || group || waitingTeam);
      if (showTyping) cw.typing(accountId, conversationId, true).catch(() => {});
      let action;
      try {
        action = await runAgent({ generate, system, messages, tools, callTool, onStep: ({ tool }) => log({ event: "lookup", tool }) });
      } finally {
        if (showTyping) cw.typing(accountId, conversationId, false).catch(() => {});
      }

      if (action.action === "reply") {
        if (cfg.mode === "sugestao") {
          await cw.send(accountId, conversationId, { content: `${SUGGESTION_PREFIX}\n\n${action.text}`, privateNote: true });
          if (pending) await cw.handoff(accountId, conversationId);
        } else {
          const sent = await cw.send(accountId, conversationId, { content: action.text });
          memory.add(key, { id: sent?.id, role: "robo", text: action.text });
          memory.countTurn(key);
          // O robô voltou: a equipe fica sabendo por uma nota, e a conversa entra na fila de quem espera uma pessoa.
          if (resuming) {
            const why = resume.outOfHours ? "a pessoa escreveu fora do horário de atendimento" : `ninguém da equipe respondeu em ${Math.round(resumeAfter / 60000)} minutos`;
            await cw.send(accountId, conversationId, { content: `O robô voltou a responder nesta conversa: ${why}. Ele para assim que alguém da equipe responder.`, privateNote: true }).catch(() => {});
            await markWaiting(cw, ids, cfg);
            // A volta vai à rota events como uma passagem (Atrupe, 15/12/2026): o projeto avisa a equipe no
            // WhatsApp, como quando o robô passa a conversa, e ela entra no relatório das passagens.
            await report(cfg, ids, { category: "volta", topic: action.topic, reason: `o robô voltou: ${why}`, excerpt });
          }
          // A resposta não estava no conhecimento e o robô ofereceu a equipe: entra nas lacunas, como uma passagem.
          if (action.category === "nao_sei") {
            await report(cfg, ids, { category: "nao_sei", topic: action.topic, reason: "o robô não sabia e ofereceu a equipe", excerpt });
          }
        }
        log({ event: "handled", action: "reply", lookups: action.lookups, provider: cfg.ai.provider, ms: now() - started });
        return;
      }

      // Depois que a equipe assumiu, sem resposta para sugerir o robô não escreve nada: passar para a equipe já aconteceu.
      if (afterTakeover) {
        log({ event: "handled", action: "no_suggestion", code: action.category, lookups: action.lookups, provider: cfg.ai.provider, ms: now() - started });
        return;
      }
      if (pending || group || waitingTeam || cfg.mode === "sugestao") {
        await handoffFlow({
          cw,
          ids,
          config: cfg,
          pending,
          text: action.text,
          reason: action.reason || "decisão do robô",
          category: action.category,
          topic: action.topic,
          excerpt,
          summary: action.summary,
        });
      }
      log({ event: "handled", action: "handoff", code: action.category, lookups: action.lookups, provider: cfg.ai.provider, ms: now() - started });
    } catch (error) {
      logger.error({ event: "failed", account: accountId, conversation: conversationId, code: error?.code ?? "unexpected", ms: now() - started });
      // Num grupo em que ninguém chamou o robô, nem a falha vira mensagem (invariante 13).
      if (group && !called) return;
      // Uma sugestão que falhou não vira nota: a equipe já está na conversa.
      if (afterTakeover) return;
      try {
        const code = error?.code ?? "erro inesperado";
        const text = cfg.mode === "sugestao" ? "" : cfg.messages.erro;
        await handoffFlow({ cw, ids, config: cfg, pending, text, reason: `o robô falhou (${code})`, category: "falha", excerpt, done: `O robô tentou responder e falhou (${code}).` });
      } catch (handoffError) {
        logger.error({ event: "handoff_failed", account: accountId, conversation: conversationId, code: handoffError?.code ?? "unexpected" });
      }
    }
  }

  /**
   * Uma pessoa respondeu: a conversa pendente abre para a equipe sem o robô escrever nada, e as mensagens do
   * cliente que chegaram junto ficam com ela. Resposta pelo celular do número: a etiqueta "celular" e, uma vez
   * por conversa, a nota que pede para registrar quem respondeu.
   */
  /**
   * O robô para nesta conversa (Atrupe, 15/12/2026): a pessoa respondeu rápido demais muitas vezes seguidas, como
   * outra automação faria. Nada vai à pessoa, para não alimentar a conversa: a equipe recebe a nota, a fila e o
   * aviso. Uma resposta de alguém da equipe solta o robô de novo.
   */
  async function processBrake(items) {
    const last = items[items.length - 1];
    const { accountId, config } = last;
    const conversationId = Number(last.payload.conversation.id);
    const ids = { account: accountId, conversation: conversationId };
    const cw = chatwootFactory({ baseUrl: env.chatwootUrl, token: config.chatwoot.bot_token, fetchImpl });
    const excerpt = items.map((item) => String(item.payload.content ?? "").trim()).filter(Boolean).join(" ");
    const seconds = Math.round(fastReply / 1000);
    try {
      const fresh = await cw.show(accountId, conversationId).catch(() => null);
      const status = fresh?.status ?? last.payload.conversation.status;
      await cw.send(accountId, conversationId, {
        content: `O robô parou de responder nesta conversa: do outro lado vieram ${fastRunLimit} respostas seguidas em até ${seconds} segundos, rápido demais para uma pessoa (resposta automática ou outro robô). Ele volta depois que alguém da equipe responder.`,
        privateNote: true,
      });
      if (status === "pending") await cw.handoff(accountId, conversationId);
      await markWaiting(cw, ids, config);
      await report(config, ids, {
        category: "limite",
        topic: "resposta automática do outro lado",
        reason: `o robô parou: ${fastRunLimit} respostas seguidas em até ${seconds} segundos`,
        excerpt,
      });
      logger.info({ event: "handled", account: accountId, conversation: conversationId, action: "brake", status });
    } catch (error) {
      logger.error({ event: "brake_failed", account: accountId, conversation: conversationId, code: error?.code ?? "unexpected" });
    }
  }

  async function processTakeover(items) {
    const last = items[items.length - 1];
    const { accountId, config } = last;
    const conversationId = Number(last.payload.conversation.id);
    const cw = chatwootFactory({ baseUrl: env.chatwootUrl, token: config.chatwoot.bot_token, fetchImpl });
    const phone = items.some((item) => item.takeover?.phone === true);
    try {
      const fresh = await cw.show(accountId, conversationId).catch(() => null);
      const status = fresh?.status ?? last.payload.conversation.status;
      if (status === "pending") await cw.handoff(accountId, conversationId);
      // Uma pessoa respondeu: a conversa sai da fila de quem espera a equipe.
      try {
        const labels = await cw.labels(accountId, conversationId);
        if (labels.includes(WAITING_LABEL)) await cw.setLabels(accountId, conversationId, labels.filter((label) => label !== WAITING_LABEL));
      } catch {
        // a etiqueta sai na próxima resposta da equipe
      }
      if (phone) {
        const current = await cw.labels(accountId, conversationId);
        if (!current.includes(PHONE_LABEL)) {
          // A nota antes da etiqueta: se a etiqueta falhar, a nota se repete na próxima, mas nunca falta.
          await cw.send(accountId, conversationId, { content: PHONE_NOTE, privateNote: true });
          await cw.setLabels(accountId, conversationId, [...current, PHONE_LABEL]);
        }
      }
      logger.info({ event: "handled", account: accountId, conversation: conversationId, action: "takeover", phone, status });
    } catch (error) {
      logger.error({ event: "takeover_failed", account: accountId, conversation: conversationId, code: error?.code ?? "unexpected" });
    }
  }

  /** Conversa que o robô passou e a equipe resolveu: até 3 perguntas e respostas sugeridas, sem dado pessoal. */
  async function processLearning(item) {
    const { accountId, config, payload } = item;
    const conversationId = Number(payload.id);
    const ids = { account: accountId, conversation: conversationId };
    try {
      const history = await project.history(accountId, conversationId, 50);
      const entries = (Array.isArray(history) ? history : history?.messages ?? []).filter((entry) => ROLE_LABEL[entry?.role] && String(entry.text ?? "").trim());
      if (!entries.some((entry) => entry.role === "equipe")) {
        logger.info({ event: "learning_skipped", account: accountId, conversation: conversationId, code: "no_team_reply" });
        return;
      }
      const transcript = entries.map((entry) => `${ROLE_LABEL[entry.role]}: ${scrub(entry.text, 1500)}`).join("\n");
      const providerGenerate = providerFor(config.ai.provider);
      const { text } = await providerGenerate({
        ai: config.ai,
        system: buildSuggestionPrompt(config),
        messages: [{ role: "user", content: `Conversa:\n${transcript}` }],
        schema: SUGGESTION_SCHEMA,
        keys: env.keys,
        fetchImpl,
        project,
        ids,
        tools: [],
        purpose: "sugestoes",
      });
      const suggestions = parseSuggestions(text)
        .map((suggestion) => ({ q: scrub(suggestion.q, 500), a: scrub(suggestion.a, 3000), why: scrub(suggestion.why, 300) }))
        .filter((suggestion) => suggestion.q && suggestion.a);
      if (!suggestions.length) {
        logger.info({ event: "learning_skipped", account: accountId, conversation: conversationId, code: "nothing_general" });
        return;
      }
      await project.suggestions({ account_id: accountId, conversation_id: conversationId, suggestions, at: new Date(now()).toISOString() });
      logger.info({ event: "learning_sent", account: accountId, conversation: conversationId, items: suggestions.length });
    } catch (error) {
      logger.warn({ event: "learning_failed", account: accountId, conversation: conversationId, code: error?.code ?? "unexpected" });
    }
  }

  const queue = createConversationQueue({
    debounceMs: env.debounceMs,
    run: (key, items) => {
      const last = items[items.length - 1];
      if (last.learn) return processLearning(last);
      // Uma resposta de pessoa no meio das mensagens vence: o robô não responde por cima dela.
      if (items.some((item) => item.takeover)) return processTakeover(items);
      if (items.some((item) => item.brake)) return processBrake(items);
      return processConversation(key, items);
    },
    onError: (error) => logger.error({ event: "queue_error", code: error?.code ?? "unexpected" }),
  });

  async function receive({ rawBody, headers }) {
    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return { status: 400, body: { ok: false, code: "bad_json" } };
    }
    const delivery = header(headers, "x-chatwoot-delivery");
    if (delivery && seen.has(delivery)) return { status: 200, body: { ok: true, ignored: "duplicate" } };
    const accountId = Number(payload?.account?.id);
    if (!Number.isInteger(accountId) || accountId <= 0) return { status: 200, body: { ok: true, ignored: "no_account" } };

    let config;
    try {
      config = await loadConfig(accountId, { timeout: 3000 });
    } catch (error) {
      logger.error({ event: "config_failed", account: accountId, code: error?.code ?? "config_failed" });
      return { status: 503, body: { ok: false, code: "config_unavailable" } };
    }
    const check = verifyChatwoot({
      secret: config.chatwoot.bot_secret,
      timestamp: header(headers, "x-chatwoot-timestamp"),
      signature: header(headers, "x-chatwoot-signature"),
      rawBody,
      now: now(),
    });
    if (!check.ok) {
      logger.warn({ event: "signature_refused", account: accountId, code: check.code });
      return { status: 401, body: { ok: false, code: check.code } };
    }
    if (delivery) seen.add(delivery);

    const decision = classify(payload, config);
    if (decision.record) memory.add(decision.key, decision.record);
    if (decision.teamReplied) {
      cancelResume(decision.key);
      // Uma pessoa da equipe respondeu: o ritmo recomeça, e o robô parado pela outra automação fica livre.
      paces.delete(decision.key);
    }
    if (payload.event === "conversation_resolved") paces.delete(`${accountId}:${Number(payload.id)}`);
    if (decision.autoReply) {
      logger.info({ event: "skipped", account: accountId, conversation: Number(payload.conversation?.id), code: "auto_reply" });
    }
    if (decision.brake) queue.push(decision.key, { payload, accountId, config, brake: true });
    if (decision.watch) watchResume(decision.key, { payload, accountId, config });
    if (decision.act) queue.push(decision.key, { payload, accountId, config });
    if (decision.takeover) queue.push(decision.key, { payload, accountId, config, takeover: decision.takeover });
    if (decision.learn) queue.push(decision.key, { payload, accountId, config, learn: true });
    return { status: 200, body: { ok: true, queued: Boolean(decision.act || decision.brake || decision.takeover || decision.learn) } };
  }

  return {
    receive,
    health: () => ({
      ok: true,
      version: VERSION,
      conversations: memory.size(),
      queued: queue.size,
      // transcriber: quem transcreve pelas chaves do contêiner; o projeto que transcreve não aparece aqui.
      media: { ffmpeg: mediaReady, transcriber: mediaTools.transcriber?.() ?? null, pdf: pdfReady },
    }),
    /** Confere se o ffmpeg está no contêiner; o /health mostra o resultado (null antes de conferir). */
    checkMedia: async () => {
      mediaReady = await mediaTools.available();
      pdfReady = mediaTools.pdfAvailable ? await mediaTools.pdfAvailable() : null;
      return mediaReady;
    },
    idle: () => queue.idle(),
  };
}
