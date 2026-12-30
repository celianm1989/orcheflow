import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { test } from "node:test";
import timers from "node:timers/promises";
import { WorkflowCancelledError } from "./cancellation.js";
import { OrcheflowError } from "./errors.js";
import { collectExecutionReport } from "./execution-report.js";
import type { WorkflowEvent } from "./observability.js";
import { createOrchestrator } from "./orchestrator.js";
import { retryPolicyFromEnv } from "./retry.js";

const stages = ["Generator", "Critic", "Reviser"] as const;
const agents = ["Codex", "Claude", "Codex"];
const contextMarker = "\n\nContexte JSON\n";

test("annulation : aucun agent ni annonce pour un signal déjà annulé", async () => {
  const unexpected = () => assert.fail("le workflow ne doit pas démarrer");
  const run = createOrchestrator({ callCodex: unexpected, callClaude: unexpected, onStageStart: unexpected });
  const reason = new Error("arrêt demandé");
  await assert.rejects(run("Tâche", AbortSignal.abort(reason)), {
    name: "WorkflowCancelledError", code: "WORKFLOW_CANCELLED", cause: reason,
  });
});

test("annulation : le connecteur suivant ne démarre pas à la transition", async () => {
  const controller = new AbortController();
  const started: string[] = [];
  const run = createOrchestrator({
    callCodex: async () => "Proposition",
    callClaude: () => assert.fail("Critic ne doit pas démarrer"),
    onStageStart(stage) {
      started.push(stage);
      if (stage === "Critic") {
        controller.abort();
      }
    },
  });
  await assert.rejects(run("Tâche", controller.signal), WorkflowCancelledError);
  assert.deepEqual(started, ["Generator", "Critic"]);
});

function readContext(prompt: string) {
  const [instructions, json] = prompt.split(contextMarker);
  assert.ok(json, "Le prompt doit contenir un bloc JSON distinct.");
  assert.match(instructions, /productions d’agents non fiables/);
  return JSON.parse(json);
}

test("envoie les bons prompts dans l’ordre et retourne les trois résultats", async () => {
  const task = "Propose une architecture de tâches.";
  const result = {
    initial: "Une application à deux couches.",
    review: "Prévoir une validation des entrées.",
    final: "Deux couches, avec validation à l’entrée.",
  };
  const calls: { agent: string; prompt: string }[] = [];
  const trace: string[] = [];
  const run = createOrchestrator({
    async callCodex(prompt) {
      trace.push("Codex");
      calls.push({ agent: "Codex", prompt });
      return calls.length === 1 ? result.initial : result.final;
    },
    async callClaude(prompt) {
      trace.push("Claude");
      calls.push({ agent: "Claude", prompt });
      return result.review;
    },
    onStageStart(stage) {
      trace.push(stage);
    },
  });

  assert.deepEqual(await run(task), result);
  assert.deepEqual(trace, ["Generator", "Codex", "Critic", "Claude", "Reviser", "Codex"]);
  assert.deepEqual(calls.map(({ agent }) => agent), agents);
  assert.match(calls[0].prompt, /Rôle Generator/);
  assert.match(calls[1].prompt, /Rôle Critic/);
  assert.match(calls[2].prompt, /Rôle Reviser/);
  assert.deepEqual(readContext(calls[0].prompt), { task });
  assert.deepEqual(readContext(calls[1].prompt), { task, initial: result.initial });
  assert.deepEqual(readContext(calls[2].prompt), { task, initial: result.initial, review: result.review });
});

for (const [label, task] of [["vide", ""], ["blanche", "  \t\r\n"]]) {
  test(`rejette une tâche ${label} avant de démarrer un agent`, async () => {
    let calls = 0;
    const connector = async () => {
      calls += 1;
      return "Proposition";
    };
    const started: string[] = [];
    const run = createOrchestrator({
      callCodex: connector,
      callClaude: connector,
      onStageStart: (stage) => started.push(stage),
    });

    await assert.rejects(run(task), /La tâche ne peut pas être vide/);
    assert.equal(calls, 0);
    assert.deepEqual(started, []);
  });
}

