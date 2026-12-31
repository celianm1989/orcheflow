import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { OrcheflowError } from "./errors.js";
import { runProjectChecks, type ProjectCheck } from "./project-checks.js";
import { runAutonomousProduct, type ProductBrief, type ProductReview } from "./product-workflow.js";

const brief: ProductBrief = {
  vision: "Une petite liste de courses utilisable.",
  scope: ["Ajouter un article", "Le retirer"],
  acceptanceCriteria: ["Un article peut être ajouté", "Un article peut être supprimé"],
  assumptions: ["Interface web locale"], clarificationQuestions: [],
};
const ready: ProductReview = {
  acceptance: brief.acceptanceCriteria.map((criterion) => ({ criterion, status: "met", evidence: "Code et test observés." })),
  blockingFindings: [], optionalSuggestions: [],
};
const context = { files: ["index.html", "app.js", "package.json"], filesTruncated: false,
  documents: [{ path: "package.json", text: "{ scripts: test }", truncated: false }] };
const passed: ProjectCheck[] = [{ script: "test", status: "passed", exitCode: 0, durationMs: 20, output: "2 tests passed" }];

function codexResponse(value: unknown): string { return JSON.stringify(value); }
function reviewWith(status: ProductReview["acceptance"][number]["status"], blocker: string): ProductReview {
  return { ...ready, acceptance: brief.acceptanceCriteria.map((criterion) => ({ criterion, status, evidence: blocker })), blockingFindings: blocker ? [blocker] : [] };
}

test("produit autonome : cadre, implémente, vérifie et livre après une correction groupée", async () => {
  const calls: Array<{ provider: string; access: string; prompt: string }> = [];
  let reviewCount = 0;
  let checkCount = 0;
  const statuses: string[] = [];
  const result = await runAutonomousProduct({ task: "Crée une liste de courses simple.", project: "Courses", root: ".", projectContext: context }, {
    async Codex(prompt, _signal, access = "read-only") {
      calls.push({ provider: "Codex", access, prompt });
      if (prompt.includes("Product Owner et architecte")) return codexResponse(brief);
      reviewCount++;
      return codexResponse(reviewCount === 1 ? reviewWith("not-met", "Le test de suppression échoue.") : ready);
    },
    async Claude(prompt, _signal, access = "read-only") {
      calls.push({ provider: "Claude", access, prompt });
      return "Fichiers réalisés.";
    },
  }, (status) => statuses.push(status), undefined, async () => {
    checkCount++;
    return checkCount === 1 ? [{ script: "test", status: "failed", exitCode: 1, durationMs: 30, output: "delete item test failed" }] : passed;
  });

  assert.equal(result.status, "succeeded");
  assert.equal(result.correctionCycles, 1);
  assert.equal(result.totalCalls, 5);
  assert.deepEqual(calls.map(({ provider, access }) => [provider, access]), [
    ["Codex", "read-only"], ["Claude", "workspace-write"], ["Codex", "read-only"],
    ["Claude", "workspace-write"], ["Codex", "read-only"],
  ]);
  assert.match(calls[3].prompt, /Le test de suppression échoue/);
  assert.match(calls[3].prompt, /delete item test failed/);
  assert.deepEqual(statuses, ["Cadrage du produit", "Implémentation en cours", "Vérification du produit", "Vérification du produit", "Correction des anomalies", "Vérification du produit", "Vérification du produit", "Produit livré"]);
});

test("produit autonome : regroupe les questions et s’arrête avant toute écriture", async () => {
  const calls: string[] = [];
  const needsInput = { ...brief, clarificationQuestions: ["Doit-on stocker les données durablement ?", "Quel compte doit y accéder ?"] };
  const result = await runAutonomousProduct({ task: "Crée un outil de liste.", project: "Courses", root: ".", projectContext: context }, {
    async Codex() { calls.push("Codex"); return codexResponse(needsInput); },
    async Claude() { calls.push("Claude"); return assert.fail("Aucune écriture avant clarification"); },
  }, () => {});
  assert.equal(result.status, "needs-input");
  assert.equal(result.brief.clarificationQuestions.length, 2);
  assert.deepEqual(calls, ["Codex"]);
});

test("produit autonome : arrête les cycles à la limite configurée et conserve le rapport", async () => {
  let reviews = 0;
  let implementations = 0;
  const result = await runAutonomousProduct({ task: "Crée une liste.", project: "Courses", root: ".", projectContext: context, maxCycles: 1 }, {
    async Codex() {
      if (reviews++ === 0) return codexResponse(brief);
      return codexResponse(reviewWith("not-met", `Anomalie ${reviews}.`));
    },
    async Claude() { implementations++; return "tentative"; },
  }, () => {}, undefined, async () => passed);
  assert.equal(result.status, "failed");
  assert.equal(result.correctionCycles, 1);
  assert.equal(implementations, 2);
  assert.match(result.summary, /limite de cycles/);
});

test("produit autonome : détecte une revue sans progrès", async () => {
  let reviews = 0;
  let changes = 0;
  const result = await runAutonomousProduct({ task: "Crée une liste.", project: "Courses", root: ".", projectContext: context, maxCycles: 3 }, {
    async Codex() { return reviews++ === 0 ? codexResponse(brief) : codexResponse(reviewWith("not-met", "Le bouton manque.")); },
    async Claude() { changes++; return "aucun changement"; },
  }, () => {}, undefined, async () => passed);
  assert.equal(result.status, "failed");
  assert.equal(result.correctionCycles, 1);
  assert.equal(changes, 2);
  assert.match(result.summary, /aucune amélioration mesurable/);
});

