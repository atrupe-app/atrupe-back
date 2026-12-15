// O robô não sai da conversa (Atrupe, 14/12/2026): a fila "aguardando-equipe", a volta quando a equipe assume
// e deixa a pessoa sem resposta, e a espera pela equipe sem teto de respostas.
// Uso, da raiz do atrupe-back: node --test atendimento/testes/robo-volta.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const SRC = process.env.ROBO_SRC ?? fileURLToPath(new URL("../base/bot/src", import.meta.url));
const { createBot, WAITING_LABEL } = await import(pathToFileURL(`${SRC}/bot.mjs`).href);
const { hmacHex } = await import(pathToFileURL(`${SRC}/signature.mjs`).href);

const SECRET = "segredo";
/** O prazo da equipe nos testes, no lugar dos 10 minutos. */
const RESUME_MS = 40;

function harness({ aiAnswers, hours = null, resumeAfterMs = RESUME_MS, maxBotTurns = 30, reportEnabled = false }) {
  const sent = [];
  const events = [];
  const state = { status: "pending", labels: [] };
  const prompts = [];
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
    handoff: { max_bot_turns: maxBotTurns },
    hours,
  };
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname.split("/").pop();
    let body = {};
    if (path === "config") body = config;
    else if (path === "contact") body = { profile: null };
    else if (path === "history") body = [];
    else if (path === "events") events.push(JSON.parse(init.body));
    else if (path === "generate") {
      const system = JSON.parse(init.body).system;
      prompts.push(typeof system === "string" ? system : JSON.stringify(system));
      body = aiAnswers.shift();
    }
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  const bot = createBot({
    // Aqui as mensagens chegam na velocidade de uma máquina: o freio contra outra automação (robo-automatica.test.mjs)
    // fica de fora, para os testes medirem só a volta e a espera.
    env: { projectUrl: "http://projeto/atendimento/robo", secret: "s", chatwootUrl: "http://cw", debounceMs: 5, configTtlMs: 60000, configStaleMs: 60000, keys: {}, resumeAfterMs, fastRunLimit: 1000 },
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
  /** Espera o prazo da equipe passar e o robô terminar o que tiver para fazer. */
  const afterDeadline = async () => {
    await sleep(RESUME_MS * 3);
    await bot.idle();
  };
  const toClient = () => sent.filter((m) => !m.privateNote).map((m) => m.content);
  const notes = () => sent.filter((m) => m.privateNote).map((m) => m.content);
  return { sent, state, prompts, events, fromClient, fromTeam, afterDeadline, toClient, notes };
}

const reply = (text) => ({ action: "reply", text, tool: "", input: "", reason: "", category: "", topic: "", summary: {} });
const handoff = (text) => ({ action: "handoff", text, tool: "", input: "", reason: "cobrança", category: "decisao_humana", topic: "boleto", summary: {} });

test("ao chamar a equipe, a conversa entra na fila aguardando-equipe; a resposta de uma pessoa tira", async () => {
  const h = harness({ aiAnswers: [handoff("Avisei a equipe e sigo por aqui.")] });
  await h.fromClient("meu boleto veio errado");
  assert.ok(h.state.labels.includes(WAITING_LABEL));
  assert.ok(h.state.labels.includes("robo-passou"));
  await h.fromTeam("Oi Ana, já vejo para você.");
  assert.ok(!h.state.labels.includes(WAITING_LABEL));
  // A etiqueta da passagem fica: é o histórico de que o robô chamou a equipe.
  assert.ok(h.state.labels.includes("robo-passou"));
});

test("a equipe assumiu e não respondeu no prazo: o robô volta, avisa a equipe e a conversa volta para a fila", async () => {
  const h = harness({ aiAnswers: [handoff("Avisei a equipe e sigo por aqui."), reply("A equipe ainda não conseguiu responder. Para cadastrar o cliente, vá em Cadastros › Clientes.")] });
  await h.fromClient("meu boleto veio errado");
  await h.fromTeam("Oi Ana, já vejo para você.");
  await h.fromClient("e como cadastro um cliente?");
  // Dentro do prazo, a conversa é da equipe: o robô não fala.
  assert.deepEqual(h.toClient(), ["Avisei a equipe e sigo por aqui."]);
  await h.afterDeadline();
  assert.equal(h.toClient().length, 2);
  assert.match(h.prompts[1], /ninguém da equipe respondeu ainda\. Você voltou/);
  assert.ok(h.notes().some((note) => /O robô voltou a responder nesta conversa: ninguém da equipe respondeu/.test(note)));
  assert.ok(h.state.labels.includes(WAITING_LABEL));
});

test("a volta vai à rota events como passagem, para o projeto avisar a equipe no WhatsApp", async () => {
  const h = harness({
    aiAnswers: [handoff("Avisei a equipe e sigo por aqui."), { ...reply("A equipe ainda não conseguiu responder. Vá em Cadastros › Clientes."), topic: "cadastro de cliente" }],
    reportEnabled: true,
  });
  await h.fromClient("meu boleto veio errado");
  await h.fromTeam("Oi Ana, já vejo para você.");
  await h.fromClient("e como cadastro um cliente?");
  assert.deepEqual(h.events.map((e) => e.category), ["decisao_humana"]);
  await h.afterDeadline();
  const volta = h.events.filter((e) => e.category === "volta");
  assert.equal(volta.length, 1);
  assert.equal(volta[0].kind, "handoff");
  assert.equal(volta[0].conversation_id, 7);
  assert.equal(volta[0].topic, "cadastro de cliente");
  assert.match(volta[0].reason, /^o robô voltou: ninguém da equipe respondeu em \d+ minutos$/);
  assert.match(volta[0].excerpt, /como cadastro um cliente/);
});

test("depois de voltar, as respostas seguintes não repetem o aviso", async () => {
  const h = harness({ aiAnswers: [handoff("Avisei a equipe e sigo por aqui."), reply("resposta 1"), reply("resposta 2")], reportEnabled: true });
  await h.fromClient("meu boleto veio errado");
  await h.fromTeam("Oi Ana, já vejo para você.");
  await h.fromClient("e como cadastro um cliente?");
  await h.afterDeadline();
  await h.fromClient("e um produto?");
  assert.equal(h.toClient().length, 3);
  assert.equal(h.events.filter((e) => e.category === "volta").length, 1);
});

test("a equipe respondeu dentro do prazo: o robô não volta", async () => {
  const h = harness({ aiAnswers: [handoff("Avisei a equipe e sigo por aqui."), reply("não deveria sair")] });
  await h.fromClient("meu boleto veio errado");
  await h.fromTeam("Oi Ana, já vejo para você.");
  await h.fromClient("obrigada! e o cliente?");
  await h.fromTeam("O cadastro fica em Cadastros › Clientes.");
  await h.afterDeadline();
  assert.deepEqual(h.toClient(), ["Avisei a equipe e sigo por aqui."]);
});

test("depois de voltar, o robô segue respondendo até uma pessoa da equipe responder", async () => {
  const h = harness({ aiAnswers: [handoff("Avisei a equipe e sigo por aqui."), reply("resposta 1"), reply("resposta 2"), reply("não deveria sair")] });
  await h.fromClient("meu boleto veio errado");
  await h.fromTeam("Oi Ana, já vejo para você.");
  await h.fromClient("e como cadastro um cliente?");
  await h.afterDeadline();
  await h.fromClient("e um produto?");
  assert.deepEqual(h.toClient().slice(1), ["resposta 1", "resposta 2"]);
  await h.fromTeam("Voltei, Ana.");
  await h.fromClient("ok");
  assert.equal(h.toClient().length, 3);
  assert.ok(!h.state.labels.includes(WAITING_LABEL));
});

test("conversa aberta pela equipe, sem passagem do robô: sem resposta no prazo, o robô também volta", async () => {
  const h = harness({ aiAnswers: [reply("A equipe ainda não conseguiu responder. Posso ajudar enquanto isso?")] });
  h.state.status = "open";
  await h.fromClient("oi, tem alguém aí?");
  assert.equal(h.sent.length, 0);
  await h.afterDeadline();
  assert.equal(h.toClient().length, 1);
  assert.ok(h.state.labels.includes(WAITING_LABEL));
});

test("fora do horário, o robô volta na hora", async () => {
  const h = harness({ aiAnswers: [reply("A equipe está fora do horário. Posso ajudar enquanto isso?")], hours: { timezone: "America/Sao_Paulo", days: {} }, resumeAfterMs: 60000 });
  h.state.status = "open";
  await h.fromClient("oi, tem alguém aí?");
  await sleep(30);
  await h.afterDeadline();
  assert.equal(h.toClient().length, 1);
  assert.match(h.prompts[0], /fora do horário de atendimento e ninguém da equipe está disponível/);
  assert.ok(h.notes().some((note) => /fora do horário de atendimento/.test(note)));
});

test("fora do horário, com alguém da equipe conversando agora, vale o prazo", async () => {
  const h = harness({ aiAnswers: [reply("não deveria sair")], hours: { timezone: "America/Sao_Paulo", days: {} }, resumeAfterMs: 60000 });
  h.state.status = "open";
  await h.fromTeam("Oi Ana, sou a Lívia, estou vendo aqui.");
  await h.fromClient("obrigada!");
  await h.afterDeadline();
  assert.equal(h.toClient().length, 0);
});

test("com a volta desligada (0), a conversa da equipe fica com a equipe", async () => {
  const h = harness({ aiAnswers: [reply("não deveria sair")], resumeAfterMs: 0 });
  h.state.status = "open";
  await h.fromClient("oi, tem alguém aí?");
  await h.afterDeadline();
  assert.equal(h.sent.length, 0);
});

test("esperando a equipe, o robô não se cala depois do dobro do limite de respostas", async () => {
  const answers = [reply("r1"), reply("r2"), handoff("Avisei a equipe e sigo por aqui."), reply("r3"), reply("r4"), reply("r5"), reply("r6")];
  const h = harness({ aiAnswers: answers, maxBotTurns: 3 });
  for (const text of ["a", "b", "c", "d", "e", "f", "g"]) await h.fromClient(text);
  // Antes, com limite 3, o robô parava na 6ª resposta; agora segue enquanto ninguém da equipe responde.
  assert.equal(h.toClient().filter((text) => /^r\d$/.test(text)).length, 6);
});
