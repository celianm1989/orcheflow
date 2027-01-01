import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { OrcheflowError } from "./errors.js";
import { createNarrator, detectLanguage, type ProgressMessage } from "./progress.js";
import { createUiServer } from "./ui/server.js";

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
  narrator.observe({ type: "product.status", status: "Cadrage du produit", provider: "Codex" });
  assert.deepEqual(texts(), ["Codex is analysing your request and setting the success criteria."]);
});

test("avancement : évite les répétitions, regroupe les lectures et masque les secrets", () => {
  const { narrator, messages, texts } = narrate();
  narrator.observe({ type: "product.status", status: "Cadrage du produit", provider: "Codex" });
  narrator.observe({ type: "product.status", status: "Implémentation en cours", provider: "Claude" });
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

test("avancement : un arrêt au plafond n’est pas présenté comme une réponse aboutie", () => {
  const { narrator, messages } = narrate();
  narrator.observe({ type: "autonomous.status", status: "limit-reached", calls: 4, detail: "" });
  narrator.observe({ type: "result" });
  assert.deepEqual(messages.map(({ kind }) => kind), ["warning"]);
});

test("avancement : le mode Produit raconte relais, fichiers, contrôles, problèmes et corrections sans appel en plus", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-progress-"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "node check.cjs" } }));
  writeFileSync(join(root, "check.cjs"), "");
  let calls = 0;
  let reviews = 0;
  let releaseClaude!: () => void;
  const claudeMayFinish = new Promise<void>((resolve) => { releaseClaude = resolve; });
  const server = createUiServer([{ id: "1", name: "Projet", root }], (_project, _codex, _claude, onActivity) => ({
    async Codex(prompt) {
      calls++;
      if (prompt.includes("cadrage exécutable")) return JSON.stringify({
        vision: "Une liste simple", scope: [], acceptanceCriteria: ["Ajouter"], assumptions: ["Stockage local"], clarificationQuestions: [],
      });
      const met = ++reviews > 1;
      return JSON.stringify({ acceptance: [{ criterion: "Ajouter", status: met ? "met" : "not-met", evidence: "x" }],
        blockingFindings: met ? [] : ["Le bouton manque."], optionalSuggestions: [] });
    },
    async Claude() {
      calls++;
      onActivity("Claude", { kind: "created", path: "index.html" });
      await claudeMayFinish;
      return "Fait";
    },
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(root, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const response = await fetch(`${origin}/api/run`, {
    method: "POST", headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ projectId: "1", message: "Crée une liste", history: [], mode: "autonomous",
      allowCodexWrite: false, allowProductWrite: true, maxCycles: 1 }),
  });
  let received = "";
  for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
    received += chunk;
    // Claude ne termine qu'après réception de son activité : le message est bien diffusé pendant l'appel.
    if (received.includes("Claude a créé index.html.")) releaseClaude();
  }
  const records = received.trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(calls, 5);
  assert.equal(records.at(-1).type, "product.result");
  const texts = records.filter(({ type }) => type === "progress").map(({ text }) => text.replace(/\d+ s\./, "N s."));
  assert.deepEqual(texts.slice(1), [
    "Codex analyse votre demande et définit les critères de réussite.",
    "Cadrage terminé, 1 critère à satisfaire. Objectif : Une liste simple",
    "Choix retenus : Stockage local",
    "Codex passe le relais à Claude, qui réalise le produit.",
    "Claude a créé index.html.",
    "Claude a terminé cette étape : 1 fichier créé.",
    "Orcheflow lance les tests du projet.",
    "Les tests du projet : réussite en N s.",
    "Claude passe le relais à Codex, qui compare le résultat aux critères.",
    "Revue terminée : 0 critère sur 1 satisfait.",
    "Problème relevé : Le bouton manque.",
    "Codex passe le relais à Claude pour corriger les problèmes relevés (correction 1 sur 1 au maximum).",
    "Claude a créé index.html.",
    "Claude a terminé cette étape : 1 fichier créé.",
    "Orcheflow lance les tests du projet.",
    "Les tests du projet : réussite en N s.",
    "Claude passe le relais à Codex, qui compare le résultat aux critères.",
    "Revue terminée : 1 critère sur 1 satisfait.",
    "Tous les critères sont satisfaits. Le rapport final est prêt.",
  ]);
});

test("avancement : dialogue et workflow montrent les relais, une erreur reste sans donnée sensible", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-progress-modes-"));
  let fail = false;
  const server = createUiServer([{ id: "1", name: "Projet", root }], () => ({
    async Codex() { return "Proposition"; },
    async Claude() {
      if (fail) throw new OrcheflowError("PROCESS_FAILED", { provider: "Claude", cause: { stderr: "secret-cli-output" } });
      return "Avis";
    },
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(root, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const run = async (settings: object) => {
    const response = await fetch(`${origin}/api/run`, {
      method: "POST", headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ projectId: "1", message: "Relis le projet", history: [], allowCodexWrite: false, ...settings }),
    });
    const body = await response.text();
    return { body, progress: body.trim().split("\n").map((line) => JSON.parse(line)).filter(({ type }) => type === "progress") as ProgressMessage[] };
  };
  const dialogue = { mode: "dialogue", rounds: 1, roles: { Codex: "Product Owner", Claude: "Ingénieur développeur" } };
  assert.deepEqual((await run(dialogue)).progress.slice(1).map(({ text }) => text), [
    "Codex, dans son rôle de Product Owner, analyse votre demande.",
    "Codex passe le relais. Claude, dans son rôle d’Ingénieur développeur, rédige la synthèse finale.",
    "La réponse finale est prête.",
  ]);
  const workflow = await run({ mode: "workflow", providers: { Generator: "Codex", Critic: "Claude", Reviser: "Codex" }, notes: { Generator: "", Critic: "", Reviser: "" } });
  assert.deepEqual(workflow.progress.slice(1).map(({ kind }) => kind), ["info", "handoff", "handoff", "success"]);
  fail = true;
  const failed = await run(dialogue);
  assert.equal(failed.progress.at(-1)?.kind, "error");
  assert.doesNotMatch(failed.body, /secret-cli-output/);
});

test("avancement : l'installation des dépendances est annoncée comme étape en cours", () => {
  const { narrator, messages } = narrate();
  narrator.step({ type: "check", script: "install" });
  assert.equal(messages[0].kind, "step");
  assert.match(messages[0].text, /installe les dépendances/);
});
