// A resposta automática do outro lado e a conversa com outra automação (Atrupe, 15/12/2026). Sem o teto de
// respostas na espera pela equipe, a mensagem de ausência do WhatsApp Business da pessoa (ou outro robô) faria o
// robô conversar sem fim. Uso, da raiz do atrupe-back: node --test atendimento/testes/robo-automatica.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const SRC = process.env.ROBO_SRC ?? fileURLToPath(new URL("../base/bot/src", import.meta.url));
const { createBot, looksAutomatic, WAITING_LABEL } = await import(pathToFileURL(`${SRC}/bot.mjs`).href);
const { hmacHex } = await import(pathToFileURL(`${SRC}/signature.mjs`).href);

const SECRET = "segredo";
/** Os prazos dos testes, no lugar dos 10 minutos, 30 segundos e 8 segundos. */
const RESUME_MS = 40;
const FAST_MS = 200;
const WINDOW_MS = 400;
/** Mais do que a janela da resposta automática: uma pessoa lendo e escrevendo. */
const SLOW = WINDOW_MS + 150;

/** A mensagem de ausência que chegou na conversa 28, em 14/12/2026. */
const AUSENCIA = "Oie, Agradecemos sua mensagem. Não estamos disponíveis no momento retornaremos em breve. 😁😉";

function harness({ aiAnswers, fastRunLimit = 6, reportEnabled = false }) {
  const sent = [];
  const events = [];
  const state = { status: "pending", labels: [] };
  let msgId = 1000;
  const chatwootFactory = () => ({
    show: async () => ({ status: state.status }),
    send: async (_a, _c, { content, privateNote }) => {
      sent.push({ content, privateNote: Boolean(privateNote) });
      return { id: ++msgId };
    },
    handoff: async () => {
      state.status = "open";
    },
    typing: async () => {},
    labels: async () => [...state.labels],
    setLabels: async (_a, _c, labels) => {
      state.labels = labels;
    },
    assignTeam: async () => {},
  });
  const config = {
    mode: "auto",
    brand: "Atrupe",
    chatwoot: { bot_token: "t", bot_secret: SECRET },
    ai: { provider: "project" },
    report: { enabled: reportEnabled },
    handoff: { max_bot_turns: 30 },
  };
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname.split("/").pop();
    let body = {};
    if (path === "config") body = config;
    else if (path === "contact") body = { profile: null };
    else if (path === "history") body = [];
    else if (path === "events") events.push(JSON.parse(init.body));
    else if (path === "generate") body = aiAnswers.shift() ?? reply("sem resposta preparada");
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  const bot = createBot({
    env: {
      projectUrl: "http://projeto/atendimento/robo",
      secret: "s",
      chatwootUrl: "http://cw",
      debounceMs: 5,
      configTtlMs: 60000,
      configStaleMs: 60000,
      keys: {},
      resumeAfterMs: RESUME_MS,
      autoReplyWindowMs: WINDOW_MS,
      fastReplyMs: FAST_MS,
      fastRunLimit,
    },
    fetchImpl,
    chatwootFactory,
    mediaFactory: () => ({ available: async () => false, transcriber: () => null, collect: async () => ({ images: [], texts: [], notes: [], skipped: [], documents: 0 }) }),
  });
  let id = 1;
  const deliver = async (payload) => {
    const rawBody = JSON.stringify(payload);
    const ts = String(Math.floor(Date.now() / 1000));
    await bot.receive({ rawBody, headers: { "x-chatwoot-timestamp": ts, "x-chatwoot-signature": `sha256=${hmacHex(SECRET, `${ts}.${rawBody}`)}`, "x-chatwoot-delivery": `d${id++}` } });
    await bot.idle();
  };
  const conv = () => ({ id: 7, status: state.status, labels: [...state.labels] });
  const fromClient = (content) =>
    deliver({ event: "message_created", account: { id: 1 }, id: id++, content, message_type: "incoming", sender: { id: 5, name: "Ana Souza", phone_number: "+5511999990000", type: "contact" }, conversation: conv(), inbox: { id: 1 } });
  const fromTeam = (content) =>
    deliver({ event: "message_created", account: { id: 1 }, id: id++, content, message_type: "outgoing", sender: { id: 9, type: "user" }, conversation: conv(), inbox: { id: 1 } });
  const afterDeadline = async () => {
    await sleep(RESUME_MS * 3);
    await bot.idle();
  };
  const toClient = () => sent.filter((m) => !m.privateNote).map((m) => m.content);
  const notes = () => sent.filter((m) => m.privateNote).map((m) => m.content);
  return { sent, state, events, fromClient, fromTeam, afterDeadline, toClient, notes };
}

function reply(text) {
  return { action: "reply", text, tool: "", input: "", reason: "", category: "", topic: "", summary: {} };
}
const handoff = (text) => ({ action: "handoff", text, tool: "", input: "", reason: "cobrança", category: "decisao_humana", topic: "boleto", summary: {} });

