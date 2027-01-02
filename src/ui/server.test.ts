import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { isRecord, OrcheflowError } from "../errors.js";
import { createUiServer, readProjects } from "./server.js";

const agent = (id: string, name: string, provider: string, role: string) => ({ id, name, description: "", provider, model: "", instructions: "", role: { name: role, description: "", instructions: role } });
const body = {
  projectId: "1", message: "Crée note.txt", history: [] as object[], mode: "team", maxCalls: 6, maxCycles: 0,
  agents: [agent("a1", "Paul", "Codex", "Product Owner"), agent("a2", "Dora", "Claude", "Développeur")],
};
const write = { write: true, commands: false, install: false };

/** Réponse simulée d'un agent de l'équipe : Paul analyse, Dora réalise. */
function reply(prompt: string, kind = "analysis") {
  if (prompt.includes("Étape : analyse de la demande.")) return JSON.stringify({
    items: [{ id: "E1", type: "feature", text: "Une note" }],
    missions: [{ id: "M1", agentId: "a2", title: "Note", mission: "Écrire la note", kind, items: ["E1"] }],
  });
  const { items = [] } = JSON.parse(prompt.split("\n\nContexte JSON\n\n").at(-1)!) as { items?: { id: string }[] };
  return JSON.stringify({ status: "done", summary: "Fait", result: "Note prête", items: items.map(({ id }) => ({ id, status: "met", evidence: "Preuve" })) });
}
const team = { Codex: async (prompt: string) => reply(prompt), Claude: async (prompt: string) => reply(prompt) };

async function listen(t: TestContext, server: ReturnType<typeof createUiServer>, ...roots: string[]) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    if (server.listening) { server.closeAllConnections(); server.close(); }
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, data: object, from = origin) => fetch(`${origin}${path}`, {
    method: "POST", headers: { "content-type": "application/json", origin: from }, body: JSON.stringify(data),
  });
  return { origin, post, run: (change: object = {}, from?: string) => post("/api/run", { ...body, ...change }, from) };
}
const records = async (response: Response) => (await response.text()).trim().split("\n").map((line) => JSON.parse(line));

test("UI : ne propose que l’équipe du projet, avec le projet et l’historique choisis", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-first-test-"));
  const other = mkdtempSync(join(tmpdir(), "orcheflow-other-test-"));
  const prompts: string[] = [];
  const answer = async (prompt: string) => { prompts.push(prompt); return reply(prompt); };
  const { origin, run } = await listen(t, createUiServer([{ id: "1", name: "Premier", root }, { id: "2", name: "Second", root: other }], (project) => {
    assert.equal(project.root, other);
    return { Codex: answer, Claude: answer };
  }, true), root, other);
  assert.match(await (await fetch(`${origin}/api/projects`)).text(), /Second/);
  const page = await fetch(origin);
  const markup = await page.text();
  for (const id of ["conversation-search", "file-explorer", "open-config", "team-panel", "max-calls", "max-cycles"]) assert.match(markup, new RegExp(`id="${id}"`));
  for (const tab of ["general", "roles", "models"]) assert.match(markup, new RegExp(`data-config-tab="${tab}"`));
  assert.match(markup, /Équipes du projet · orchestration autonome/);
  assert.doesNotMatch(markup, /agent-console/); // Les consoles sont dans le suivi de chaque demande.
  assert.doesNotMatch(markup, /id="strategy"|Dialogue Codex|critique et révision|Produit autonome|allow-codex-write/);
  assert.match(page.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);

  assert.equal((await run({}, "https://example.invalid")).status, 403);
  assert.equal((await run({ projectId: "inconnu" })).status, 400);
  assert.equal(prompts.length, 0);

  const response = await run({ projectId: "2", history: [{ role: "user", text: "Ancien message" }] });
  assert.match(response.headers.get("content-type") ?? "", /ndjson/);
  const lines = await records(response);
  assert.equal(lines.at(-1).result.status, "succeeded");
  assert.match(prompts[0], /Ancien message/);
  assert.ok(prompts.every((prompt) => !prompt.includes(other)));
});