test("produit autonome : signale les critères non vérifiables sans relancer Claude", async () => {
  const manualReview: ProductReview = {
    ...ready,
    acceptance: brief.acceptanceCriteria.map((criterion) => ({
      criterion, status: "not-verifiable", evidence: "Nécessite un navigateur réel.",
    })),
  };
  let codexCalls = 0;
  let claudeCalls = 0;
  const result = await runAutonomousProduct({ task: "Crée une liste.", project: "Courses", root: ".", projectContext: context, maxCycles: 3 }, {
    async Codex() { return codexCalls++ === 0 ? codexResponse(brief) : codexResponse(manualReview); },
    async Claude() { claudeCalls++; return "implémenté"; },
  }, () => {}, undefined, async () => passed);
  assert.equal(result.status, "needs-input");
  assert.equal(result.correctionCycles, 0);
  assert.equal(result.totalCalls, 3);
  assert.equal(claudeCalls, 1);
  assert.equal(result.limitations.length, brief.acceptanceCriteria.length);
});

test("produit autonome : ne considère pas les suggestions facultatives comme bloquantes", async () => {
  const result = await runAutonomousProduct({ task: "Crée une liste.", project: "Courses", root: ".", projectContext: context, maxCycles: 0 }, {
    async Codex(prompt) { return prompt.includes("Product Owner et architecte") ? codexResponse(brief) : codexResponse({ ...ready, optionalSuggestions: ["Ajouter un thème sombre."] }); },
    async Claude() { return "implémenté"; },
  }, () => {}, undefined, async () => passed);
  assert.equal(result.status, "succeeded");
  assert.equal(result.correctionCycles, 0);
});

test("produit autonome : refuse une configuration de cycles invalide avant tout appel", async () => {
  let calls = 0;
  await assert.rejects(runAutonomousProduct({ task: "x", project: "x", root: ".", projectContext: context, maxCycles: 4 }, {
    async Codex() { calls++; return ""; }, async Claude() { return ""; },
  }, () => {}), { code: "INVALID_CONFIGURATION" });
  assert.equal(calls, 0);
});

test("produit autonome : propage une réponse non structurée sans lancer Claude", async () => {
  let claudeCalls = 0;
  await assert.rejects(runAutonomousProduct({ task: "x", project: "x", root: ".", projectContext: context }, {
    async Codex() { return "plan sans JSON"; }, async Claude() { claudeCalls++; return ""; },
  }, () => {}), { code: "INVALID_RESPONSE" });
  assert.equal(claudeCalls, 0);
});

test("checks projet : lance uniquement les scripts reconnus déclarés et s’arrête au premier échec", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-project-checks-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "test", typecheck: "typecheck", arbitrary: "ignored", build: "build" } }));
  const executed: string[] = [];
  const result = await runProjectChecks(root, undefined, async (_root, script) => {
    executed.push(script);
    return { script, status: "failed", exitCode: 1, durationMs: 1, output: "token=private-value" };
  });
  assert.deepEqual(executed, ["test"]);
  assert.equal(result[0].status, "failed");
});

test("checks projet : ignore proprement un projet sans package.json", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-no-manifest-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(await runProjectChecks(root), []);
});

test("produit autonome : annulation après le cadrage empêche l’implémentation", async () => {
  const controller = new AbortController();
  let claudeCalls = 0;
  await assert.rejects(runAutonomousProduct({ task: "x", project: "x", root: ".", projectContext: context }, {
    async Codex() { controller.abort(); return codexResponse(brief); },
    async Claude() { claudeCalls++; return ""; },
  }, () => {}, controller.signal), { code: "WORKFLOW_CANCELLED" });
  assert.equal(claudeCalls, 0);
});

test("produit autonome : timeout ou erreur du connecteur interrompt le workflow sans relance", async () => {
  let codexCalls = 0;
  let claudeCalls = 0;
  await assert.rejects(runAutonomousProduct({ task: "x", project: "x", root: ".", projectContext: context }, {
    async Codex() { codexCalls++; throw new OrcheflowError("AGENT_TIMEOUT", { provider: "Codex" }); },
    async Claude() { claudeCalls++; return ""; },
  }, () => {}), { code: "AGENT_TIMEOUT" });
  assert.equal(codexCalls, 1);
  assert.equal(claudeCalls, 0);
});

test("produit autonome : un timeout d’implémentation Claude arrête tout sans relance ni vérification", async () => {
  const calls: string[] = [];
  await assert.rejects(runAutonomousProduct({ task: "x", project: "x", root: ".", projectContext: context }, {
    async Codex() { calls.push("Codex"); return codexResponse(brief); },
    async Claude() { calls.push("Claude"); throw new OrcheflowError("AGENT_TIMEOUT", { provider: "Claude" }); },
  }, () => {}, undefined, async () => assert.fail("aucune vérification après un timeout")), { code: "AGENT_TIMEOUT" });
  assert.deepEqual(calls, ["Codex", "Claude"]);
});
