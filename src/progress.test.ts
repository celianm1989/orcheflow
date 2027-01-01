import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { OrcheflowError } from "./errors.js";
import { createNarrator, detectLanguage, type ProgressMessage } from "./progress.js";
import { createUiServer } from "./ui/server.js";

const agents = {
  paul: { id: "a1", name: "Paul", provider: "Codex" as const, role: "Product Owner" },
  dora: { id: "a2", name: "Dora", provider: "Claude" as const, role: "Développeur" },
};
function narrate(language: "fr" | "en" = "fr") {
  const messages: ProgressMessage[] = [];
  const narrator = createNarrator(language, (message) => messages.push(message));
  return { narrator, messages, texts: () => messages.map(({ text }) => text) };
}

test("avancement : suit la langue du message", () => {
  assert.equal(detectLanguage("Ajoute un filtre à la liste de courses"), "fr");
  assert.equal(detectLanguage("Please add a filter to the shopping list"), "en");
  assert.equal(detectLanguage("README.md"), "fr");
  const { narrator, texts } = narrate("en");
  narrator.observe({ type: "team.analysis", agent: agents.paul });
  assert.equal(texts().length, 1);
  assert.match(texts()[0], /Paul.*request/);
});

test("avancement : un modèle est annoncé avec son fournisseur, quel que soit le nom de l'agent", () => {
  const { narrator, texts } = narrate();
  narrator.activity("Claude", { kind: "model", model: "claude-opus-5-6" }, "Codex");
  narrator.activity("Claude", { kind: "model", model: "claude-opus-5-6" }, "Claude (remplace Codex)");
  narrator.observe({ type: "agent.call", provider: "Codex", model: "gpt-6-luna", agent: { id: "a1", name: "Paul", instructions: "" } });
  assert.deepEqual(texts(), [
    "Codex (Claude) répond avec le modèle claude-opus-5-6.",
    "Claude (remplace Codex) répond avec le modèle claude-opus-5-6.",
    "Paul (Codex) est lancé avec le modèle gpt-6-luna.",
  ]);
});

test("avancement : évite les répétitions, regroupe les lectures et masque les secrets", () => {
  const { narrator, messages, texts } = narrate();
  narrator.observe({ type: "team.analysis", agent: agents.paul });
  narrator.observe({ type: "team.synthesis", agent: agents.dora });
  assert.equal(messages[1].kind, "handoff");
  for (let index = 0; index < 20; index++) narrator.activity("Claude", { kind: "read", path: `f${index}.ts` });
  narrator.activity("Claude", { kind: "edited", path: "a.ts" });
  narrator.activity("Claude", { kind: "edited", path: "a.ts" });
  narrator.activity("Claude", { kind: "note", text: `**Je continue** avec password=motdepasse ${"x".repeat(500)}` });
  narrator.activity("Claude", { kind: "note", text: '{"type":"message"}' });
  assert.equal(texts().filter((text) => text.includes(" lit ")).length, 8);
  assert.equal(texts().filter((text) => text.includes("poursuit la lecture")).length, 1);
  assert.equal(texts().filter((text) => text === "Claude a modifié a.ts.").length, 1);
  assert.match(texts().at(-1)!, /^Je continue avec password=\[REDACTED\]/);
  assert.ok(texts().at(-1)!.length <= 220);
  assert.doesNotMatch(texts().join(), /motdepasse/);
});

test("avancement : explique un délai dépassé et le sort des fichiers", () => {
  const { narrator, messages } = narrate();
  narrator.activity("Claude", { kind: "created", path: "a.ts" });
  narrator.observe({ type: "error", diagnostic: { code: "AGENT_TIMEOUT", provider: "Claude", timeoutMs: 600_000 } });
  assert.equal(messages.at(-1)?.kind, "error");
  assert.equal(messages.at(-1)?.text,
    "Claude n’a pas terminé dans le délai prévu (10 min). L’exécution s’arrête. Les fichiers déjà modifiés restent en place.");
});

test("avancement : l'activité est diffusée pendant l'appel et une erreur reste sans donnée sensible", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-progress-"));
  let fail = false;
  let release!: () => void;
  const mayFinish = new Promise<void>((resolve) => { release = resolve; });
  const server = createUiServer([{ id: "1", name: "Projet", root }], (_project, _codex, _claude, onActivity) => ({
    async Codex() {
      if (fail) throw new OrcheflowError("PROCESS_FAILED", { provider: "Codex", cause: { stderr: "secret-cli-output" } });
      return JSON.stringify({ items: [{ id: "E1", type: "question", text: "Relire" }], missions: [{ id: "M1", agentId: "a2", title: "Relecture", mission: "Relire", kind: "analysis", items: ["E1"] }] });
    },
    async Claude() {
      onActivity("Claude", { kind: "read", path: "index.html" });
      await mayFinish;
      return JSON.stringify({ status: "done", summary: "Fait", result: "Relu", items: [{ id: "E1", status: "met", evidence: "Lu" }] });
    },
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { release(); server.closeAllConnections(); server.close(); rmSync(root, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const team = Object.values(agents).map(({ role, ...agent }) => ({ ...agent, description: "", model: "", instructions: "", role: { name: role, description: "", instructions: role } }));
  const run = (members = team) => fetch(`${origin}/api/run`, {
    method: "POST", headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ projectId: "1", message: "Relis le projet", history: [], mode: "team", maxCalls: 6, maxCycles: 0, agents: members }),
  });
  let received = "";
  for await (const chunk of (await run()).body!.pipeThrough(new TextDecoderStream())) {
    received += chunk;
    // Dora ne termine qu'après réception de son activité : le message est bien diffusé pendant l'appel.
    if (/Dora[^"]* lit index\.html/.test(received)) release();
  }
  assert.equal(JSON.parse(received.trim().split("\n").at(-1)!).result.status, "succeeded");
  fail = true;
  const failed = await (await run(team.slice(0, 1))).text();
  const progress = failed.trim().split("\n").map((line) => JSON.parse(line)).filter(({ type }) => type === "progress") as ProgressMessage[];
  assert.equal(progress.at(-1)?.kind, "error");
  assert.doesNotMatch(failed, /secret-cli-output/);
});

test("avancement : l'installation des dépendances est annoncée comme étape en cours", () => {
  const { narrator, messages } = narrate();
  narrator.step({ type: "check", script: "install" });
  assert.equal(messages[0].kind, "step");
  assert.match(messages[0].text, /installe les dépendances/);
});