test("UI : les anciens modes sont refusés avant tout appel", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-old-modes-"));
  const { run } = await listen(t, createUiServer([{ id: "1", name: "Projet", root }], () => assert.fail("aucun agent ne démarre")), root);
  for (const mode of ["dialogue", "autonomous-dialogue", "workflow", "autonomous", undefined]) {
    const response = await run({ mode, rounds: 1 });
    assert.equal(response.status, 400, String(mode));
    assert.match(await response.text(), /n’existe plus/);
  }
});

test("UI : diffuse des diagnostics sûrs dans la console d’agent lors d’un timeout", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-console-timeout-"));
  const { run } = await listen(t, createUiServer([{ id: "1", name: "Projet console", root }], () => ({
    async Codex() {
      throw new OrcheflowError("AGENT_TIMEOUT", { provider: "Codex", timeoutMs: 120_000, launcherTermination: "unconfirmed", cause: { stderr: "secret-cli-output" } });
    },
    Claude: team.Claude,
  })), root);
  // Seul participant : aucun autre agent ne peut reprendre l'analyse.
  const lines = await records(await run({ agents: [body.agents[0]] }));
  const failure = lines.find((record) => record.type === "error");
  assert.partialDeepStrictEqual(failure.diagnostic, { code: "AGENT_TIMEOUT", provider: "Codex", timeoutMs: 120_000, launcherTermination: "unconfirmed" });
  assert.doesNotMatch(JSON.stringify(lines), /secret-cli-output/);
});

test("UI : refuse un dossier relatif dans la configuration locale", () => {
  assert.throws(() => readProjects('{"Projet":".."}', process.cwd()), /chemin absolu/);
  assert.equal(readProjects(undefined, process.cwd())[0].id, "1");
});

test("UI : une réponse hors des choix proposés est refusée, puis la bonne réponse reprend le travail", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-question-"));
  const claude: string[] = [];
  const { post, run } = await listen(t, createUiServer([{ id: "1", name: "Projet question", root }], () => ({
    Codex: team.Codex,
    async Claude(prompt) {
      claude.push(prompt);
      return claude.length > 1 ? reply(prompt) : JSON.stringify({ status: "question", question: { text: "Quelle cible ?", kind: "single", options: ["Desktop", "Mobile"], allowOther: true } });
    },
  })), root);
  const reader = (await run()).body!.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  while (!text.includes('"type":"question"') || !text.endsWith("\n")) text += (await reader.read()).value;
  const { question } = JSON.parse(text.split("\n").find((line) => line.includes('"type":"question"'))!);
  const answer = (value: string) => post("/api/answer", { questionId: question.id, answer: { values: [value] } });
  assert.equal((await answer("Unknown")).status, 400);
  assert.equal(claude.length, 1);
  assert.equal((await answer("Mobile")).status, 200);
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) text += chunk.value;
  assert.match(claude[1], /Mobile/);
  assert.match(text, /"type":"question.answered"/);
  assert.match(text, /"type":"result"/);
});