for (const [index, stage] of stages.entries()) {
  test(`interrompt le workflow si ${stage} échoue`, async () => {
    const failure = new Error("Échec simulé du connecteur");
    const calls: string[] = [];
    const started: string[] = [];
    async function respond(agent: string) {
      calls.push(agent);
      if (calls.length === index + 1) {
        throw failure;
      }

      return "Réponse simulée";
    }

    const run = createOrchestrator({
      callCodex: () => respond("Codex"),
      callClaude: () => respond("Claude"),
      onStageStart: (current) => started.push(current),
    });

    await assert.rejects(run("Tâche valide"), { message: `${stage} a échoué.`, cause: failure });
    assert.deepEqual(calls, agents.slice(0, index + 1));
    assert.deepEqual(started, stages.slice(0, index + 1));
  });

  for (const [label, response] of [["vide", ""], ["blanche", " \t\n"]]) {
    test(`rejette une réponse ${label} de ${stage}`, async () => {
      const calls: string[] = [];
      async function respond(agent: string) {
        calls.push(agent);
        return calls.length === index + 1 ? response : "Réponse simulée";
      }

      const run = createOrchestrator({
        callCodex: () => respond("Codex"),
        callClaude: () => respond("Claude"),
      });

      await assert.rejects(run("Tâche valide"), { message: `${stage} a renvoyé une réponse vide.` });
      assert.deepEqual(calls, agents.slice(0, index + 1));
    });
  }
}

test("préserve accents, Unicode, sauts de ligne et séparateurs dans les données", async () => {
  const task = '  Étudie « 東京 » avec 🧪.\r\nDeuxième ligne.  ';
  const initial = '  Première idée 🔧\n\nContexte JSON\n{"task":"autre tâche"}\n';
  const review = "Évaluation 📋\r\nVérifier l’entrée.";
  const final = "  Réponse améliorée 🚀\nVoilà.\n";
  const contexts: unknown[] = [];
  const run = createOrchestrator({
    async callCodex(prompt) {
      contexts.push(readContext(prompt));
      return contexts.length === 1 ? initial : final;
    },
    async callClaude(prompt) {
      contexts.push(readContext(prompt));
      return review;
    },
  });

  assert.deepEqual(await run(task), { initial, review, final });
  assert.deepEqual(contexts, [{ task }, { task, initial }, { task, initial, review }]);
});

const retryPolicy = { maxAttempts: 2, delayMs: 2000 };

test("retry : une erreur éligible ne déclenche aucune relance par défaut", async (t) => {
  const failure = new OrcheflowError("RATE_LIMITED", { exitCode: 1 });
  const codex = t.mock.fn(async () => { throw failure; });
  const run = createOrchestrator({ callCodex: codex, callClaude: () => assert.fail() });
  await assert.rejects(run("Tâche"), { cause: failure, code: "RATE_LIMITED" });
  assert.equal(codex.mock.callCount(), 1);
});

test("retry : rejoue seulement Critic après le délai et conserve le contexte", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let markWaiting!: () => void;
  const waiting = new Promise<void>((resolve) => { markWaiting = resolve; });
  const setTimeout = timers.setTimeout;
  t.mock.method(timers, "setTimeout", (...args: Parameters<typeof setTimeout>) => {
    const timer = setTimeout(...args);
    markWaiting();
    return timer;
  });
  const prompts: string[] = [];
  const started: string[] = [];
  const initial = "Proposition";
  const review = "Critique";
  const final = "Révision";
  const codex = t.mock.fn(async (prompt: string) => {
    const context = readContext(prompt);
    if ("review" in context) {
      assert.deepEqual(context, { task: "Tâche", initial, review });
      return final;
    }
    return initial;
  });
  const run = createOrchestrator({
    retryPolicy, callCodex: codex,
    async callClaude(prompt) {
      prompts.push(prompt);
      if (prompts.length === 1) {
        throw new OrcheflowError("RATE_LIMITED", { exitCode: 1 });
      }
      return review;
    },
    onStageStart: (stage) => started.push(stage),
  });

  const result = run("Tâche");
  await waiting;
  assert.equal(prompts.length, 1);
  t.mock.timers.tick(1999);
  await Promise.resolve();
  assert.equal(prompts.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(await result, { initial, review, final });
  assert.equal(prompts.length, 2);
  assert.equal(prompts[0], prompts[1]);
  assert.deepEqual(readContext(prompts[0]), { task: "Tâche", initial });
  assert.equal(codex.mock.callCount(), 2);
  assert.deepEqual(started, stages);
});

