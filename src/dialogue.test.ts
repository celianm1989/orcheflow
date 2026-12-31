import assert from "node:assert/strict";
import { test } from "node:test";
import { runAutonomousDialogue } from "./dialogue.js";

const context = { task: "Prépare une mini fonctionnalité", project: "Démo" };
const roles = { Codex: "Product Owner", Claude: "Ingénieur développeur" };

test("dialogue autonome : termine dès que les critères structurés sont satisfaits", async () => {
  const calls: string[] = [];
  const result = await runAutonomousDialogue(context, {
    async Codex(prompt) {
      calls.push("Codex");
      assert.match(prompt, /critères d’acceptation/);
      return JSON.stringify({ type: "complete", summary: "Produit prêt", criteria: [{ criterion: "Répond à la demande", status: "met", evidence: "Test simulé passé" }] });
    },
    async Claude() { calls.push("Claude"); return "{}"; },
  }, roles, { maxCalls: 6, async askUser() { throw new Error("Question inattendue"); } }, () => {});
  assert.deepEqual(calls, ["Codex"]);
  assert.equal(result.totalAttempts, 1);
  assert.equal(result.completion?.summary, "Produit prêt");
});

test("dialogue autonome : une question structurée suspend puis reprend sans rejouer les appels", async () => {
  const calls: string[] = [];
  const events: string[] = [];
  let answered = false;
  const result = await runAutonomousDialogue(context, {
    async Codex(prompt) {
      calls.push("Codex");
      if (calls.length > 1) assert.match(prompt, /B/);
      return calls.length === 1
        ? JSON.stringify({ type: "message", text: "Critères établis" })
        : JSON.stringify({ type: "complete", summary: "Choix intégré", criteria: [{ criterion: "Décision prise", status: "met", evidence: "Réponse de l’utilisateur" }] });
    },
    async Claude() {
      calls.push("Claude");
      return JSON.stringify({ type: "question", question: { text: "Quel format ?", kind: "single", options: ["A", "B"], allowOther: true } });
    },
  }, roles, { maxCalls: 6, async askUser(question) {
    events.push(question.kind);
    answered = true;
    assert.deepEqual(question.options, ["A", "B"]);
    return { values: ["B"] };
  } }, (event) => events.push(event.type));
  assert.equal(answered, true);
  assert.deepEqual(calls, ["Codex", "Claude", "Codex"]);
  assert.equal(result.completion?.summary, "Choix intégré");
  assert.ok(events.includes("question.answered"));
});

test("dialogue autonome : respecte le plafond et conserve les critères non satisfaits", async () => {
  let calls = 0;
  const result = await runAutonomousDialogue(context, {
    async Codex() { calls++; return JSON.stringify({ type: "complete", summary: "Partiel", criteria: [{ criterion: "Interface clavier", status: "unmet", evidence: "Non testé" }] }); },
    async Claude() { calls++; return JSON.stringify({ type: "message", text: "Correction proposée" }); },
  }, roles, { maxCalls: 2, async askUser() { throw new Error("Question inattendue"); } }, () => {});
  assert.equal(calls, 2);
  assert.equal(result.completion, undefined);
  assert.equal(result.criteria[0].status, "unmet");
  assert.match(result.final, /Correction proposée/);
});

test("dialogue autonome : refuse un plafond d’appels hors limites", async () => {
  await assert.rejects(runAutonomousDialogue(context, {
    async Codex() { return ""; }, async Claude() { return ""; },
  }, roles, { maxCalls: 13, async askUser() { return { values: [] }; } }, () => {}), { code: "INVALID_CONFIGURATION" });
});

test("dialogue autonome : annulation pendant une question empêche tout appel suivant", async () => {
  const controller = new AbortController();
  let calls = 0;
  const pending = runAutonomousDialogue(context, {
    async Codex() { calls++; return JSON.stringify({ type: "question", question: { text: "Quelle cible ?", kind: "free" } }); },
    async Claude() { calls++; return "ne doit pas être appelé"; },
  }, roles, { maxCalls: 4, askUser(_question, signal) {
    return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new DOMException("Arrêt", "AbortError")), { once: true }));
  } }, () => {}, controller.signal);
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, { code: "WORKFLOW_CANCELLED" });
  assert.equal(calls, 1);
});

test("dialogue autonome : arrête une répétition exacte avant le plafond", async () => {
  let calls = 0;
  const result = await runAutonomousDialogue(context, {
    async Codex() { calls++; return JSON.stringify({ type: "message", text: "Même résultat" }); },
    async Claude() { calls++; return JSON.stringify({ type: "message", text: "Même résultat" }); },
  }, roles, { maxCalls: 8, async askUser() { return { values: [] }; } }, () => {});
  assert.equal(calls, 2);
  assert.equal(result.stopReason, "no-progress");
});

test("dialogue autonome : conserve l’autorisation d’écriture Codex ponctuelle sans élargir les tours suivants", async () => {
  const accesses: Array<[string, string]> = [];
  await runAutonomousDialogue(context, {
    async Codex(_prompt, _signal, access = "read-only") { accesses.push(["Codex", access]); return JSON.stringify({ type: "message", text: `Avancée Codex ${access}` }); },
    async Claude(_prompt, _signal, access = "read-only") { accesses.push(["Claude", access]); return JSON.stringify({ type: "message", text: "Avancée Claude" }); },
  }, roles, { maxCalls: 3, async askUser() { return { values: [] }; } }, () => {}, undefined, true);
  assert.deepEqual(accesses, [["Codex", "workspace-write"], ["Claude", "read-only"], ["Codex", "read-only"]]);
});

test("dialogue autonome : accepte les formats de clarification à choix multiple et libre", async () => {
  for (const question of [
    { text: "Choisissez les plateformes", kind: "multiple", options: ["A", "B"], allowOther: true },
    { text: "Précisez le besoin", kind: "free" },
  ]) {
    let received = "";
    await runAutonomousDialogue(context, {
      async Codex() { return JSON.stringify({ type: "question", question }); },
      async Claude() { return JSON.stringify({ type: "message", text: "Suite" }); },
    }, roles, { maxCalls: 2, async askUser(value) { received = value.kind; return { values: value.kind === "free" ? ["Texte libre"] : ["A", "B"] }; } }, () => {});
    assert.equal(received, question.kind);
  }
});