test("UI : conserve un verrou incertain par chemin réel et laisse les autres projets travailler", async (t) => {
  const rootA = mkdtempSync(join(tmpdir(), "orcheflow-lock-a-"));
  const rootB = mkdtempSync(join(tmpdir(), "orcheflow-lock-b-"));
  const projects = [
    { id: "a", name: "Projet A", root: rootA },
    { id: "alias", name: "Alias A", root: join(rootA, "..", basename(rootA)) },
    { id: "b", name: "Projet B", root: rootB },
  ];
  const writes: string[] = [];
  const server = createUiServer(projects, (project, _codex, retainLock) => ({
    Codex: async (prompt) => reply(prompt, "write"),
    async Claude(prompt, _signal, access = "read-only") {
      if (access === "workspace-write") writes.push(project.root === rootB ? "b" : "a");
      if (project.root !== rootB) {
        retainLock();
        throw new OrcheflowError("WORKFLOW_CANCELLED", { provider: "Claude", launcherTermination: "unconfirmed" });
      }
      return reply(prompt);
    },
  }));
  const { run } = await listen(t, server, rootA, rootB);
  const failure = (await records(await run({ projectId: "a", permissions: write }))).find((record) => record.type === "error");
  assert.equal(failure.projectLockRetained, true);
  assert.match(failure.message, /jusqu’au redémarrage/);
  assert.deepEqual(writes, ["a"]);

  const blocked = await run({ projectId: "alias", permissions: write });
  assert.equal(blocked.status, 409);
  assert.match(await blocked.text(), /verrouillé/);
  assert.deepEqual(writes, ["a"]);

  assert.equal((await records(await run({ projectId: "b", permissions: write }))).at(-1).type, "result");
  assert.deepEqual(writes, ["a", "b"]);

  await new Promise<void>((resolve) => server.close(() => resolve()));
  const restarted = await listen(t, createUiServer([projects[1]], () => team));
  const after = await restarted.run({ projectId: "alias", permissions: write });
  assert.equal(after.status, 200);
  await after.text();
});

test("UI : libère le verrou si le processus n’a pas démarré ou si sa fermeture est confirmée", async (t) => {
  for (const launcherTermination of ["not-started", "confirmed"] as const) {
    const root = mkdtempSync(join(tmpdir(), `orcheflow-lock-${launcherTermination}-`));
    let calls = 0;
    const { run } = await listen(t, createUiServer([{ id: "1", name: "Projet simulé", root }], () => ({
      async Codex(prompt) {
        if (++calls === 1) throw new OrcheflowError(launcherTermination === "not-started" ? "PROCESS_FAILED" : "WORKFLOW_CANCELLED", { provider: "Codex", launcherTermination });
        return reply(prompt);
      },
      Claude: team.Claude,
    })), root);
    const first = await run({ permissions: write });
    assert.equal(first.status, 200);
    await first.text();
    const second = await run({ permissions: write });
    assert.equal(second.status, 200);
    assert.equal((await records(second)).at(-1).type, "result");
  }
});

test("UI : le dossier choisi par Windows devient un projet sélectionnable", async (t) => {
  const root = realpathSync(join(process.cwd(), "src"));
  const observed: string[] = [];
  let pickerCalls = 0;
  const server = createUiServer(readProjects(undefined, process.cwd()), (project) => {
    observed.push(project.root);
    return team;
  }, true, async () => ++pickerCalls <= 2 ? root : undefined);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const endpoint = `${origin}/api/projects/pick`;
  assert.equal((await fetch(endpoint, { method: "POST", headers: { origin: "https://example.invalid" } })).status, 403);
  assert.equal((await fetch(endpoint, { method: "POST", headers: { origin }, body: root })).status, 400);
  assert.equal(pickerCalls, 0);

  const first = await (await fetch(endpoint, { method: "POST", headers: { origin } })).json();
  const repeated = await (await fetch(endpoint, { method: "POST", headers: { origin } })).json();
  const cancelled = await (await fetch(endpoint, { method: "POST", headers: { origin } })).json();
  assert.ok(isRecord(first) && isRecord(first.project) && typeof first.project.id === "string");
  assert.equal(first.project.name, "src");
  assert.deepEqual(Object.keys(first.project).sort(), ["id", "name", "root"]);
  assert.deepEqual(repeated, first);
  assert.deepEqual(cancelled, { project: null });
  const config = await (await fetch(`${origin}/api/projects`)).json();
  assert.ok(isRecord(config) && Array.isArray(config.projects));
  assert.equal(config.canPickFolder, true);
  assert.equal(config.projects.length, 2);
  assert.deepEqual(config.projects[1], first.project);

  const run = await fetch(`${origin}/api/run`, {
    method: "POST", headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ ...body, projectId: first.project.id }),
  });
  assert.equal(run.status, 200);
  assert.match(await run.text(), /"type":"result"/);
  assert.deepEqual([...new Set(observed)], [root]);
});