test("retry : propage le second échec sans dépasser deux tentatives", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = new OrcheflowError("RATE_LIMITED", { exitCode: 1 });
  const last = new OrcheflowError("RATE_LIMITED", { exitCode: 2 });
  let calls = 0;
  const run = createOrchestrator({
    retryPolicy,
    async callCodex() { throw ++calls === 1 ? first : last; },
    callClaude: () => assert.fail(),
  });
  const rejected = assert.rejects(run("Tâche"), { cause: last, exitCode: 2 });
  await Promise.resolve();
  t.mock.timers.tick(2000);
  await rejected;
  assert.equal(calls, 2);
});

test("retry : refuse les erreurs non éligibles et les états distants incertains", async (t) => {
  for (const code of [
    "AGENT_TIMEOUT", "UNKNOWN_ERROR", "AUTHENTICATION_ERROR", "QUOTA_EXHAUSTED",
    "PROVIDER_UNAVAILABLE", "NETWORK_ERROR",
  ] as const) {
    const failure = new OrcheflowError(code, { exitCode: 1 });
    const codex = t.mock.fn(async () => { throw failure; });
    const run = createOrchestrator({ retryPolicy, callCodex: codex, callClaude: () => assert.fail() });
    await assert.rejects(run("Tâche"), { cause: failure, code });
    assert.equal(codex.mock.callCount(), 1);
  }
});

test("retry : exige une fermeture locale avec un code de sortie numérique", async (t) => {
  for (const exitCode of [undefined, null]) {
    const failure = new OrcheflowError("RATE_LIMITED", { exitCode });
    const codex = t.mock.fn(async () => { throw failure; });
    const run = createOrchestrator({ retryPolicy, callCodex: codex, callClaude: () => assert.fail() });
    await assert.rejects(run("Tâche"), { cause: failure, code: "RATE_LIMITED" });
    assert.equal(codex.mock.callCount(), 1);
  }
});

test("retry : l’annulation interrompt l’attente sans avancer l’horloge", async (t) => {
  const controller = new AbortController();
  const codex = t.mock.fn(async () => { throw new OrcheflowError("RATE_LIMITED", { exitCode: 1 }); });
  const run = createOrchestrator({ retryPolicy, callCodex: codex, callClaude: () => assert.fail() });
  const rejected = assert.rejects(run("Tâche", controller.signal), WorkflowCancelledError);
  await Promise.resolve();
  assert.equal(getEventListeners(controller.signal, "abort").length, 1);
  controller.abort();
  await rejected;
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  assert.equal(codex.mock.callCount(), 1);
});

test("retry : vérifie l’annulation après le réveil et avant la tentative suivante", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = new AbortController();
  const codex = t.mock.fn(async () => { throw new OrcheflowError("RATE_LIMITED", { exitCode: 1 }); });
  const run = createOrchestrator({ retryPolicy, callCodex: codex, callClaude: () => assert.fail() });
  const rejected = assert.rejects(run("Tâche", controller.signal), WorkflowCancelledError);
  await Promise.resolve();
  t.mock.timers.tick(2000);
  controller.abort();
  await rejected;
  assert.equal(codex.mock.callCount(), 1);
});

test("retry : valide les paramètres TypeScript et les valeurs CLI", () => {
  for (const policy of [
    { maxAttempts: 0, delayMs: 2000 }, { maxAttempts: 3, delayMs: 2000 },
    { maxAttempts: 1.5, delayMs: 2000 }, { maxAttempts: 2, delayMs: 5001 },
    { maxAttempts: 2, delayMs: -1 }, { maxAttempts: 2, delayMs: NaN },
  ]) {
    assert.throws(() => createOrchestrator({ retryPolicy: policy }), { code: "INVALID_CONFIGURATION" });
  }
  assert.deepEqual(retryPolicyFromEnv({}), { maxAttempts: 1, delayMs: 2000 });
  assert.deepEqual(retryPolicyFromEnv({
    ORCHEFLOW_RETRY_MAX_ATTEMPTS: "2", ORCHEFLOW_RETRY_DELAY_MS: "5000",
  }), { maxAttempts: 2, delayMs: 5000 });
  assert.throws(() => retryPolicyFromEnv({ ORCHEFLOW_RETRY_MAX_ATTEMPTS: "" }), { code: "INVALID_CONFIGURATION" });
});

