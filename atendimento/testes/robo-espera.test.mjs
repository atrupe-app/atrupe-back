// Reproduz o caso de 03/12/2026: o robô passou a conversa, ninguém da equipe respondeu e a pessoa fez outra
// pergunta. Uso, da raiz do atrupe-back: node --test atendimento/testes/robo-espera.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";

const SRC = process.env.ROBO_SRC ?? fileURLToPath(new URL("../base/bot/src", import.meta.url));
const { createBot } = await import(pathToFileURL(`${SRC}/bot.mjs`).href);
const { hmacHex } = await import(pathToFileURL(`${SRC}/signature.mjs`).href);

const SECRET = "segredo";

function harness({ aiAnswers, history = [] }) {
  const sent = [];
  const events = [];
  const state = { status: "pending", labels: [] };
  const prompts = [];
  let msgId = 1000;
  const chatwootFactory = () => ({
    show: async () => ({ status: state.status }),
    send: async (_a, _c, { content, privateNote }) => {
      sent.push({ content, privateNote });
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
    report: { enabled: true },
    handoff: { max_bot_turns: 30 },
  };
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    const path = u.pathname.split("/").pop();
    let body = {};
    if (path === "config") body = config;
    else if (path === "contact") body = { profile: null };
    else if (path === "history") body = history;
    else if (path === "generate") {
      const payload = JSON.parse(init.body);
      prompts.push(payload.system);
      body = aiAnswers.shift();
    } else if (path === "events") {
      events.push(JSON.parse(init.body));
      body = { ok: true };
    }
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  const bot = createBot({
    env: { projectUrl: "http://projeto/atendimento/robo", secret: "s", chatwootUrl: "http://cw", debounceMs: 5, configTtlMs: 60000, configStaleMs: 60000, keys: {} },
    fetchImpl,
    chatwootFactory,
    mediaFactory: () => ({ available: async () => false, transcriber: () => null, collect: async () => ({ images: [], texts: [], notes: [], skipped: [], documents: 0 }) }),
  });
  let id = 1;
  const deliver = async (payload) => {
    const rawBody = JSON.stringify(payload);
    const ts = String(Math.floor(Date.now() / 1000));
    const r = await bot.receive({ rawBody, headers: { "x-chatwoot-timestamp": ts, "x-chatwoot-signature": `sha256=${hmacHex(SECRET, `${ts}.${rawBody}`)}`, "x-chatwoot-delivery": `d${id++}` } });
    await bot.idle();
    return r;
  };
  const conv = () => ({ id: 7, status: state.status, labels: [...state.labels] });
  const fromClient = (content) =>
    deliver({ event: "message_created", account: { id: 1 }, id: id++, content, message_type: "incoming", sender: { id: 5, name: "Ana Souza", phone_number: "+5511999990000", type: "contact" }, conversation: conv(), inbox: { id: 1 } });
  const fromTeam = (content) =>
    deliver({ event: "message_created", account: { id: 1 }, id: id++, content, message_type: "outgoing", sender: { id: 9, type: "user" }, conversation: conv(), inbox: { id: 1 } });
  return { sent, events, state, prompts, fromClient, fromTeam };
}

const reply = (text, extra = {}) => ({ action: "reply", text, tool: "", input: "", reason: "", category: "", topic: "", summary: {}, ...extra });
const handoff = (text) => ({ action: "handoff", text, tool: "", input: "", reason: "cobrança", category: "decisao_humana", topic: "boleto", summary: {} });

test("depois de passar, a pergunta nova é respondida enquanto a equipe não responde", async () => {
  const h = harness({ aiAnswers: [handoff("Vou chamar alguém da equipe."), reply("Para cadastrar o cliente, vá em Cadastros › Clientes.")] });
  await h.fromClient("meu boleto veio errado");
  assert.equal(h.state.status, "open");
  assert.ok(h.state.labels.includes("robo-passou"));
  await h.fromClient("e como cadastro um cliente?");
  const publicMsgs = h.sent.filter((m) => !m.privateNote).map((m) => m.content);
  assert.deepEqual(publicMsgs, ["Vou chamar alguém da equipe.", "Para cadastrar o cliente, vá em Cadastros › Clientes."]);
  assert.match(h.prompts[1], /já foi passada para a equipe/);
});

test("depois que a equipe responde, o robô fica quieto", async () => {
  const h = harness({ aiAnswers: [handoff("Vou chamar alguém da equipe."), reply("não deveria sair")] });
  await h.fromClient("meu boleto veio errado");
  await h.fromTeam("Oi Ana, já vejo para você.");
  await h.fromClient("obrigada! e o cliente?");
  const publicMsgs = h.sent.filter((m) => !m.privateNote).map((m) => m.content);
  assert.deepEqual(publicMsgs, ["Vou chamar alguém da equipe."]);
});

test("depois de reiniciar, o histórico do projeto decide", async () => {
  const h = harness({
    aiAnswers: [reply("Para cadastrar o cliente, vá em Cadastros › Clientes.")],
    history: [
      { role: "cliente", text: "meu boleto veio errado" },
      { role: "robo", text: "Vou chamar alguém da equipe." },
    ],
  });
  h.state.status = "open";
  h.state.labels = ["robo-passou"];
  await h.fromClient("e como cadastro um cliente?");
  assert.equal(h.sent.filter((m) => !m.privateNote).length, 1);
});

test("conversa aberta pela equipe sem passagem do robô não recebe resposta", async () => {
  const h = harness({ aiAnswers: [reply("não deveria sair")] });
  h.state.status = "open";
  await h.fromClient("oi");
  assert.equal(h.sent.length, 0);
});

test("resposta que oferece a equipe por não saber entra nas lacunas", async () => {
  const h = harness({ aiAnswers: [reply("Não tenho essa informação. Quer que eu chame alguém da equipe?", { category: "nao_sei", topic: "locação de painéis" })] });
  await h.fromClient("vocês têm locação de painéis?");
  assert.equal(h.state.status, "pending");
  assert.equal(h.events.length, 1);
  assert.equal(h.events[0].category, "nao_sei");
});
