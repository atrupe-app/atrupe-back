// Reproduz o caso de 07/12/2026 (conversas 18 e 19): a pessoa mandou duas mensagens seguidas, a segunda
// entrou na memória antes da resposta à primeira, e a conversa mandada à IA terminava na fala do robô.
// A IA recusava (http400) e a conversa ia para a equipe. Uso, da raiz do atrupe-back:
// node --test atendimento/testes/robo-fim-na-pessoa.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";

const SRC = process.env.ROBO_SRC ?? fileURLToPath(new URL("../base/bot/src", import.meta.url));
const { endWithPerson, attachImages } = await import(pathToFileURL(`${SRC}/bot.mjs`).href);

test("a leva que chegou durante a resposta fecha a conversa, na fala da pessoa", () => {
  const messages = [
    { role: "user", content: "Como emito a nota?" },
    { role: "assistant", content: "Vá em Fiscal › Notas." },
  ];
  const out = endWithPerson(messages, ["?"]);
  assert.equal(out.at(-1).role, "user");
  assert.equal(out.at(-1).content, "?");
});

test("a conversa que já termina na pessoa não muda", () => {
  const messages = [
    { role: "assistant", content: "Oi" },
    { role: "user", content: "preciso de ajuda" },
  ];
  assert.deepEqual(endWithPerson([...messages], ["preciso de ajuda"]), messages);
});

test("memória vazia: a leva vira a mensagem; só imagem ganha o texto padrão", () => {
  assert.deepEqual(endWithPerson([], ["a", "b"]), [{ role: "user", content: "a\nb" }]);
  assert.deepEqual(endWithPerson([], []), [{ role: "user", content: "A pessoa mandou uma imagem." }]);
});

test("as imagens vão para a fala da pessoa que fecha a conversa", () => {
  const messages = endWithPerson(
    [{ role: "user", content: "q" }, { role: "assistant", content: "r" }],
    ["olha o print"],
  );
  attachImages(messages, [{ mime: "image/png", data: "AAAA" }]);
  assert.equal(messages.at(-1).role, "user");
  assert.ok(Array.isArray(messages.at(-1).content));
});
