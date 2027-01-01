import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import type { Provider } from "../errors.js";
import { createUiServer } from "./server.js";

const role = { name: "Développeur", description: "", instructions: "Travaille avec soin." };
const solo = (provider: Provider) => [{ id: "a1", name: "Alice", description: "", provider, model: "", instructions: "", role }];
const all = { write: true, commands: true, install: true };
const symptom = "Quand j’ajoute un article à la liste et que je recharge la page, il disparaît.";
type Call = { provider: Provider; root: string; access: string; prompt: string; step: string; context: any };
type Script = (call: Call) => unknown;

/** Dépôt minimal : le bug est dans un fichier que le symptôme ne nomme pas. */
function makeRepository(root: string) {
  const files = {
    "package.json": JSON.stringify({ name: "liste", type: "module", scripts: { test: "node --test \"test/*.test.js\"" } }),
    "lib/store.js": "export function add(saved, item) {\n  const next = [...saved, item];\n  return { shown: next, saved };\n}\n",
    "lib/unrelated.js": "export const version = 1;\n",
    "test/store.test.js": "import test from 'node:test';\ntest('existant', () => {});\n",
  };
  for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); }
  const git = (...args: string[]) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", "-c", "user.name=T", "-c", "user.email=t@example.invalid", ...args], { cwd: root, stdio: "pipe" });
  git("init", "--quiet"); git("add", "--all"); git("commit", "--quiet", "-m", "départ");
  // État réel du développeur : une modification locale et un fichier non suivi.
  writeFileSync(join(root, "lib/unrelated.js"), "export const version = 2;\n");
  writeFileSync(join(root, "notes.md"), "non suivi\n");
  writeFileSync(join(root, ".env"), "SECRET=valeur-secrete\n");
}
const reproduction = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../lib/store.js';\ntest('article conservé', () => assert.deepEqual(add([], 'Pain').saved, ['Pain'], 'article perdu'));\n";
const report = (items: string[], extra: object = {}) => ({ status: "done", summary: "Fait", result: "Fait.", items: items.map((id) => ({ id, status: "met", evidence: "Preuve" })), ...extra });
const plan = { requestKind: "bugfix", items: [{ id: "E1", type: "feature", text: "L’article reste après rechargement" }], missions: [
  { id: "M1", agentId: "a1", title: "Chercher la cause", mission: "Localise.", kind: "analysis", items: [] },
  { id: "M2", agentId: "a1", title: "Corriger", mission: "Corrige.", kind: "write", items: ["E1"], dependsOn: ["M1"] },
  { id: "M3", agentId: "a1", title: "Relire", mission: "Relis.", kind: "review", items: ["E1"], dependsOn: ["M2"] }] };
/** Agent simulé : cherche, lit, écrit le test, corrige, puis relit. */
const agent: Script = ({ step, root, context }) => {
  if (step === "plan") return plan;
  if (step === "analysis") {
    if (!context.exploration) return { status: "explore", requests: [{ type: "search", query: "saved" }] };
    if (context.exploration.length === 1) return { status: "explore", requests: [{ type: "read", path: context.exploration[0].matches[0].path, startLine: 1, endLine: 20 }] };
    return report([]);
  }
  if (step === "reproduce") {
    writeFileSync(join(root, "test/repro.test.js"), reproduction);
    return report([], { test: { file: "test/repro.test.js", name: "article conservé", expectedFailure: "article perdu" } });
  }
  if (step === "write") {
    writeFileSync(join(root, "lib/store.js"), readFileSync(join(root, "lib/store.js"), "utf8").replace("shown: next, saved }", "shown: next, saved: next }"));
    writeFileSync(join(root, "lib/unrelated.js"), readFileSync(join(root, "lib/unrelated.js"), "utf8") + "export const extra = true;\n");
  }
  return report(["E1"]);
};
const stepOf = (prompt: string) => prompt.includes("Étape : analyse de la demande") ? "plan" : prompt.includes("Étape : mission de contrôle") ? "review"
  : prompt.includes("Étape : mission de reproduction") ? "reproduce" : prompt.includes("Étape : mission de réalisation") ? "write" : prompt.includes("Étape : mission d’analyse") ? "analysis" : "other";

