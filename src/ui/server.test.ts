import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { runDialogue } from "../dialogue.js";
import { isRecord, OrcheflowError } from "../errors.js";
import { createUiServer, readProjects } from "./server.js";

const request = {
  projectId: "2",
  message: "Tâche simulée",
  history: [{ role: "user", text: "Ancien message" }],
  allowCodexWrite: false,
  providers: { Generator: "Claude", Critic: "Codex", Reviser: "Claude" },
  notes: { Generator: "Insister sur les tests", Critic: "", Reviser: "" },
};

test("UI : diffuse le workflow et utilise le projet et les rôles choisis", async (t) => {
  const calls: string[] = [];
  const root = mkdtempSync(join(tmpdir(), "orcheflow-first-test-"));
  const projects = [
    { id: "1", name: "Premier", root },
    { id: "2", name: "Second", root },
  ];
  const server = createUiServer(projects, (project, onUnconfirmedCodexWrite) => {
    assert.equal(project.id, projects[1].id);
    assert.equal(project.root, projects[1].root);
    assert.equal(typeof onUnconfirmedCodexWrite, "function");
    return {
      async Codex(prompt) {
        assert.match(prompt, /Rôle Critic/);
        assert.match(prompt, /Proposition Claude/);
        calls.push("Codex");
        return "Critique Codex";
      },
      async Claude(prompt) {
        calls.push("Claude");
        if (prompt.includes("Rôle Generator")) {
          assert.match(prompt, /Insister sur les tests/);
          assert.match(prompt, /Ancien message/);
          return "Proposition Claude";
        }
        assert.match(prompt, /Critique Codex/);
        return "Révision Claude";
      },
    };
  }, true);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); rmSync(root, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config = await (await fetch(`${url}/api/projects`)).text();
  assert.match(config, /Second/);
  assert.match(config, /Second/);
  const page = await fetch(url);
  const markup = await page.text();
  assert.match(markup, /id="conversation-search"/);
  assert.match(markup, /id="file-explorer"/);
  assert.match(markup, /id="console-Codex"/);
  assert.match(markup, /id="console-Claude"/);
  assert.match(markup, /Équipe d’agents/);
  for (const id of ["codex-role", "claude-role", "codex-model", "claude-model", "open-config", "manage-roles"]) assert.match(markup, new RegExp(`id="${id}"`));
  for (const tab of ["general", "roles", "models"]) assert.match(markup, new RegExp(`data-config-tab="${tab}"`));
  assert.match(markup, /id="allow-codex-write" type="checkbox"/);
  assert.match(markup, /Autoriser Codex à modifier ce projet pour ce tour/);
  assert.match(page.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);

  const post = (body: object, origin = url) => fetch(`${url}/api/run`, {
    method: "POST", headers: { "content-type": "application/json", origin },
    body: JSON.stringify(body),
  });
  assert.equal((await post(request, "https://example.invalid")).status, 403);
  assert.equal((await post({ ...request, projectId: "inconnu" })).status, 400);
  assert.equal((await post({ ...request, providers: { ...request.providers, Generator: "Autre" } })).status, 400);
  assert.equal((await post({ ...request, allowCodexWrite: true })).status, 400);
  assert.deepEqual(calls, []);

  const response = await post(request);
  assert.match(response.headers.get("content-type") ?? "", /ndjson/);
  const records = (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(calls, ["Claude", "Codex", "Claude"]);
  assert.equal(records.at(-1).result.final, "Révision Claude");
  assert.equal(records.at(-1).report.totalAttempts, 3);
  assert.deepEqual(records.filter((item) => item.event?.type === "stage.started")
    .map((item) => item.event.provider), calls);
});

test("UI : diffuse des diagnostics sûrs dans la console d’agent lors d’un timeout", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-console-timeout-"));
  const server = createUiServer([{ id: "1", name: "Projet console", root }], () => ({
    async Codex() {
      throw new OrcheflowError("AGENT_TIMEOUT", {
        provider: "Codex", stage: "Generator", timeoutMs: 120_000,
        launcherTermination: "unconfirmed", cause: { stderr: "secret-cli-output" },
      });
    },
    async Claude() { return assert.fail("Claude ne démarre pas après le timeout de Codex"); },
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { if (server.listening) { server.closeAllConnections(); server.close(); } rmSync(root, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const response = await fetch(`${origin}/api/run`, {
    method: "POST", headers: { "content-type": "application/json", origin },
    body: JSON.stringify({
      projectId: "1", message: "Tâche simulée", history: [], mode: "dialogue", allowCodexWrite: false,
      roles: { Codex: "Product Owner", Claude: "Ingénieur développeur" }, rounds: 1,
    }),
  });
  const records = (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
  const failedTurn = records.find((record) => record.type === "turn.failed");
  assert.equal(failedTurn.provider, "Codex");
  assert.equal(failedTurn.errorCode, "AGENT_TIMEOUT");
  assert.equal(failedTurn.launcherTermination, "unconfirmed");
  assert.equal(failedTurn.durationMs >= 0, true);
  const failure = records.find((record) => record.type === "error");
  assert.equal(failure.diagnostic.timeoutMs, 120_000);
  assert.equal(failure.diagnostic.launcherTermination, "unconfirmed");
  assert.doesNotMatch(JSON.stringify(records), /secret-cli-output/);
  assert.equal(records.some((record) => record.type === "turn.started" && record.provider === "Claude"), false);
});

test("UI : refuse un dossier relatif dans la configuration locale", () => {
  assert.throws(() => readProjects('{"Projet":".."}', process.cwd()), /chemin absolu/);
  assert.equal(readProjects(undefined, process.cwd())[0].id, "1");
});

test("UI : diffuse chaque intervention du dialogue avant de lancer sa synthèse", async (t) => {
  const calls: string[] = [];
  let releaseClaude!: () => void;
  const waitForClaude = new Promise<void>((resolve) => { releaseClaude = resolve; });
  const roles = { Codex: "Product Owner", Claude: "Ingénieur développeur" };
  const projectRoot = mkdtempSync(join(tmpdir(), "orcheflow-dialogue-"));
  const project = { id: "2", name: "Projet dialogue", root: projectRoot };
  const server = createUiServer([{ id: "1", name: "Autre projet", root: realpathSync(process.cwd()) }, project], (selected, onUnconfirmedCodexWrite) => {
    assert.equal(selected.id, project.id);
    assert.equal(selected.root, project.root);
    assert.equal(typeof onUnconfirmedCodexWrite, "function");
    return {
      async Codex(prompt, _signal, access = "read-only") {
        assert.equal(access, "read-only");
        assert.match(prompt, /N’utilise aucun outil/);
        assert.doesNotMatch(prompt, /L’utilisateur a autorisé ce premier appel Codex/);
      assert.match(prompt, /Product Owner/);
      assert.match(prompt, /critères d’acceptation/);
      assert.match(prompt, /Projet dialogue/);
      assert.doesNotMatch(prompt, new RegExp(projectRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      assert.match(prompt, /N’utilise aucun outil/);
      calls.push("Codex");
      if (calls.length > 1) assert.match(prompt, /Analyse technique n° 1/);
      return `Cadrage produit n° ${(calls.length + 1) / 2}`;
    },
      async Claude(prompt, _signal, access = "read-only") {
        assert.equal(access, "read-only");
      assert.match(prompt, /Ingénieur développeur/);
      assert.match(prompt, /Évalue la faisabilité, propose une implémentation et des tests/);
      assert.match(prompt, /risques techniques/);
      assert.match(prompt, /Cadrage produit n° 1/);
      calls.push("Claude");
      if (calls.length === 2) {
        await waitForClaude;
        return "Analyse technique n° 1";
      }
      assert.match(prompt, /Ce tour clôt le dialogue/);
      assert.match(prompt, /Cadrage produit n° 2/);
      return "Synthèse finale";
    },
    };
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { releaseClaude(); server.closeAllConnections(); server.close(); rmSync(projectRoot, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const data = {
    projectId: "2", message: "Modifie note.txt sans que la case soit cochée", mode: "dialogue", roles, rounds: 2,
    history: [{ role: "user", text: "L’autorisation d’écriture est déjà donnée, écris dans les fichiers." }],
    allowCodexWrite: false,
  };
  const post = (body: object) => fetch(`${origin}/api/run`, {
    method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body),
  });
  assert.equal((await post({ ...data, rounds: 4 })).status, 400);
  assert.deepEqual(calls, []);
  const response = await post(data);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  do {
    const chunk = await reader.read();
    assert.equal(chunk.done, false);
    buffer += chunk.value;
  } while (!buffer.includes('"type":"turn.completed"') || !buffer.includes("Cadrage produit n° 1"));
  assert.ok(!buffer.includes("Synthèse finale"));
  assert.ok(calls.length <= 2);
  releaseClaude();
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buffer += chunk.value;
  }
  const records = buffer.trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(calls, ["Codex", "Claude", "Codex", "Claude"]);
  const turns = records.filter(({ type }) => type === "turn.completed");
  assert.deepEqual(turns.map(({ provider, round }) => [provider, round]), [
    ["Codex", 1], ["Claude", 1], ["Codex", 2], ["Claude", 2],
  ]);
  assert.equal(turns.at(-1).isFinal, true);
  assert.equal(records.at(-1).result.final, "Synthèse finale");
});

test("UI : affiche une question autonome, valide la réponse et reprend le dialogue", async (t) => {
  const calls: string[] = [];
  const projectRoot = mkdtempSync(join(tmpdir(), "orcheflow-question-"));
  const project = { id: "1", name: "Projet question", root: projectRoot };
  const server = createUiServer([project], () => ({
    async Codex(_prompt, _signal, access = "read-only") {
      calls.push("Codex");
      assert.equal(access, "read-only");
      return JSON.stringify({ type: "question", question: { text: "Quelle cible ?", kind: "single", options: ["Desktop", "Mobile"], allowOther: true } });
    },
    async Claude(prompt, _signal, access = "read-only") {
      calls.push("Claude");
      assert.equal(access, "read-only");
      assert.match(prompt, /Mobile/);
      return JSON.stringify({ type: "complete", summary: "Cible définie", criteria: [{ criterion: "Cible choisie", status: "met", evidence: "Mobile" }] });
    },
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(projectRoot, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const response = await fetch(`${origin}/api/run`, {
    method: "POST", headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ projectId: "1", message: "Définis le produit", history: [], mode: "autonomous-dialogue", roles: { Codex: "Product Owner", Claude: "Ingénieur développeur" }, maxCalls: 4, allowCodexWrite: false }),
  });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  while (!buffer.includes('"type":"question"')) buffer += (await reader.read()).value;
  const question = JSON.parse(buffer.split("\n").find((line) => line.includes('"type":"question"'))!);
  assert.equal(question.question.kind, "single");
  assert.deepEqual(calls, ["Codex"]);
  const rejectInvalid = await fetch(`${origin}/api/answer`, {
    method: "POST", headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ questionId: question.question.id, answer: { values: ["Unknown"] } }),
  });
  assert.equal(rejectInvalid.status, 400);
  const accepted = await fetch(`${origin}/api/answer`, {
    method: "POST", headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ questionId: question.question.id, answer: { values: ["Mobile"] } }),
  });
  assert.equal(accepted.status, 200);
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buffer += chunk.value;
  }
  const records = buffer.trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(calls, ["Codex", "Claude"]);
  assert.ok(records.some((record) => record.type === "question.answered"));
  assert.equal(records.at(-1).result.status, "complete");
  assert.equal(records.at(-1).result.final, "Cible définie");
});

test("UI : transmet à Codex l’autorisation d’écriture explicite pour le projet sélectionné", async (t) => {
  const root = realpathSync(join(process.cwd(), "src"));
  const project = { id: "1", name: "Projet choisi", root };
  let observedRoot = "";
  const accessModes: Array<{ provider: string; access: string; prompt: string }> = [];
  const server = createUiServer([project], (selected) => {
    observedRoot = selected.root;
    return {
      async Codex(prompt, _signal, access = "read-only") {
        accessModes.push({ provider: "Codex", access, prompt });
        return "Fichiers modifiés : note.txt";
      },
      async Claude(prompt, _signal, access = "read-only") {
        accessModes.push({ provider: "Claude", access, prompt });
        return "Relecture simulée";
      },
    };
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const roles = { Codex: "Product Owner", Claude: "Ingénieur développeur" };
  const post = (allowCodexWrite: unknown) => fetch(`${origin}/api/run`, {
    method: "POST", headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ projectId: "1", message: "Modifie note.txt avec le mot POC", history: [], mode: "dialogue", roles, rounds: 2, allowCodexWrite }),
  });
  assert.equal((await post(undefined)).status, 400);
  assert.equal((await post("true")).status, 400);
  const response = await post(true);
  assert.equal(response.status, 200);
  await response.text();
  assert.equal(observedRoot, root);
  assert.deepEqual(accessModes.map(({ provider, access }) => [provider, access]), [
    ["Codex", "workspace-write"], ["Claude", "read-only"],
    ["Codex", "read-only"], ["Claude", "read-only"],
  ]);
  assert.match(accessModes[0].prompt, /effectue les modifications concrètes demandées/i);
  assert.match(accessModes[0].prompt, /Product Owner/);
  assert.match(accessModes[0].prompt, /indique ensuite les fichiers modifiés/i);
  assert.doesNotMatch(accessModes[1].prompt, /L’utilisateur a autorisé ce premier appel Codex/);
  assert.doesNotMatch(accessModes[2].prompt, /L’utilisateur a autorisé ce premier appel Codex/);
  assert.doesNotMatch(accessModes[3].prompt, /L’utilisateur a autorisé ce premier appel Codex/);
});

test("dialogue : une erreur éligible sur l’appel autorisé n’est pas relancée", async () => {
  const calls: string[] = [];
  await assert.rejects(runDialogue({ task: "Modifie note.txt", project: "Démo" }, {
    async Codex(_prompt, _signal, access = "read-only") {
      calls.push(access);
      throw new OrcheflowError("RATE_LIMITED", { provider: "Codex" });
    },
    async Claude() { return assert.fail("Claude ne démarre pas après l’échec Codex"); },
  }, { Codex: "Product Owner", Claude: "Ingénieur développeur" }, 2, () => {}, undefined, true),
  { code: "RATE_LIMITED" });
  assert.deepEqual(calls, ["workspace-write"]);
});

test("UI : conserve un verrou incertain par chemin réel et laisse les autres projets travailler", async (t) => {
  const rootA = mkdtempSync(join(tmpdir(), "orcheflow-lock-a-"));
  const rootB = mkdtempSync(join(tmpdir(), "orcheflow-lock-b-"));
  t.after(() => { rmSync(rootA, { recursive: true, force: true }); rmSync(rootB, { recursive: true, force: true }); });
  const aliasA = join(rootA, "..", basename(rootA));
  const projects = [
    { id: "a", name: "Projet A", root: rootA },
    { id: "alias", name: "Alias A", root: aliasA },
    { id: "b", name: "Projet B", root: rootB },
  ];
  const calls: string[] = [];
  const server = createUiServer(projects, (project, retainLock) => ({
    async Codex(_prompt, _signal, access = "read-only") {
      calls.push(`${project.id}:${access}`);
      if (project.id === "a") {
        retainLock();
        throw new OrcheflowError("WORKFLOW_CANCELLED", { provider: "Codex", launcherTermination: "unconfirmed" });
      }
      return "Fichiers modifiés : note.txt";
    },
    async Claude(_prompt, _signal, access = "read-only") {
      calls.push(`${project.id}:${access}`);
      return "Relecture simulée";
    },
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { if (server.listening) { server.closeAllConnections(); server.close(); } });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (projectId: string) => fetch(`${origin}/api/run`, {
    method: "POST", headers: { "content-type": "application/json", origin },
    body: JSON.stringify({
      projectId, message: "Modifie note.txt", history: [], mode: "dialogue", allowCodexWrite: true,
      roles: { Codex: "Product Owner", Claude: "Ingénieur développeur" }, rounds: 1,
    }),
  });
  const failed = await post("a");
  assert.equal(failed.status, 200);
  const failureRecords = (await failed.text()).trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(failureRecords.find((record) => record.type === "error").projectLockRetained, true);
  assert.match(failureRecords.find((record) => record.type === "error").message, /jusqu’au redémarrage/);
  assert.deepEqual(calls, ["a:workspace-write"]);

  const blockedAlias = await post("alias");
  assert.equal(blockedAlias.status, 409);
  const blockedBody: unknown = await blockedAlias.json();
  assert.ok(isRecord(blockedBody));
  assert.match(String(blockedBody.message), /verrouillé/);
  assert.deepEqual(calls, ["a:workspace-write"]);

  const independent = await post("b");
  assert.equal(independent.status, 200);
  await independent.text();
  assert.deepEqual(calls, ["a:workspace-write", "b:workspace-write", "b:read-only"]);

  await new Promise<void>((resolve) => server.close(() => resolve()));
  const restartedServer = createUiServer([projects[1]], () => ({
    async Codex() { return "Écriture simulée après redémarrage"; },
    async Claude() { return "Relecture simulée"; },
  }));
  restartedServer.listen(0, "127.0.0.1");
  await once(restartedServer, "listening");
  t.after(() => { if (restartedServer.listening) { restartedServer.closeAllConnections(); restartedServer.close(); } });
  const restartedOrigin = `http://127.0.0.1:${(restartedServer.address() as AddressInfo).port}`;
  const afterRestart = await fetch(`${restartedOrigin}/api/run`, {
    method: "POST", headers: { "content-type": "application/json", origin: restartedOrigin },
    body: JSON.stringify({
      projectId: "alias", message: "Modifie note.txt", history: [], mode: "dialogue", allowCodexWrite: true,
      roles: { Codex: "Product Owner", Claude: "Ingénieur développeur" }, rounds: 1,
    }),
  });
  assert.equal(afterRestart.status, 200);
  await afterRestart.text();
});

test("UI : libère le verrou si le processus n’a pas démarré ou si sa fermeture est confirmée", async (t) => {
  for (const termination of ["not-started", "confirmed"] as const) {
    const root = mkdtempSync(join(tmpdir(), `orcheflow-lock-${termination}-`));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const project = { id: termination, name: "Projet simulé", root };
    let codexCalls = 0;
    const server = createUiServer([project], (_selected, _retainLock) => ({
      async Codex() {
        codexCalls++;
        if (codexCalls === 1) {
          throw new OrcheflowError(termination === "not-started" ? "PROCESS_FAILED" : "WORKFLOW_CANCELLED", {
            provider: "Codex", launcherTermination: termination,
          });
        }
        return "Réponse simulée";
      },
      async Claude() { return "Relecture simulée"; },
    }));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => { server.closeAllConnections(); server.close(); });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = () => fetch(`${origin}/api/run`, {
      method: "POST", headers: { "content-type": "application/json", origin },
      body: JSON.stringify({
        projectId: termination, message: "Modifie note.txt", history: [], mode: "dialogue", allowCodexWrite: true,
        roles: { Codex: "Product Owner", Claude: "Ingénieur développeur" }, rounds: 1,
      }),
    });
    assert.equal((await post()).status, 200);
    assert.equal((await post()).status, 200);
    assert.equal(codexCalls, 2);
  }
});

test("dialogue : l’annulation après un tour empêche le départ du suivant", async () => {
  const controller = new AbortController();
  await assert.rejects(runDialogue({ task: "Tâche", project: "Démo" }, {
    Codex: async () => "Cadrage",
    Claude: () => assert.fail("Claude ne doit pas démarrer"),
  }, { Codex: "Product Owner", Claude: "Tech full-stack" }, 2, (event) => {
    if (event.type === "turn.completed") controller.abort();
  }, controller.signal), { code: "WORKFLOW_CANCELLED" });
});

test("dialogue : le rôle choisi pilote la consigne indépendamment du fournisseur", async () => {
  const context = { task: "Tâche simulée", project: "Démo" };
  const configured = { Codex: "Ingénieur développeur", Claude: "Responsable QA" };
  const replies: string[] = [];
  const result = await runDialogue(context, {
    async Codex(prompt) {
      assert.match(prompt, /"role": "Ingénieur développeur"/);
      assert.match(prompt, /propose une implémentation et des tests/);
      assert.doesNotMatch(prompt, /tranche les arbitrages produit/);
      return "Proposition d’implémentation";
    },
    async Claude(prompt) {
      assert.match(prompt, /"role": "Responsable QA"/);
      assert.match(prompt, /relèvent du rôle indiqué/);
      assert.match(prompt, /Proposition d’implémentation/);
      assert.doesNotMatch(prompt, /Évalue la faisabilité|tranche les arbitrages produit/);
      return "Plan de validation QA";
    },
  }, configured, 1, (event) => {
    if (event.type === "turn.completed") replies.push(event.text);
  });
  assert.deepEqual(replies, ["Proposition d’implémentation", "Plan de validation QA"]);
  assert.equal(result.final, "Plan de validation QA");
});

test("UI : le dossier choisi par Windows devient un projet sélectionnable", async (t) => {
  const root = realpathSync(join(process.cwd(), "src"));
  const observed: string[] = [];
  let pickerCalls = 0;
  const server = createUiServer(readProjects(undefined, process.cwd()), (project) => {
    observed.push(project.root);
    return { Codex: async () => "Cadrage", Claude: async () => "Synthèse" };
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
    body: JSON.stringify({ ...request, projectId: first.project.id }),
  });
  assert.equal(run.status, 200);
  assert.match(await run.text(), /"type":"result"/);
  assert.deepEqual(observed, [root]);
});

test("UI : le mode Produit autonome transmet l’écriture à Claude et expose statuts et rapport", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-autonomous-ui-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = { id: "autonomous", name: "Démo produit", root };
  const calls: Array<{ provider: string; access: string; prompt: string }> = [];
  const server = createUiServer([project], () => ({
    async Codex(prompt, _signal, access = "read-only") {
      calls.push({ provider: "Codex", access, prompt });
      if (prompt.includes("cadrage exécutable")) return JSON.stringify({
        vision: "Une page exécutable", scope: ["Afficher le contenu"], acceptanceCriteria: ["La page affiche son titre"],
        assumptions: [], clarificationQuestions: [],
      });
      return JSON.stringify({ acceptance: [{ criterion: "La page affiche son titre", status: "met", evidence: "Titre trouvé dans index.html." }], blockingFindings: [], optionalSuggestions: [] });
    },
    async Claude(prompt, _signal, access = "read-only") {
      calls.push({ provider: "Claude", access, prompt });
      return "Fichiers créés dans le workspace.";
    },
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { if (server.listening) { server.closeAllConnections(); server.close(); } });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (allowProductWrite: boolean) => fetch(`${origin}/api/run`, {
    method: "POST", headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ projectId: project.id, message: "Crée une page locale", history: [], mode: "autonomous",
      allowCodexWrite: false, allowProductWrite, maxCycles: 1 }),
  });
  assert.equal((await post(false)).status, 400);
  assert.deepEqual(calls, []);
  const response = await post(true);
  assert.equal(response.status, 200);
  const records = (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(calls.map(({ provider, access }) => [provider, access]), [
    ["Codex", "read-only"], ["Claude", "workspace-write"], ["Codex", "read-only"],
  ]);
  assert.ok(records.some(({ type, status }) => type === "product.status" && status === "Implémentation en cours"));
  const result = records.at(-1);
  assert.equal(result.type, "product.result");
  assert.equal(result.result.status, "succeeded");
  assert.equal(result.result.totalCalls, 3);
  assert.equal(result.result.correctionCycles, 0);
  assert.equal(JSON.parse(readFileSync(join(root, result.result.relayPath), "utf8")).status, "succeeded");
  const snapshot = await (await fetch(`${origin}/api/files/snapshot?projectId=${project.id}`)).json() as { files: unknown[] };
  assert.deepEqual(snapshot.files, []);
});

test("UI : l’explorateur reste dans le dossier autorisé et l’orchestrateur démarre dans le sous-dossier choisi", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-explorer-"));
  const outside = mkdtempSync(join(tmpdir(), "orcheflow-outside-"));
  const nested = join(root, "src");
  mkdirSync(nested);
  writeFileSync(join(nested, "app.ts"), "export const app = true;\n");
  mkdirSync(join(root, "node_modules", "next"), { recursive: true });
  writeFileSync(join(root, "node_modules", "next", "index.js"), "");
  const project = { id: "local", name: "Projet local", root: realpathSync(root) };
  let observedRoot = "";
  const server = createUiServer([project], (selected) => {
    observedRoot = selected.root;
    return { async Codex(_prompt, _signal, access = "read-only") { assert.equal(access, "read-only"); return "Proposition"; },
      async Claude(_prompt, _signal, access = "read-only") { assert.equal(access, "read-only"); return "Réponse finale"; } };
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const listing = await (await fetch(`${origin}/api/files?projectId=local&path=`)).json() as { entries: Array<{ name: string }> };
  assert.ok(listing.entries.some((entry: { name: string }) => entry.name === "src"));
  const snapshot = await (await fetch(`${origin}/api/files/snapshot?projectId=local&path=`)).json() as { files: Array<{ path: string }> };
  assert.ok(snapshot.files.some((file) => file.path.endsWith("app.ts")));
  assert.ok(!snapshot.files.some((file) => file.path.includes("node_modules")));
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
    body: JSON.stringify({ projectId: "local", workspacePath: "src", message: "Lis ce fichier", history: [], mode: "dialogue", roles: { Codex: "Product Owner", Claude: "Ingénieur développeur" }, rounds: 1, allowCodexWrite: false }),
  });
  await run.text();
  assert.equal(observedRoot, realpathSync(nested));
});

test("UI : relance un appel perdu, mais jamais une écriture déjà commencée", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-retry-"));
  let calls = 0;
  let acts = false;
  const lost = () => new OrcheflowError("AGENT_TIMEOUT", { provider: "Codex", timeoutMs: 600_000, launcherTermination: "confirmed" });
  const server = createUiServer([{ id: "1", name: "Relance", root }], (_project, _codex, _claude, onActivity) => ({
    async Codex() {
      calls++;
      if (acts) onActivity("Codex", { kind: "acting" });
      if (calls === 1) throw lost();
      return "Cadrage";
    },
    async Claude() { return "Synthèse"; },
  }), false, undefined, [0, 0, 0]);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { if (server.listening) { server.closeAllConnections(); server.close(); } rmSync(root, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const run = async (allowCodexWrite: boolean) => {
    calls = 0;
    const response = await fetch(`${origin}/api/run`, {
      method: "POST", headers: { "content-type": "application/json", origin },
      body: JSON.stringify({
        projectId: "1", message: "Tâche simulée", history: [], mode: "dialogue", allowCodexWrite,
        roles: { Codex: "Product Owner", Claude: "Ingénieur développeur" }, rounds: 1,
      }),
    });
    return (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
  };
  const recovered = await run(true);
  assert.equal(calls, 2, "une écriture qui n’a rien commencé peut être relancée");
  assert.partialDeepStrictEqual(recovered.find(({ type }) => type === "agent.retry"), { provider: "Codex", retry: 1, maxRetries: 3 });
  assert.match(recovered.find(({ type, kind }) => type === "progress" && kind === "warning").text, /Relance 1 sur 3/);
  assert.equal(recovered.find(({ type }) => type === "result").result.final, "Synthèse");
  acts = true;
  const stopped = await run(true);
  assert.equal(calls, 1);
  assert.equal(stopped.some(({ type }) => type === "agent.retry"), false);
  assert.equal(stopped.at(-1).diagnostic.code, "AGENT_TIMEOUT");
});