test("as frases da mensagem de ausência são reconhecidas; uma pergunta comum não", () => {
  assert.ok(looksAutomatic(AUSENCIA));
  assert.ok(looksAutomatic("Olá! Esta é uma mensagem automática. Nosso horário de atendimento é de segunda a sexta."));
  assert.ok(looksAutomatic("Obrigado pelo seu contato! Em breve um de nossos atendentes vai falar com você."));
  assert.ok(looksAutomatic("No momento não podemos atender. Responderemos assim que possível."));
  assert.ok(!looksAutomatic("como cadastro um cliente novo?"));
  assert.ok(!looksAutomatic("o boleto veio com o valor errado"));
  assert.ok(!looksAutomatic("obrigada, deu certo!"));
});

test("a mensagem de ausência logo depois da resposta da equipe: o robô não responde nem volta (conversa 28)", async () => {
  const h = harness({ aiAnswers: [handoff("Avisei a equipe e sigo por aqui."), reply("não deveria sair")] });
  await h.fromClient("meu boleto veio errado");
  await h.fromTeam("O módulo de notas fiscais funciona assim: ...");
  await h.fromClient(AUSENCIA);
  await h.afterDeadline();
  assert.deepEqual(h.toClient(), ["Avisei a equipe e sigo por aqui."]);
  assert.ok(!h.notes().some((note) => /O robô voltou a responder/.test(note)));
});

test("a mensagem de ausência logo depois da resposta do robô, na espera pela equipe: o robô não responde", async () => {
  const h = harness({ aiAnswers: [handoff("Avisei a equipe e sigo por aqui."), reply("não deveria sair")] });
  await h.fromClient("meu boleto veio errado");
  await h.fromClient(AUSENCIA);
  assert.deepEqual(h.toClient(), ["Avisei a equipe e sigo por aqui."]);
});

test("a mesma resposta automática repetida, sem frase típica, não vira conversa sem fim", async () => {
  const h = harness({ aiAnswers: [handoff("Avisei a equipe e sigo por aqui."), reply("r1"), reply("não deveria sair")] });
  await h.fromClient("meu boleto veio errado");
  // A primeira vez parece uma mensagem comum, e o robô responde.
  await h.fromClient("Olá! Recebemos seu contato, logo falamos com você.");
  // A segunda é igual, chegou na hora: é a automação do outro lado.
  await h.fromClient("Olá! Recebemos seu contato, logo falamos com você.");
  assert.deepEqual(h.toClient(), ["Avisei a equipe e sigo por aqui.", "r1"]);
});

test("outra automação com textos diferentes: o robô para depois da sequência rápida e avisa a equipe", async () => {
  const h = harness({ aiAnswers: [reply("r1"), reply("r2"), reply("r3"), reply("não deveria sair")], fastRunLimit: 3, reportEnabled: true });
  await h.fromClient("oi");
  await h.fromClient("menu 1");
  await h.fromClient("menu 2");
  // A terceira resposta rápida seguida completa a sequência: nada vai à pessoa.
  await h.fromClient("menu 3");
  await h.fromClient("menu 4");
  assert.deepEqual(h.toClient(), ["r1", "r2", "r3"]);
  assert.ok(h.notes().some((note) => /O robô parou de responder nesta conversa/.test(note)));
  assert.equal(h.state.status, "open");
  assert.ok(h.state.labels.includes(WAITING_LABEL));
  const limite = h.events.filter((e) => e.category === "limite");
  assert.equal(limite.length, 1);
  assert.match(limite[0].reason, /^o robô parou: 3 respostas seguidas/);
});

test("depois de parado, a resposta de alguém da equipe solta o robô", async () => {
  const h = harness({ aiAnswers: [reply("r1"), reply("r2"), reply("r3"), reply("de volta")], fastRunLimit: 3 });
  for (const text of ["oi", "menu 1", "menu 2", "menu 3"]) await h.fromClient(text);
  await h.fromTeam("Oi, aqui é a Lívia.");
  await sleep(SLOW);
  await h.fromClient("e como faço o cadastro?");
  // A conversa está com a equipe: sem resposta dela no prazo, o robô volta.
  await h.afterDeadline();
  assert.deepEqual(h.toClient(), ["r1", "r2", "r3", "de volta"]);
});

test("uma pessoa escrevendo no próprio ritmo conversa sem limite, mesmo com 'fora do horário' no texto", async () => {
  const answers = ["r1", "r2", "r3", "r4", "r5"].map(reply);
  const h = harness({ aiAnswers: answers, fastRunLimit: 3 });
  for (const text of ["oi", "quero saber do plano", "vocês atendem fora do horário?", "e no sábado?", "obrigada"]) {
    await h.fromClient(text);
    await sleep(SLOW);
  }
  assert.deepEqual(h.toClient(), ["r1", "r2", "r3", "r4", "r5"]);
});