async function start(t: TestContext, { prepare = makeRepository, script = agent, available }: { prepare?: (root: string) => void; script?: Script; available?: Provider[] } = {}) {
  const root = mkdtempSync(join(tmpdir(), "orcheflow bug "));
  prepare(root);
  const calls: Call[] = [];
  const server = createUiServer([{ id: "1", name: "Projet", root }], (project) => {
    const link = (provider: Provider) => async (prompt: string, signal?: AbortSignal, access = "read-only") => {
      const call = { provider, root: project.root, access, prompt, step: stepOf(prompt), context: JSON.parse(prompt.split("\n\nContexte JSON\n\n").at(-1)!) };
      calls.push(call);
      const reply = await script(call);
      signal?.throwIfAborted();
      return JSON.stringify(reply);
    };
    return { Codex: link("Codex"), Claude: link("Claude") };
  }, false, undefined, [], undefined, available);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => { server.closeAllConnections(); server.close(); await new Promise((resolve) => setTimeout(resolve, 200)); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, data: object) => fetch(`${origin}${path}`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(data) });
  const run = async (provider: Provider, extra: object = {}) => {
    const response = await post("/api/run", { projectId: "1", message: symptom, history: [], mode: "team", allowCodexWrite: false, agents: solo(provider), permissions: all, maxCalls: 10, maxCycles: 1, ...extra });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
  };
  const at = (path: string) => readFileSync(join(root, path), "utf8");
  return { root, calls, origin, post, run, at };
}

const last = (lines: any[]) => lines.at(-1).result;
const step = (calls: Call[], name: string) => calls.filter((call) => call.step === name);

const demos = new URL("../../demos/persistence-bug/", import.meta.url);
const { findBrowser } = await import(new URL("browser.js", demos).href);