test("UI : l’explorateur reste dans le dossier autorisé et l’orchestrateur démarre dans le sous-dossier choisi", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-explorer-"));
  const outside = mkdtempSync(join(tmpdir(), "orcheflow-outside-"));
  const nested = join(root, "src");
  mkdirSync(nested);
  writeFileSync(join(nested, "app.ts"), "export const app = true;\n");
  mkdirSync(join(root, "node_modules", "next"), { recursive: true });
  writeFileSync(join(root, "node_modules", "next", "index.js"), "");
  // Laissé par l'ancien mode Produit autonome.
  mkdirSync(join(root, ".orcheflow"));
  writeFileSync(join(root, ".orcheflow", "relais.json"), "{}");
  const project = { id: "local", name: "Projet local", root: realpathSync(root) };
  let observedRoot = "";
  const server = createUiServer([project], (selected) => {
    observedRoot = selected.root;
    return team;
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const listing = await (await fetch(`${origin}/api/files?projectId=local&path=`)).json() as { entries: Array<{ name: string }> };
  assert.ok(listing.entries.some((entry: { name: string }) => entry.name === "src"));
  const snapshot = await (await fetch(`${origin}/api/files/snapshot?projectId=local&path=`)).json() as { files: Array<{ path: string }> };
  assert.ok(snapshot.files.some((file) => file.path.endsWith("app.ts")));
  assert.ok(!snapshot.files.some((file) => /node_modules|\.orcheflow/.test(file.path)));
  const restored = await fetch(`${origin}/api/projects/register`, {
    method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ root }),
  });
  assert.equal(((await restored.json()) as { project: { root: string } }).project.root, project.root);
  const escaped = await fetch(`${origin}/api/files?projectId=local&path=${encodeURIComponent("../")}`);
  assert.equal(escaped.status, 403);
  let linkCreated = false;
  try { symlinkSync(outside, join(root, "outside-link"), "junction"); linkCreated = true; }
  catch { /* Junction creation may be blocked by local Windows policy. */ }
  if (linkCreated) {
    const linked = await fetch(`${origin}/api/files?projectId=local&path=outside-link`);
    assert.equal(linked.status, 403);
  }
  const create = (name: string) => fetch(`${origin}/api/folders/create`, {
    method: "POST", headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ projectId: "local", path: "src", name }),
  });
  assert.equal((await create("tests")).status, 201);
  assert.equal((await create("../outside")).status, 400);
  const run = await fetch(`${origin}/api/run`, {
    method: "POST", headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ ...body, projectId: "local", workspacePath: "src" }),
  });
  await run.text();
  assert.equal(observedRoot, realpathSync(nested));
});

test("UI : relance un appel perdu, mais jamais une écriture déjà commencée", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-retry-"));
  let writes = 0;
  let acts = false;
  const { run } = await listen(t, createUiServer([{ id: "1", name: "Relance", root }], (_project, _codex, _claude, onActivity) => ({
    Codex: async (prompt) => reply(prompt, "write"),
    async Claude(prompt, _signal, access = "read-only") {
      if (access !== "workspace-write") return reply(prompt);
      if (acts) onActivity("Claude", { kind: "acting" });
      if (++writes === 1) throw new OrcheflowError("AGENT_TIMEOUT", { provider: "Claude", timeoutMs: 600_000, launcherTermination: "confirmed" });
      return reply(prompt);
    },
  }), false, undefined, [0, 0, 0]), root);
  const recovered = await records(await run({ permissions: write }));
  assert.equal(writes, 2, "une écriture qui n’a rien commencé peut être relancée");
  assert.partialDeepStrictEqual(recovered.find(({ type }) => type === "agent.retry"), { provider: "Claude", retry: 1, maxRetries: 3 });
  assert.match(recovered.find(({ type, kind }) => type === "progress" && kind === "warning").text, /Relance 1 sur 3/);
  acts = true;
  writes = 0;
  const stopped = await records(await run({ permissions: write }));
  assert.equal(writes, 1);
  assert.equal(stopped.some(({ type }) => type === "agent.retry"), false);
});