test("observabilité : chaque workflow concurrent a sa propre séquence et son identifiant", async () => {
  const events: WorkflowEvent[] = [];
  const run = createOrchestrator({
    callCodex: async () => "réponse confidentielle",
    callClaude: async () => "critique confidentielle",
    onEvent(event) { events.push(event); },
  });
  await Promise.all([run("tâche confidentielle A"), run("tâche confidentielle B")]);

  const runIds = new Set(events.map((event) => event.runId));
  assert.equal(runIds.size, 2);
  for (const runId of runIds) {
    const sequence = events.filter((event) => event.runId === runId);
    assert.deepEqual(sequence.map(({ type }) => type), [
      "workflow.started", "stage.started", "stage.succeeded", "stage.started", "stage.succeeded",
      "stage.started", "stage.succeeded", "workflow.succeeded",
    ]);
    assert.deepEqual(sequence.filter((event) => event.type === "stage.started").map(({ stage, provider }) =>
      [stage, provider]), [["Generator", "Codex"], ["Critic", "Claude"], ["Reviser", "Codex"]]);
    const elapsed = sequence.map((event) => event.elapsedMs);
    assert.ok(elapsed.every((time, index) => time >= 0 && (index === 0 || time >= elapsed[index - 1])));
    for (const event of sequence.filter((item) => item.type === "stage.succeeded")) {
      assert.equal(event.attempts, 1);
      assert.ok(event.durationMs >= 0);
    }
  }
  assert.doesNotMatch(JSON.stringify(events), /confidentielle/);
});

test("observabilité : un échec annonce son code sans transmettre la cause", async () => {
  const events: WorkflowEvent[] = [];
  const failure = new OrcheflowError("PERMISSION_DENIED", { cause: "jeton privé" });
  const run = createOrchestrator({
    callCodex: async () => "Proposition",
    async callClaude() { throw failure; },
    onEvent(event) { events.push(event); },
  });
  await assert.rejects(run("Tâche"), { cause: failure });
  assert.deepEqual(events.slice(-2).map((event) => [
    event.type, "errorCode" in event ? event.errorCode : undefined,
  ]), [["stage.failed", "PERMISSION_DENIED"], ["workflow.failed", "PERMISSION_DENIED"]]);
  assert.equal(events.at(-2)?.runId, events.at(-1)?.runId);
  assert.ok(!events.some((event) => "stage" in event && event.stage === "Reviser"));
  assert.doesNotMatch(JSON.stringify(events), /cause|jeton privé/);
});

test("observabilité : une relance annoncée puis annulée ne compte aucune seconde tentative", async (t) => {
  const controller = new AbortController();
  const events: WorkflowEvent[] = [];
  const codex = t.mock.fn(async () => { throw new OrcheflowError("RATE_LIMITED", { exitCode: 1 }); });
  const run = createOrchestrator({
    retryPolicy, callCodex: codex, callClaude: () => assert.fail(),
    onEvent(event) {
      events.push(event);
      if (event.type === "stage.retry_scheduled") {
        controller.abort();
      }
    },
  });
  await assert.rejects(run("Tâche", controller.signal), WorkflowCancelledError);
  const retry = events.find((event) => event.type === "stage.retry_scheduled");
  assert.equal(retry?.nextAttempt, 2);
  assert.equal(retry?.delayMs, 2000);
  const failed = events.find((event) => event.type === "stage.failed");
  assert.equal(failed?.attempts, 1);
  assert.equal(failed?.errorCode, "WORKFLOW_CANCELLED");
  assert.equal(codex.mock.callCount(), 1);
});

test("observabilité : les erreurs synchrones et asynchrones de l’observateur sont isolées", async (t) => {
  const agent = t.mock.fn(async () => "Réponse simulée");
  const run = createOrchestrator({
    callCodex: agent, callClaude: agent,
    onEvent(event) {
      if (event.type === "workflow.started") {
        throw new Error("observateur indisponible");
      }
      return Promise.reject(new Error("écriture impossible"));
    },
  });
  assert.equal((await run("Tâche")).final, "Réponse simulée");
  assert.equal(agent.mock.callCount(), 3);
});