// Chaque scénario a son serveur, son dépôt et sa copie : ils peuvent s'exécuter ensemble.
describe("correction de bug", { concurrency: 4 }, () => {
for (const provider of ["Claude", "Codex"] as const) test(`bug : ${provider} seul cherche, reproduit, corrige et relit dans une copie`, async (t) => {
  const { root, calls, origin, run, at } = await start(t, { available: [provider] });
  const lines = await run(provider);
  const result = last(lines);
  assert.ok(result, JSON.stringify(lines.at(-1)));
  assert.equal(result.status, "succeeded", result.final);
  assert.equal(result.delivery, "verified");
  assert.ok(calls.every((call) => call.provider === provider));
  // L'investigation : aucun accès en écriture, et le fichier est trouvé sans avoir été nommé.
  assert.ok(step(calls, "analysis").length === 3 && step(calls, "analysis").every(({ access }) => access === "read-only"));
  assert.match(step(calls, "analysis")[2].context.exploration[1].text, /shown: next, saved/);
  // Les écritures ont lieu dans la copie, qui contient l'état réel du développeur sans ses secrets.
  const writer = step(calls, "write")[0];
  assert.notEqual(writer.root, root);
  assert.equal(writer.access, "workspace-write");
  assert.ok(calls.every(({ prompt }) => !prompt.includes("valeur-secrete")));
  const review = step(calls, "review")[0].context;
  assert.match(review.proposedDiff, /\+ {2}return \{ shown: next, saved: next \}/);
  // Le même test échoue pour la raison attendue, puis réussit.
  const { before, after, reproduced, command } = result.reproduction;
  assert.equal(reproduced, true);
  assert.equal(before.status, "failed");
  assert.match(before.output, /article perdu/);
  assert.equal(after.status, "passed");
  assert.match(command, /test\/repro\.test\.js/);
  assert.ok(result.checks.some(({ script, status }: any) => script === "test" && status === "passed"));
  // Rien n'est encore écrit dans le dossier, et le résultat diffusé ne transporte pas les diffs.
  assert.match(at("lib/store.js"), /shown: next, saved \}/);
  assert.equal(existsSync(join(root, "test/repro.test.js")), false);
  assert.deepEqual(result.proposal.files.map(({ path, status, decision }: any) => [path, status, decision]), [
    ["lib/store.js", "modified", "pending"], ["lib/unrelated.js", "modified", "pending"], ["test/repro.test.js", "added", "pending"]]);
  assert.equal("diff" in result.proposal.files[0], false);
  const { files } = await (await fetch(`${origin}/api/proposal?id=${result.proposal.id}`)).json() as any;
  assert.match(files[0].diff, /^-  return \{ shown: next, saved \};$/m);
  assert.match(files[0].diff, /^\+  return \{ shown: next, saved: next \};$/m);
  // La modification locale du développeur fait partie du départ, pas du diff.
  assert.match(files[1].diff, /^ export const version = 2;$/m);
});

test("bug : application fichier par fichier, conflit conservé, puis refus du reste", async (t) => {
  const { root, post, run, at } = await start(t);
  const { proposal: { id } } = last(await run("Claude"));
  const apply = async (path: string) => { const response = await post("/api/proposal/apply", { id, path }); return { status: response.status, data: await response.json() as any }; };

  const first = await apply("lib/store.js");
  assert.deepEqual([first.status, first.data.decision], [200, "applied"]);
  assert.match(at("lib/store.js"), /saved: next/);
  assert.equal(at("lib/unrelated.js"), "export const version = 2;\n");
  assert.equal(existsSync(join(root, "test/repro.test.js")), false);

  writeFileSync(join(root, "lib/unrelated.js"), "export const version = 3;\n");
  const clash = await apply("lib/unrelated.js");
  assert.deepEqual([clash.status, clash.data.decision], [409, "conflict"]);
  assert.match(clash.data.message, /Votre version est conservée/);
  assert.equal(at("lib/unrelated.js"), "export const version = 3;\n");

  mkdirSync(join(root, "test"), { recursive: true });
  writeFileSync(join(root, "test/repro.test.js"), "// créé entre-temps\n");
  assert.equal((await apply("test/repro.test.js")).status, 409);
  assert.equal(at("test/repro.test.js"), "// créé entre-temps\n");

  assert.equal((await apply("../ailleurs.js")).status, 400);
  const refused = await (await post("/api/proposal/refuse", { id })).json() as any;
  assert.deepEqual(refused.proposal.files.map(({ decision }: any) => decision), ["applied", "refused", "refused"]);
  assert.equal((await apply("lib/unrelated.js")).status, 409);
});

test("bug : une proposition refusée ne change rien et supprime la copie", async (t) => {
  const { root, calls, post, run, at } = await start(t);
  const status = () => execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
  const before = [at("lib/store.js"), at("lib/unrelated.js"), at("notes.md"), status()];
  const { proposal: { id } } = last(await run("Claude"));
  assert.equal((await post("/api/proposal/refuse", { id })).status, 200);
  assert.deepEqual([at("lib/store.js"), at("lib/unrelated.js"), at("notes.md"), status()], before);
  assert.equal(existsSync(step(calls, "write")[0].root), false);
  const resume = { requestKind: "bugfix", items: [{ id: "E1", type: "feature", text: "x", status: "unmet" }], changedFiles: [], decisions: [], proposalId: id };
  assert.equal((await post("/api/run", { projectId: "1", message: symptom, history: [], mode: "team", allowCodexWrite: false, agents: solo("Claude"), permissions: all, maxCalls: 10, maxCycles: 1, resume })).status, 409);
});

test("bug : un test qui ne reproduit pas est repris une fois, et le test figé ne peut pas être affaibli", async (t) => {
  let attempts = 0;
  const { run, calls } = await start(t, { script(call) {
    if (call.step === "reproduce" && ++attempts === 1) {
      writeFileSync(join(call.root, "test/repro.test.js"), "import test from 'node:test';\ntest('vide', () => {});\n");
      return report([], { test: { file: "test/repro.test.js", expectedFailure: "article perdu" } });
    }
    const reply = agent(call);
    if (call.step === "write") writeFileSync(join(call.root, "test/repro.test.js"), "import test from 'node:test';\ntest('article conservé', () => {});\n");
    return reply;
  } });
  const result = last(await run("Claude"));
  assert.equal(attempts, 2);
  assert.match(step(calls, "reproduce")[1].context.previousProblem, /ne reproduit pas le bug/);
  assert.equal(result.reproduction.after.status, "passed");
  assert.ok(result.limitations.some((text: string) => /rétabli/.test(text)), result.final);
});

test("bug : un correctif sans effet n'est jamais présenté comme prouvé, et le travail reprend dans la même copie", async (t) => {
  let fixed = false;
  const { run, calls } = await start(t, { script(call) {
    if (call.step === "write" && !fixed) { writeFileSync(join(call.root, "lib/unrelated.js"), "// sans effet\n"); return report(["E1"]); }
    return agent(call);
  } });
  const first = last(await run("Claude", { maxCycles: 0 }));
  assert.equal(first.status, "partial");
  assert.equal(first.reproduction.after.status, "failed");
  fixed = true;
  const { items, changedFiles, decisions, proposal } = first;
  const second = last(await run("Claude", { resume: { requestKind: "bugfix", items, changedFiles, decisions, proposalId: proposal.id } }));
  assert.equal(second.proposal.id, proposal.id);
  assert.equal(second.reproduction.after.status, "passed", second.final);
  assert.equal(step(calls, "reproduce").length, 1);
});

test("bug : un agent qui ne peut rien écrire ne produit ni preuve ni proposition", async (t) => {
  const { run } = await start(t, { script(call) {
    if (call.step === "reproduce") return report([], { test: { file: "test/repro.test.js", expectedFailure: "article perdu" } });
    return call.step === "write" ? report(["E1"]) : agent(call);
  } });
  const result = last(await run("Claude"));
  assert.equal(result.status, "partial");
  assert.equal(result.proposal, undefined);
  assert.equal(result.reproduction, undefined);
  assert.match(result.final, /test\/repro\.test\.js » n’existe pas/);
});

test("bug : avec un seul fournisseur, les agents de l'autre lui sont confiés", async (t) => {
  const { run, calls } = await start(t, { available: ["Claude"] });
  const lines = await run("Codex", { agents: [{ ...solo("Codex")[0], name: "Codex", model: "gpt-6-luna" }] });
  assert.equal(last(lines).status, "succeeded");
  assert.ok(calls.every(({ provider }) => provider === "Claude"));
  assert.ok(lines.some(({ type, text }) => type === "progress" && /Claude est le seul fournisseur/.test(text)));
  // Un agent nommé « Codex » et tenu par Claude ne se présente plus comme Codex.
  const called = lines.filter(({ type }) => type === "agent.call");
  assert.ok(called.length && called.every(({ provider, model, agent }) => provider === "Claude" && model === "" && agent.name === "Claude (remplace Codex)"));
});

test("bug : la perte d'un article au rechargement est prouvée dans un vrai navigateur", { skip: !findBrowser() && "Chrome ou Edge est absent" }, async (t) => {
  const { prepareDemo } = await import(new URL("prepare.js", demos).href);
  const { run, at, post } = await start(t, { prepare: prepareDemo, script(call) {
    const { step, root, context } = call;
    if (step === "plan") return plan;
    if (step === "analysis") return context.exploration ? report([]) : { status: "explore", requests: [{ type: "search", query: "saveItems" }] };
    if (step === "reproduce") {
      writeFileSync(join(root, "test/persistence.test.js"), readFileSync(new URL("persistence.test.js", demos)));
      return report([], { test: { file: "test/persistence.test.js", name: "un article ajouté reste visible après le rechargement de la page", expectedFailure: "l’article a disparu après le rechargement" } });
    }
    if (step === "write") {
      const path = join(root, "public/app.js");
      const source = readFileSync(path, "utf8");
      writeFileSync(path, source.replace("  items = nextItems;\n", "").replace("  errorMessage.textContent = saveItems(storage, items)", "  items = nextItems;\n  errorMessage.textContent = saveItems(storage, items)"));
    }
    return report(["E1"]);
  } });
  const result = last(await run("Claude"));
  assert.match(result.reproduction.before.output, /l’article a disparu après le rechargement/);
  assert.equal(result.reproduction.after?.status, "passed", result.final);
  assert.deepEqual(result.proposal.files.map(({ path }: any) => path), ["public/app.js", "test/persistence.test.js"]);
  const styles = at("public/styles.css");
  assert.equal((await post("/api/proposal/apply", { id: result.proposal.id, path: "public/app.js" })).status, 200);
  assert.equal(at("public/styles.css"), styles);
});
});
