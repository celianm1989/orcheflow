import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { OrcheflowError } from "./errors.js";
import { runAutonomousProduct, type ProductBrief, type ProductReview } from "./product-workflow.js";
import type { ProjectCheck } from "./project-checks.js";
import { createRunRelay } from "./run-relay.js";

const brief: ProductBrief = {
  vision: "Une liste de courses.", scope: ["Ajouter un article"], acceptanceCriteria: ["Ajout possible", "Retrait possible"],
  assumptions: ["Stockage local"], clarificationQuestions: [],
};
const met: ProductReview = {
  acceptance: brief.acceptanceCriteria.map((criterion) => ({ criterion, status: "met", evidence: "Vu dans app.js." })),
  blockingFindings: [], optionalSuggestions: [],
};
const passed: ProjectCheck[] = [{ script: "test", status: "passed", exitCode: 0, durationMs: 5, output: "SORTIE-BRUTE" }];

function workspace(t: TestContext, prefix = "orcheflow-relay-") {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const input = (root: string) => ({ task: "DEMANDE-INITIALE", project: "Courses", root, projectContext: { files: [], filesTruncated: false, documents: [] } });
const read = (root: string, path: string) => JSON.parse(readFileSync(join(root, path), "utf8"));

test("relais : transmet les fichiers et anomalies d’un agent à l’autre et conserve l’état final", async (t) => {
  const root = workspace(t);
  const relay = createRunRelay(root, "Courses");
  const reviewPrompts: string[] = [];
  const claudePrompts: string[] = [];
  const statuses: string[] = [];
  const result = await runAutonomousProduct(input(root), {
    async Codex(prompt) {
      if (prompt.includes("Product Owner et architecte")) {
        assert.equal(existsSync(join(root, ".orcheflow")), false);
        return JSON.stringify(brief);
      }
      statuses.push(read(root, relay.path).status);
      reviewPrompts.push(prompt);
      return JSON.stringify(reviewPrompts.length > 1 ? met : {
        acceptance: [met.acceptance[0], { criterion: "Retrait possible", status: "not-met", evidence: "Fonction absente." }],
        blockingFindings: ["Le retrait manque."], optionalSuggestions: ["Ajouter un thème sombre."],
      });
    },
    async Claude(prompt) {
      statuses.push(read(root, relay.path).status);
      claudePrompts.push(prompt);
      if (claudePrompts.length === 1) {
        assert.deepEqual(read(root, relay.path).brief.acceptanceCriteria, brief.acceptanceCriteria);
        writeFileSync(join(root, "app.js"), "ajouter();");
      } else {
        assert.deepEqual(read(root, relay.path).remaining, {
          criteria: [{ criterion: "Retrait possible", status: "not-met", evidence: "Fonction absente." }],
          blockingFindings: ["Le retrait manque."],
        });
        writeFileSync(join(root, "retrait.js"), "retirer();");
      }
      return "REPONSE-BRUTE";
    },
  }, () => {}, undefined, async () => passed, undefined, relay);

  assert.deepEqual(statuses, ["implementing", "reviewing", "correcting", "reviewing"]);
  assert.match(reviewPrompts[0], /"changedFiles":\["app\.js"\]/);
  assert.match(reviewPrompts[0], /ajouter\(\);/); // un fichier créé par Claude est relu par Codex
  assert.match(claudePrompts[1], /"changedFiles":\["app\.js"\]/);
  assert.match(claudePrompts[1], /Le retrait manque\./);
  assert.doesNotMatch(claudePrompts[1], /thème sombre|Vu dans app\.js/);

  assert.equal(result.relayPath, relay.path);
  const text = readFileSync(join(root, relay.path), "utf8");
  const saved = JSON.parse(text);
  assert.equal(saved.version, 1);
  assert.equal(saved.status, "succeeded");
  assert.equal(saved.correctionCycles, 1);
  assert.deepEqual(saved.changedFiles, ["app.js", "retrait.js"]);
  assert.deepEqual(saved.checks, [{ script: "test", status: "passed", exitCode: 0, durationMs: 5 }]);
  assert.deepEqual(saved.remaining, { criteria: [], blockingFindings: [] });
  assert.doesNotMatch(text, /DEMANDE-INITIALE|REPONSE-BRUTE|SORTIE-BRUTE/);
  assert.equal(readdirSync(join(root, ".orcheflow", "runs")).length, 1);
});

test("relais : après un timeout, garde le code d’erreur et les fichiers déjà modifiés", async (t) => {
  const root = workspace(t);
  const relay = createRunRelay(root, "Courses");
  await assert.rejects(runAutonomousProduct(input(root), {
    async Codex() { return JSON.stringify(brief); },
    async Claude() {
      writeFileSync(join(root, "partiel.js"), "x");
      throw new OrcheflowError("AGENT_TIMEOUT", { provider: "Claude", cause: new Error("CAUSE-BRUTE") });
    },
  }, () => {}, undefined, async () => passed, undefined, relay), { code: "AGENT_TIMEOUT" });
  const saved = read(root, relay.path);
  assert.equal(saved.status, "interrupted");
  assert.equal(saved.errorCode, "AGENT_TIMEOUT");
  assert.deepEqual(saved.changedFiles, ["partiel.js"]);
  assert.doesNotMatch(JSON.stringify(saved), /CAUSE-BRUTE/);
});

test("relais : n’écrit rien quand le cadrage demande une clarification", async (t) => {
  const root = workspace(t);
  const result = await runAutonomousProduct(input(root), {
    async Codex() { return JSON.stringify({ ...brief, clarificationQuestions: ["Pour qui ?"] }); },
    async Claude() { return assert.fail("aucun appel attendu"); },
  }, () => {}, undefined, undefined, undefined, createRunRelay(root, "Courses"));
  assert.equal(result.relayPath, undefined);
  assert.deepEqual(result.limitations, []);
  assert.deepEqual(readdirSync(root), []);
});

test("relais : masque les secrets reconnus, borne les textes et ignore une altération du fichier", async (t) => {
  const root = workspace(t);
  const relay = createRunRelay(root, "Courses");
  await relay.update({ brief: { ...brief, vision: "v".repeat(5_000), assumptions: ["password: hunter2-prive"] } });
  assert.equal(relay.saved, true);
  const first = readFileSync(join(root, relay.path), "utf8");
  assert.doesNotMatch(first, /hunter2/);
  assert.equal(JSON.parse(first).brief.vision.length, 1_001);
  writeFileSync(join(root, relay.path), "altéré par un agent");
  await relay.update({ status: "reviewing" });
  assert.equal(read(root, relay.path).status, "reviewing");
  assert.deepEqual(read(root, relay.path).brief.scope, brief.scope);
});

test("relais : reste invisible pour Git sans modifier le .gitignore du projet", async (t) => {
  const root = workspace(t);
  execFileSync("git", ["init", "-q"], { cwd: root });
  await createRunRelay(root, "Courses").update({ brief });
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }), "");
  assert.equal(existsSync(join(root, ".gitignore")), false);
});

test("relais : refuse une jonction hors du projet et signale l’échec sans arrêter l’exécution", async (t) => {
  const root = workspace(t);
  const outside = workspace(t, "orcheflow-relay-outside-");
  mkdirSync(join(outside, "cible"));
  symlinkSync(join(outside, "cible"), join(root, ".orcheflow"), "junction");
  const result = await runAutonomousProduct(input(root), {
    async Codex(prompt) { return JSON.stringify(prompt.includes("Product Owner et architecte") ? brief : met); },
    async Claude() { return "fait"; },
  }, () => {}, undefined, async () => passed, undefined, createRunRelay(root, "Courses"));
  assert.equal(result.status, "succeeded");
  assert.equal(result.relayPath, undefined);
  assert.match(result.limitations.join(), /fichier de relais/);
  assert.deepEqual(readdirSync(join(outside, "cible")), []);
});