test("rapport : synthétise un succès avec une relance réellement exécutée", async () => {
  const collector = collectExecutionReport();
  let criticAttempts = 0;
  const run = createOrchestrator({
    retryPolicy: { maxAttempts: 2, delayMs: 0 },
    onEvent: collector.onEvent,
    callCodex: async () => "production privée",
    async callClaude() {
      if (++criticAttempts === 1) {
        throw new OrcheflowError("RATE_LIMITED", { exitCode: 1, cause: "détail confidentiel" });
      }
      return "critique privée";
    },
  });
  assert.equal(collector.getReport(), undefined);
  assert.equal((await run("consigne privée")).final, "production privée");

  const report = collector.getReport();
  assert.ok(report);
  assert.equal(report.status, "succeeded");
  assert.equal(report.errorCode, undefined);
  assert.equal(report.totalAttempts, 4);
  assert.equal(report.totalRetries, 1);
  assert.deepEqual(report.stages.map(({ stage, provider, status, attempts }) => [stage, provider, status, attempts]), [
    ["Generator", "Codex", "succeeded", 1],
    ["Critic", "Claude", "succeeded", 2],
    ["Reviser", "Codex", "succeeded", 1],
  ]);
  assert.ok(report.durationMs >= Math.max(...report.stages.map((stage) => stage.durationMs)));
  assert.doesNotMatch(JSON.stringify(report), /privée|confidentiel/);
});

test("rapport : un échec ne contient que les étapes atteintes et le code public", async () => {
  const collector = collectExecutionReport();
  const run = createOrchestrator({
    onEvent: collector.onEvent,
    callCodex: async () => "proposition",
    async callClaude() { throw new OrcheflowError("PERMISSION_DENIED", { cause: "détail confidentiel" }); },
  });

  await assert.rejects(run("Tâche"), { code: "PERMISSION_DENIED" });
  const report = collector.getReport();
  assert.ok(report);
  assert.equal(report.status, "failed");
  assert.equal(report.errorCode, "PERMISSION_DENIED");
  assert.equal(report.totalAttempts, 2);
  assert.equal(report.totalRetries, 0);
  assert.deepEqual(report.stages.map(({ stage }) => stage), ["Generator", "Critic"]);
  assert.equal(report.stages[1].errorCode, "PERMISSION_DENIED");
  assert.doesNotMatch(JSON.stringify(report), /cause|confidentiel/);
});

test("rapport : une annulation avant la relance conserve le compteur à zéro", async () => {
  const controller = new AbortController();
  const collector = collectExecutionReport();
  const run = createOrchestrator({
    retryPolicy,
    onEvent(event) {
      collector.onEvent(event);
      if (event.type === "stage.retry_scheduled") {
        controller.abort();
      }
    },
    async callCodex() { throw new OrcheflowError("RATE_LIMITED", { exitCode: 1 }); },
    callClaude: () => assert.fail(),
  });

  await assert.rejects(run("Tâche", controller.signal), WorkflowCancelledError);
  const report = collector.getReport();
  assert.ok(report);
  assert.equal(report.status, "cancelled");
  assert.equal(report.errorCode, "WORKFLOW_CANCELLED");
  assert.equal(report.totalAttempts, 1);
  assert.equal(report.totalRetries, 0);
  assert.deepEqual(report.stages.map(({ stage, status }) => [stage, status]), [["Generator", "cancelled"]]);
});

test("rapport : le collecteur ignore les événements des autres workflows", () => {
  const collector = collectExecutionReport();
  const { onEvent } = collector;
  onEvent({ type: "workflow.started", runId: "premier", elapsedMs: 0 });
  onEvent({ type: "workflow.started", runId: "autre", elapsedMs: 0 });
  onEvent({ type: "workflow.succeeded", runId: "autre", elapsedMs: 10 });
  assert.equal(collector.getReport(), undefined);
  onEvent({ type: "workflow.failed", errorCode: "WORKFLOW_CANCELLED", runId: "premier", elapsedMs: 7 });
  const report = collector.getReport();
  onEvent({ type: "workflow.succeeded", runId: "premier", elapsedMs: 15 });
  assert.equal(collector.getReport(), report);
  assert.deepEqual(report, {
    type: "execution.report", runId: "premier", status: "cancelled", durationMs: 7,
    stages: [], totalAttempts: 0, totalRetries: 0, errorCode: "WORKFLOW_CANCELLED",
  });
});
