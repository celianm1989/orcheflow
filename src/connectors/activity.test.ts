import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { OrcheflowError } from "../errors.js";
import { readClaudeStream, readCodexStream, type AgentActivity } from "./activity.js";
import { callClaude, claudeArgs } from "./claude.js";
import { callCodex } from "./codex.js";
import { connectionCause, connectionStatus, type DebugEvent } from "./debug.js";

const root = process.platform === "win32" ? "C:\\projet" : "/projet";
const lines = (...events: object[]) => events.map((event) => JSON.stringify(event));
const assistant = (...content: object[]) => ({ type: "assistant", parent_tool_use_id: null, message: { content } });
const toolResult = (id: string, extra: object = {}, output?: object) => ({
  type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "contenu-prive", ...extra }] },
  ...(output ? { tool_use_result: output } : {}),
});

/** CLI simulée : joue des lignes, avec une pause éventuelle avant les suivantes. */
function fakeCli(t: TestContext, script: string) {
  const cwd = mkdtempSync(join(tmpdir(), "orcheflow-activity-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = join(cwd, "agent.cjs");
  writeFileSync(file, `process.stdin.resume();\nconst out = (e) => process.stdout.write(JSON.stringify(e) + "\\n");\n${script}`);
  return { file: process.execPath, prefix: [file], cwd };
}

test("activité : Claude n’annonce que les actions observées, sans raisonnement ni contenu", () => {
  const seen: AgentActivity[] = [];
  const stream = readClaudeStream((activity) => seen.push(activity), root);
  for (const line of [...lines(
    { type: "system", subtype: "init" },
    assistant({ type: "thinking", thinking: "raisonnement-prive" }, { type: "text", text: "Je crée la page." }),
    assistant({ type: "tool_use", id: "1", name: "Write", input: { file_path: join(root, "src", "a.ts"), content: "contenu-prive" } }),
  ), "ligne illisible"]) stream.onLine(line);
  assert.deepEqual(seen, [{ kind: "note", text: "Je crée la page." }, { kind: "acting" }], "le fichier attend la confirmation de la CLI");
  for (const line of lines(
    toolResult("1", {}, { type: "create", content: "contenu-prive" }),
    assistant({ type: "tool_use", id: "2", name: "Edit", input: { file_path: join(root, "b.ts") } }),
    toolResult("2", { is_error: true }),
    assistant({ type: "tool_use", id: "3", name: "Read", input: { file_path: join(root, "..", "ailleurs.txt") } }),
    assistant({ type: "tool_use", id: "4", name: "Grep", input: { pattern: "motif-prive" } }),
    { type: "system", subtype: "api_retry", attempt: 2, error: "overloaded" },
    assistant({ type: "text", text: "Réponse finale" }),
    { type: "result", is_error: false, result: "Réponse finale" },
  )) stream.onLine(line);
  assert.deepEqual(seen.slice(2), [
    { kind: "created", path: "src/a.ts" }, { kind: "write-failed", path: "b.ts" },
    { kind: "read", path: undefined }, { kind: "explore" }, { kind: "retry", attempt: 2 },
  ]);
  assert.doesNotMatch(JSON.stringify(seen), /prive|ailleurs|Réponse finale/);
  assert.equal(stream.response?.result, "Réponse finale");
});

test("activité : Codex signale plan et fichiers, garde le dernier message comme réponse", () => {
  const seen: AgentActivity[] = [];
  const stream = readCodexStream((activity) => seen.push(activity), root);
  for (const line of lines(
    { type: "thread.started", thread_id: "x" },
    { type: "item.completed", item: { id: "0", type: "reasoning", text: "raisonnement-prive" } },
    { type: "item.started", item: { id: "1", type: "todo_list", items: [{ text: "Écrire", completed: false }, { text: "Relire", completed: false }] } },
    { type: "item.completed", item: { id: "2", type: "agent_message", text: "Je modifie le module." } },
    { type: "item.completed", item: { id: "3", type: "file_change", status: "completed", changes: [
      { path: join(root, "a.ts"), kind: "add" }, { path: "b.ts", kind: "update" }, { path: "c.ts", kind: "delete" }] } },
    { type: "item.completed", item: { id: "4", type: "file_change", status: "failed", changes: [{ path: "d.ts", kind: "update" }] } },
    { type: "item.completed", item: { id: "5", type: "command_execution", command: "commande-prive" } },
    { type: "item.completed", item: { id: "6", type: "agent_message", text: "Terminé." } },
  )) stream.onLine(line);
  assert.deepEqual(seen, [
    { kind: "plan", text: "Écrire ; Relire" }, { kind: "acting" }, { kind: "note", text: "Je modifie le module." },
    { kind: "created", path: "a.ts" }, { kind: "edited", path: "b.ts" }, { kind: "deleted", path: "c.ts" },
    { kind: "write-failed", path: "d.ts" },
  ]);
  assert.equal(stream.response, "Terminé.");
});

test("activité : les événements arrivent avant la fin de l’appel Claude", { timeout: 15_000 }, async (t) => {
  const target = fakeCli(t, `
out({ type: "assistant", message: { content: [{ type: "tool_use", id: "1", name: "Read", input: { file_path: "é.ts" } }] } });
process.stdin.on("end", () => {});
const fs = require("node:fs");
const wait = setInterval(() => {
  if (!fs.existsSync("vu")) return;
  clearInterval(wait);
  // Dernière ligne sans saut de ligne.
  process.stdout.write(JSON.stringify({ type: "result", is_error: false, result: process.argv.includes("stream-json") ? "Fini" : "mauvais format" }));
}, 10);`);
  // La CLI simulée n'achève l'appel qu'après réception de l'activité.
  const seen: AgentActivity[] = [];
  const answer = await callClaude("x", spawn, 10_000, undefined, target, "read-only", (activity) => {
    seen.push(activity);
    writeFileSync(join(target.cwd, "vu"), "");
    throw new Error("un observateur défaillant est ignoré");
  });
  assert.equal(answer, "Fini");
  assert.deepEqual(seen, [{ kind: "read", path: "é.ts" }]);
});

test("activité : le suivi conserve les erreurs, l’annulation et les restrictions des CLI", { timeout: 20_000 }, async (t) => {
  const observe = () => {};
  const config = async () => "";
  const refused = fakeCli(t, `out({ type: "result", is_error: true, api_error_status: 401, result: "secret" }); process.exitCode = 1;`);
  const broken = fakeCli(t, `out({ type: "system", subtype: "init" });`);
  const credits = fakeCli(t, `out({ type: "turn.failed", error: { message: "Your workspace is out of credits. Add credits." } }); process.exitCode = 1;`);
  const codex = fakeCli(t, `out({ type: "item.completed", item: { type: "agent_message", text: process.argv.slice(2).join(" ") } });`);
  const endless = fakeCli(t, `out({ type: "system", subtype: "api_retry", attempt: 1 }); setInterval(() => {}, 1000);`);
  const controller = new AbortController();
  const [, , , args] = await Promise.all([
    assert.rejects(callClaude("x", spawn, 10_000, undefined, refused, "read-only", observe), { code: "AUTHENTICATION_ERROR", httpStatus: 401 }),
    assert.rejects(callClaude("x", spawn, 10_000, undefined, broken, "read-only", observe), { code: "INVALID_RESPONSE" }),
    assert.rejects(callCodex("x", spawn, config, 10_000, undefined, credits, "read-only", observe), { code: "QUOTA_EXHAUSTED" }),
    callCodex("x", spawn, config, 10_000, undefined, codex, "read-only", observe),
    assert.rejects(callClaude("x", spawn, 10_000, controller.signal, endless, "read-only", () => controller.abort()),
      (error) => error instanceof OrcheflowError && error.code === "WORKFLOW_CANCELLED"),
  ]);
  assert.match(args, /^exec --sandbox read-only .*--disable shell_tool .*--json .*-$/);
  const plain = claudeArgs("workspace-write");
  const streamed = claudeArgs("workspace-write", true);
  assert.deepEqual(streamed.slice(0, 4), ["-p", "--output-format", "stream-json", "--verbose"]);
  assert.deepEqual(streamed.slice(4), plain.slice(3), "seul le format de sortie change");
});

test("flux Codex : une reconnexion signalée par la CLI est rapportée sans son détail", () => {
  const seen: AgentActivity[] = [];
  const stream = readCodexStream((activity) => seen.push(activity), process.cwd());
  // Lignes relevées avec codex-cli 0.180.0 face à un faux fournisseur local.
  stream.onLine(JSON.stringify({ type: "error", message: "Reconnecting... 1/2 (stream disconnected before completion: error sending request)" }));
  stream.onLine(JSON.stringify({ type: "error", message: "stream disconnected before completion: error sending request" }));
  assert.deepEqual(seen, [{ kind: "retry", attempt: 1 }]);
});

test("debug : étapes mesurées et cause de connexion classée, sans message brut", { timeout: 15_000 }, async (t) => {
  const target = fakeCli(t, `
out({ type: "thread.started" });
out({ type: "error", message: "Reconnecting... 1/5 (idle timeout waiting for SSE secret-url)" });
out({ type: "SECRET événement" });
process.stderr.write("secret-stderr");
out({ type: "item.completed", item: { type: "agent_message", text: "Fini secret-reponse" } });`);
  const seen: DebugEvent[] = [];
  await callCodex("secret-prompt", spawn, async () => "", 10_000, undefined, target, "read-only", () => {}, (event) => {
    seen.push(event);
    throw new Error("un observateur défaillant est ignoré");
  });
  const steps = seen.map((event) => event.step === "cli-event" ? event.name : event.step);
  assert.deepEqual(steps, ["process-started", "first-output", "thread.started", "error", "connection", "item.completed:agent_message", "process-closed"]);
  assert.deepEqual(seen[4], { step: "connection", cause: "idle-timeout", attempt: 1 });
  assert.partialDeepStrictEqual(seen[0], { write: false, timeoutMs: 10_000, promptBytes: 13 });
  assert.partialDeepStrictEqual(seen.at(-1), { exitCode: 0, stderrBytes: 13 });
  assert.doesNotMatch(JSON.stringify(seen), /secret/i);
});

test("debug : un délai dépassé indique depuis quand la CLI est muette", { timeout: 15_000 }, async (t) => {
  const seen: DebugEvent[] = [];
  const mute = fakeCli(t, "setInterval(() => {}, 1000);");
  await assert.rejects(callCodex("x", spawn, async () => "", 400, undefined, mute, "read-only", () => {}, (event) => seen.push(event)), { code: "AGENT_TIMEOUT" });
  const stop = seen.find((event) => event.step === "stop-requested");
  assert.ok(stop?.step === "stop-requested" && stop.reason === "timeout" && stop.silentMs >= 350);
  assert.equal(seen.at(-1)?.step, "process-closed");
});

test("debug : les causes de connexion courantes sont distinguées", () => {
  assert.deepEqual([
    "stream disconnected before completion: idle timeout waiting for SSE", "stream disconnected before completion: error sending request",
    "stream closed before response.completed", "unexpected status 429 Too Many Requests", "unexpected status 503", "Selected model is at capacity", "Connection failed: tunnel error", "inattendu",
  ].map(connectionCause), ["idle-timeout", "connect-failed", "stream-closed", "rate-limited", "service-error", "overloaded", "connect-failed", "unknown"]);
  assert.deepEqual(["unexpected status 503 Service Unavailable, url: https://secret.test/512", "request 500 inattendue"].map(connectionStatus), [{ status: 503 }, {}]);
});
