import assert from "node:assert/strict";
import test from "node:test";
import { connectionRetryDelaysMs, retryLostCalls, type AgentRetry } from "./connection-retry.js";
import { AgentTimeoutError } from "./connectors/run-cli.js";
import { OrcheflowError } from "./errors.js";

const timeout = () => new AgentTimeoutError("Codex", 600_000, "confirmed");

test("relance : attend 30 s, 1 min puis 1 min 30 avant d’abandonner", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const retries: AgentRetry[] = [];
  let calls = 0;
  const outcome = assert.rejects(retryLostCalls("Codex", async () => { calls++; throw timeout(); }, () => false,
    connectionRetryDelaysMs, (retry) => retries.push(retry)), { code: "AGENT_TIMEOUT" });
  for (const [index, delay] of [30_000, 60_000, 90_000].entries()) {
    await new Promise(setImmediate);
    assert.equal(retries.at(-1)?.delayMs, delay);
    t.mock.timers.tick(delay - 1);
    await new Promise(setImmediate);
    assert.equal(calls, index + 1);
    t.mock.timers.tick(1);
  }
  await outcome;
  assert.equal(calls, 4);
  assert.deepEqual(retries.map(({ retry, maxRetries }) => [retry, maxRetries]), [[1, 3], [2, 3], [3, 3]]);
});

test("relance : reprend après une connexion perdue et rend la réponse", async () => {
  let calls = 0;
  assert.equal(await retryLostCalls("Codex", async () => {
    if (++calls === 1) throw new OrcheflowError("NETWORK_ERROR", { exitCode: 1 });
    return "Réponse";
  }, () => false, [0], () => {}), "Réponse");
  assert.equal(calls, 2);
});

test("relance : jamais après une action, un arrêt non confirmé ou une autre erreur", async () => {
  const cases: [Error, boolean][] = [
    [timeout(), true],
    [new AgentTimeoutError("Codex", 1, "unconfirmed"), false],
    [new OrcheflowError("QUOTA_EXHAUSTED", { exitCode: 1 }), false],
    [new OrcheflowError("PROCESS_FAILED", { exitCode: 1 }), false],
  ];
  for (const [error, acted] of cases) {
    let calls = 0;
    await assert.rejects(retryLostCalls("Codex", async () => { calls++; throw error; }, () => acted, [0, 0, 0], () => assert.fail("aucune relance attendue")), error);
    assert.equal(calls, 1);
  }
});

test("relance : l’annulation interrompt l’attente", async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(retryLostCalls("Codex", async () => { calls++; throw timeout(); }, () => false, [60_000],
    () => setImmediate(() => controller.abort()), controller.signal), { code: "WORKFLOW_CANCELLED" });
  assert.equal(calls, 1);
});
