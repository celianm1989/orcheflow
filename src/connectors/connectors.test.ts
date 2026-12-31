import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import {
  ChildProcess,
  spawn,
  spawnSync,
  type ChildProcessWithoutNullStreams,
  type SpawnOptionsWithoutStdio,
} from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { WorkflowCancelledError } from "../cancellation.js";
import { main } from "../cli.js";
import { classifyError, OrcheflowError } from "../errors.js";
import { createOrchestrator } from "../orchestrator.js";
import { callClaude, claudeArgs } from "./claude.js";
import { callCodex } from "./codex.js";
import { AgentTimeoutError } from "./run-cli.js";

const prompt = 'Été — 日本語 🐈\r\n" & | < > ^ %PATH% !PATH! ` $(texte)\0\n';
const windowsOnly = { skip: process.platform !== "win32", timeout: 15_000 };
const emptyCodexConfig = async () => "";

function replaceSpawn(launch: (
  file: string,
  args: string[],
  options: SpawnOptionsWithoutStdio,
) => ChildProcessWithoutNullStreams): typeof spawn {
  return new Proxy(spawn, {
    apply(_target, _receiver, [file, args, options]) {
      return launch(file, args, options);
    },
  });
}

function makeFixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "orcheflow-connectors-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const env = {
    SystemRoot: systemRoot,
    Path: cwd,
    PATHEXT: ".CMD",
    ORCHEFLOW_TEST_NODE: process.execPath,
    ORCHEFLOW_TEST_FIXTURE: join(cwd, "agent.cjs"),
  };
  writeFileSync(env.ORCHEFLOW_TEST_FIXTURE, `
const fs = require("node:fs");
const args = process.argv.slice(2);
if (process.env.ORCHEFLOW_TEST_ARGV_FILE) {
  fs.writeFileSync(process.env.ORCHEFLOW_TEST_ARGV_FILE, JSON.stringify(args));
  return;
}
const result = JSON.stringify({
  args,
  stdin: fs.readFileSync(0).toString("base64"),
  artifacts: process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC,
  cloudMcp: process.env.ENABLE_CLAUDEAI_MCP_SERVERS,
});
process.stdout.write(args.includes("--output-format") ? JSON.stringify({ result }) : result);
`);
  for (const agent of ["claude", "codex"]) {
    writeFileSync(join(cwd, `${agent}.cmd`),
      '@echo off\r\n"%ORCHEFLOW_TEST_NODE%" "%ORCHEFLOW_TEST_FIXTURE%" %*\r\n');
  }
  return {
    env,
    cwd,
    launch: replaceSpawn((file, args, options) => {
      assert.equal(file, "cmd.exe");
      assert.deepEqual(args.slice(0, 3), ["/d", "/s", "/c"]);
      assert.equal(args.length, 4);
      assert.equal(options.shell, undefined);
      assert.equal(options.windowsVerbatimArguments, true);
      const { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, ENABLE_CLAUDEAI_MCP_SERVERS } = options.env ?? {};
      return spawn(join(systemRoot, "System32", "cmd.exe"), args, {
        ...options,
        cwd,
        env: {
          ...env,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC,
          ENABLE_CLAUDEAI_MCP_SERVERS,
        },
      });
    }),
  };
}

test("Claude reçoit un argument vide après --tools et le prompt uniquement sur stdin", windowsOnly, async (t) => {
  const { launch } = makeFixture(t);
  const result = JSON.parse(await callClaude(prompt, launch));
  assert.deepEqual(result, {
    args: [
      "-p", "--output-format", "json", "--safe-mode", "--restricted",
      "--strict-mcp-config", "--no-chrome", "--permission-prompts", "none",
      "--disable-slash-commands", "--no-session-persistence", "--tools", "", "--permission-mode", "dontAsk",
    ],
    stdin: Buffer.from(prompt, "utf8").toString("base64"),
    artifacts: "1",
    cloudMcp: "false",
  });
});

test("Claude : l’accès autonome n’active que les outils de fichiers dans le workspace", () => {
  const args = claudeArgs("workspace-write");
  assert.deepEqual(args.slice(-4), ["--tools", "Read,Edit,Write,Glob,Grep", "--permission-mode", "acceptEdits"]);
  assert.ok(args.includes("--restricted"));
  assert.ok(args.includes("--strict-mcp-config"));
  assert.doesNotMatch(args.join(" "), /Bash|WebFetch|WebSearch/);
});

const httpsTransport = [
  "-c", "model_provider=orcheflow_https", "-c", "model_providers.orcheflow_https.name=OpenAI",
  "-c", "model_providers.orcheflow_https.wire_api=responses", "-c", "model_providers.orcheflow_https.requires_openai_auth=true",
  "-c", "model_providers.orcheflow_https.supports_websockets=false",
];

test("Codex reçoit uniquement les arguments autorisés et le prompt UTF-8 sur stdin", windowsOnly, async (t) => {
  const { launch } = makeFixture(t);
  const loadConfig = async () => `
[mcp_servers.fixture]
command = "NOT_ON_COMMAND_LINE"
[plugins."fixture@local-market"]
enabled = true
`;
  assert.deepEqual(JSON.parse(await callCodex(prompt, launch, loadConfig)), {
    args: [
      "exec", "--sandbox", "read-only", "-m", "gpt-6.2-sol", "--web-search", "disabled",
      "--no-read-memories", "--no-subagents", "--disable", "multi_agent_v2",
      "--disable", "shell_tool", "--disable", "apps", "--disable", "browser_use", "--ephemeral",
      ...httpsTransport,
      "-c", "mcp_servers.fixture.enabled=false",
      "-c", "plugins.fixture@local-market.enabled=false", "-",
    ],
    stdin: Buffer.from(prompt, "utf8").toString("base64"),
  });
});

test("Codex n’obtient l’écriture dans le workspace que sur autorisation explicite", windowsOnly, async (t) => {
  const { launch } = makeFixture(t);
  const result = JSON.parse(await callCodex(prompt, launch, emptyCodexConfig, undefined, undefined, undefined, "workspace-write"));
  assert.deepEqual(result.args.slice(0, 5), ["exec", "--sandbox", "workspace-write", "-m", "gpt-6.2-sol"]);
  assert.ok(result.args.includes("--disable"));
  assert.ok(result.args.includes("shell_tool"));
  assert.equal(result.args.at(-1), "-");
  assert.equal(result.stdin, Buffer.from(prompt, "utf8").toString("base64"));
});

test("Codex désactive les entrées nommées et conserve les autres réglages hors de la commande", async () => {
  const loadConfig = async () => `
profile = "fixture"
approval_policy = "on-request"
[mcp_servers.'base']
enabled = false
[plugins._default]
enabled = true
[plugins.'sample@local-market']
enabled = true
[profiles.fixture.mcp_servers.base]
enabled = true
[profiles.fixture.mcp_servers.profile_only]
command = "NOT_ON_COMMAND_LINE"
[profiles.fixture.plugins.'profile-only@local-market']
enabled = true
[profiles.inactive.mcp_servers.ignored]
command = "NOT_ON_COMMAND_LINE"
`;
  const reachedSpawn = new Error("commande vérifiée");
  const launch = replaceSpawn((file, args, options) => {
    assert.equal(file, "cmd.exe");
    assert.deepEqual(args.slice(0, 3), ["/d", "/s", "/c"]);
    assert.equal(options.env, undefined);
    assert.equal(options.windowsVerbatimArguments, true);
    assert.deepEqual(args[3].split(" ").slice(-9), [
      "-c", "mcp_servers.base.enabled=false",
      "-c", "plugins.sample@local-market.enabled=false",
      "-c", "mcp_servers.profile_only.enabled=false",
      "-c", "plugins.profile-only@local-market.enabled=false",
      "-",
    ]);
    assert.doesNotMatch(args[3], /approval.policy|ignore.rules|ignore.user.config|NOT_ON_COMMAND_LINE|plugins\._default|mcp_servers\.ignored/);
    throw reachedSpawn;
  });
  await assert.rejects(callCodex(prompt, launch, loadConfig), { code: "PROCESS_FAILED", cause: reachedSpawn });
});

test("Codex refuse un TOML invalide ou un identifiant ambigu avant de lancer cmd.exe", async () => {
  const launch = replaceSpawn(() => assert.fail("le processus ne doit pas démarrer"));
  const cases = [
    ["[mcp_servers", /Configuration utilisateur Codex invalide/],
    ["plugins = true", /Table Codex invalide/],
    ['[mcp_servers."a.b"]', /Identifiant Codex incompatible/],
    ['[plugins."sample@market & echo x"]', /Identifiant Codex incompatible/],
    ['[mcp_servers."%PATH%"]', /Identifiant Codex incompatible/],
    ['[mcp_servers."name\\n"]', /Identifiant Codex incompatible/],
  ] as const;
  for (const [source, expected] of cases) {
    await assert.rejects(callCodex(prompt, launch, async () => source), expected);
  }
});

test("PowerShell 5.1 perd un argument vide dans un appel natif direct", windowsOnly, (t) => {
  const { env, cwd } = makeFixture(t);
  const argvFile = join(cwd, "argv.json");
  const powershell = join(env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const command = "$ErrorActionPreference = 'Stop'; " +
    'if ($PSVersionTable.PSVersion.ToString() -notlike "5.1.*") { exit 5 }; ' +
    "& $env:ORCHEFLOW_TEST_NODE $env:ORCHEFLOW_TEST_FIXTURE --tools '' --strict-mcp-config | Out-Null; " +
    "exit $LASTEXITCODE";
  const probe = spawnSync(powershell, [
    "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64"),
  ], {
    cwd,
    env: { ...env, PATHEXT: ".EXE;.CMD", ORCHEFLOW_TEST_ARGV_FILE: argvFile },
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.ifError(probe.error);
  assert.equal(probe.status, 0, probe.stderr);
  assert.deepEqual(JSON.parse(readFileSync(argvFile, "utf8")), ["--tools", "--strict-mcp-config"]);
});

const simulate = (script: string) => replaceSpawn(() => spawn(process.execPath, ["-e", script]));

test("Claude conserve les erreurs et valide sa réponse JSON", async () => {
  await assert.rejects(callClaude("", simulate('console.error("Échec du processus"); process.exitCode = 2')),
    { code: "PROCESS_FAILED", exitCode: 2, cause: { stdout: "", stderr: "Échec du processus\n" } });
  await assert.rejects(callClaude("", simulate('console.log(JSON.stringify({ is_error: true, result: "Échec Claude" }))')),
    { code: "UNKNOWN_ERROR", cause: { is_error: true, result: "Échec Claude" } });
  await assert.rejects(callClaude("", simulate('console.log("JSON incomplet")')),
    { code: "INVALID_RESPONSE", message: "Réponse JSON Claude invalide" });
  await assert.rejects(callClaude("", simulate('console.log(JSON.stringify({ result: "  " }))')),
    { code: "INVALID_RESPONSE", message: "Réponse Claude vide ou invalide" });
  assert.equal(await callClaude("", simulate('console.log(JSON.stringify({ result: "  Réponse 🐈  " }))')),
    "Réponse 🐈");
});

test("Codex propage les erreurs, rejette une sortie vide et décode la sortie UTF-8", async () => {
  await assert.rejects(callCodex("", simulate('console.error("Échec Codex"); process.exitCode = 2'), emptyCodexConfig),
    { code: "PROCESS_FAILED", exitCode: 2, cause: { stdout: "", stderr: "Échec Codex\n" } });
  await assert.rejects(callCodex("", simulate('console.log("   ")'), emptyCodexConfig),
    { message: "Codex n'a pas répondu." });
  assert.equal(await callCodex("", simulate('console.log("Réponse 🐈")'), emptyCodexConfig), "Réponse 🐈");
});

test("les connecteurs propagent l’échec du démarrage du processus", async (t) => {
  const missing = join(makeFixture(t).cwd, "absent.exe");
  const launch = replaceSpawn(() => spawn(missing));
  const missingProcess = (error: unknown) => error instanceof OrcheflowError &&
    error.code === "PROCESS_FAILED" && error.launcherTermination === "not-started" &&
    (error.cause as NodeJS.ErrnoException).code === "ENOENT";
  await assert.rejects(callClaude("", launch), missingProcess);
  await assert.rejects(callCodex("", launch, emptyCodexConfig), missingProcess);
});

function fakeChild(t: TestContext) {
  const kill = t.mock.fn(() => true);
  const unref = t.mock.fn();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdio: ChildProcessWithoutNullStreams["stdio"] = [stdin, stdout, stderr, undefined, undefined];
  const child = Object.assign(new ChildProcess(), {
    stdin,
    stdout,
    stderr,
    stdio,
    kill,
    unref,
  });
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const launch = replaceSpawn(() => {
    queueMicrotask(() => child.emit("spawn"));
    markStarted();
    return child;
  });
  return { child, kill, unref, launch, started };
}

test("timeout : Codex termine normalement et nettoie le timer après close", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const clearTimer = t.mock.method(globalThis, "clearTimeout");
  const { child, kill, launch, started } = fakeChild(t);
  const response = callCodex(prompt, launch, emptyCodexConfig, 50);
  await started;
  t.mock.timers.tick(49);
  child.stdout.write("Réponse 🐈");
  child.emit("close", 0);
  assert.equal(await response, "Réponse 🐈");
  assert.equal(clearTimer.mock.callCount(), 1);
  t.mock.timers.tick(50);
  assert.equal(kill.mock.callCount(), 0);
});

test("timeout : Codex tente l’arrêt et libère les flux malgré un close tardif", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { child, kill, unref, launch, started } = fakeChild(t);
  const response = callCodex(prompt, launch, emptyCodexConfig, 50);
  const rejected = assert.rejects(response, {
    name: "AgentTimeoutError",
    code: "AGENT_TIMEOUT",
    agent: "Codex",
    provider: "Codex",
    retryable: false,
    timeoutMs: 50,
    message: "Codex a dépassé le délai de 50 ms.",
  });
  await started;
  t.mock.timers.tick(50);
  await rejected;
  assert.deepEqual(kill.mock.calls.map(({ arguments: args }) => args), [["SIGKILL"]]);
  assert.equal(unref.mock.callCount(), 1);
  assert.ok(child.stdin.destroyed && child.stdout.destroyed && child.stderr.destroyed);
  child.emit("error", new Error("erreur tardive"));
  child.emit("close", 0);
  t.mock.timers.tick(50);
  assert.equal(kill.mock.callCount(), 1);
});

test("timeout : Claude interrompt le workflow avant Reviser", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { kill, launch, started } = fakeChild(t);
  const generate = t.mock.fn(async () => "Proposition");
  const stages: string[] = [];
  const orchestrate = createOrchestrator({
    callCodex: generate,
    callClaude: (text) => callClaude(text, launch, 80),
    onStageStart: (stage) => stages.push(stage),
  });
  const rejected = assert.rejects(orchestrate("Tâche"), (error) =>
    error instanceof OrcheflowError && error.message === "Critic a échoué. Claude a dépassé le délai de 80 ms." &&
    error.stage === "Critic" && error.provider === "Claude" && !error.retryable &&
    error.cause instanceof AgentTimeoutError && error.cause.agent === "Claude" &&
    error.cause.timeoutMs === 80 && error.cause.code === "AGENT_TIMEOUT");
  await started;
  t.mock.timers.tick(80);
  await rejected;
  assert.deepEqual(stages, ["Generator", "Critic"]);
  assert.equal(generate.mock.callCount(), 1);
  assert.equal(kill.mock.callCount(), 1);
});

test("timeout : une erreur sur stdin conserve son diagnostic et nettoie le timer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const clearTimer = t.mock.method(globalThis, "clearTimeout");
  const { child, kill, launch } = fakeChild(t);
  const failure = new Error("stdin fermé");
  const rejected = assert.rejects(callClaude(prompt, launch, 80), { code: "PROCESS_FAILED", cause: failure });
  child.stdin.emit("error", failure);
  await rejected;
  assert.equal(clearTimer.mock.callCount(), 1);
  t.mock.timers.tick(80);
  assert.equal(kill.mock.callCount(), 1);
});

test("timeout : lit le délai dans l’environnement et refuse un délai invalide", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const previous = process.env.ORCHEFLOW_AGENT_TIMEOUT_MS;
  t.after(() => {
    if (previous === undefined) {
      delete process.env.ORCHEFLOW_AGENT_TIMEOUT_MS;
    } else {
      process.env.ORCHEFLOW_AGENT_TIMEOUT_MS = previous;
    }
  });
  process.env.ORCHEFLOW_AGENT_TIMEOUT_MS = "70";
  const { launch } = fakeChild(t);
  const rejected = assert.rejects(callClaude(prompt, launch), { code: "AGENT_TIMEOUT", timeoutMs: 70 });
  t.mock.timers.tick(70);
  await rejected;
  const unexpectedLaunch = replaceSpawn(() => assert.fail("le processus ne doit pas démarrer"));
  process.env.ORCHEFLOW_AGENT_TIMEOUT_MS = "2147483648";
  await assert.rejects(callClaude(prompt, unexpectedLaunch), /ORCHEFLOW_AGENT_TIMEOUT_MS/);
});

test("timeout : le délai par défaut est borné, et celui des écritures configurable à part et annulable", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const names = ["ORCHEFLOW_AGENT_TIMEOUT_MS", "ORCHEFLOW_WRITE_TIMEOUT_MS"] as const;
  const saved = names.map((name) => process.env[name]);
  const configure = (general?: string, write?: string) => {
    for (const [index, value] of [general, write].entries()) {
      if (value === undefined) delete process.env[names[index]];
      else process.env[names[index]] = value;
    }
  };
  t.after(() => configure(...saved));
  const expectTimeout = async (delay: number, start: (launch: typeof spawn) => Promise<string>) => {
    const { kill, launch, started } = fakeChild(t);
    const rejected = assert.rejects(start(launch), { code: "AGENT_TIMEOUT", timeoutMs: delay, retryable: false });
    await started;
    t.mock.timers.tick(delay - 1);
    assert.equal(kill.mock.callCount(), 0);
    t.mock.timers.tick(1);
    await rejected;
    assert.equal(kill.mock.callCount(), 1);
  };
  const write = (launch: typeof spawn, timeoutMs?: number, signal?: AbortSignal) =>
    callClaude(prompt, launch, timeoutMs, signal, undefined, "workspace-write");
  const codexWrite = (launch: typeof spawn) =>
    callCodex(prompt, launch, emptyCodexConfig, undefined, undefined, undefined, "workspace-write");

  configure();
  await expectTimeout(600_000, write);
  await expectTimeout(600_000, codexWrite);
  await expectTimeout(600_000, (launch) => callClaude(prompt, launch));
  await expectTimeout(600_000, (launch) => callCodex(prompt, launch, emptyCodexConfig));
  configure(undefined, "900");
  await expectTimeout(900, write);
  await expectTimeout(900, codexWrite);
  await expectTimeout(600_000, (launch) => callClaude(prompt, launch));
  configure("70");
  await expectTimeout(70, write);
  configure("70", "900");
  await expectTimeout(900, write);
  await expectTimeout(50, (launch) => write(launch, 50));

  configure();
  const controller = new AbortController();
  const { kill, launch, started } = fakeChild(t);
  const cancelled = assert.rejects(write(launch, undefined, controller.signal), { code: "WORKFLOW_CANCELLED" });
  await started;
  controller.abort();
  await cancelled;
  assert.equal(kill.mock.callCount(), 1);

  const unexpectedLaunch = replaceSpawn(() => assert.fail("le processus ne doit pas démarrer"));
  for (const invalid of ["", "0", "10min", "2147483648"]) {
    configure(undefined, invalid);
    await assert.rejects(write(unexpectedLaunch), { code: "INVALID_CONFIGURATION", message: /ORCHEFLOW_WRITE_TIMEOUT_MS/ });
  }
});

for (const [index, stage] of ["Generator", "Critic", "Reviser"].entries()) {
  test(`annulation : arrête le processus actif de ${stage} et ignore les événements tardifs`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const clearTimer = t.mock.method(globalThis, "clearTimeout");
    const controller = new AbortController();
    const { child, kill, launch, started } = fakeChild(t);
    const calls: string[] = [];
    async function respond(agent: "Codex" | "Claude", text: string, signal?: AbortSignal) {
      assert.equal(signal, controller.signal);
      calls.push(agent);
      if (calls.length <= index) {
        return "Réponse simulée";
      }
      assert.equal(calls.length, index + 1);
      return agent === "Codex"
        ? callCodex(text, launch, emptyCodexConfig, 50, signal)
        : callClaude(text, launch, 50, signal);
    }
    const run = createOrchestrator({
      callCodex: (text, signal) => respond("Codex", text, signal),
      callClaude: (text, signal) => respond("Claude", text, signal),
    });

    const rejected = assert.rejects(run("Tâche", controller.signal), {
      name: "WorkflowCancelledError", code: "WORKFLOW_CANCELLED", retryable: false,
      provider: stage === "Critic" ? "Claude" : "Codex", stage,
    });
    await started;
    assert.equal(getEventListeners(controller.signal, "abort").length, 1);
    controller.abort();
    t.mock.timers.tick(50);
    child.emit("error", new Error("erreur tardive"));
    child.emit("close", null);
    await rejected;

    assert.deepEqual(calls, ["Codex", "Claude", "Codex"].slice(0, index + 1));
    assert.equal(kill.mock.callCount(), 1);
    assert.equal(clearTimer.mock.callCount(), 1);
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
    assert.equal(child.stdout.listenerCount("data"), 0);
    assert.equal(child.stderr.listenerCount("data"), 0);
    assert.equal(child.listenerCount("error"), 0);
    assert.equal(child.stdin.listenerCount("error"), 0);
    assert.ok(child.stdin.destroyed && child.stdout.destroyed && child.stderr.destroyed);
  });
}

test("annulation : aucun lancement si le signal est annulé avant ou pendant la préparation", async () => {
  const launch = replaceSpawn(() => assert.fail("aucun processus attendu"));
  const load = async () => assert.fail("aucune lecture attendue");
  const signal = AbortSignal.abort();
  await assert.rejects(callCodex(prompt, launch, load, 50, signal), WorkflowCancelledError);
  await assert.rejects(callClaude(prompt, launch, 50, signal), WorkflowCancelledError);

  const controller = new AbortController();
  await assert.rejects(callCodex(prompt, launch, async (received) => {
    assert.equal(received, controller.signal);
    controller.abort();
    return "";
  }, 50, controller.signal), WorkflowCancelledError);
});

test("annulation : un timeout déjà déclenché garde la priorité", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = new AbortController();
  const { child, kill, launch } = fakeChild(t);
  const rejected = assert.rejects(callClaude(prompt, launch, 50, controller.signal), { code: "AGENT_TIMEOUT" });
  t.mock.timers.tick(50);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  controller.abort();
  child.emit("close", null);
  await rejected;
  assert.equal(kill.mock.callCount(), 1);
});

test("annulation : un processus déjà fermé conserve sa réponse", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const controller = new AbortController();
  const { child, kill, launch } = fakeChild(t);
  const response = callClaude(prompt, launch, 50, controller.signal);
  child.stdout.write('{"result":"Réponse simulée"}');
  child.emit("close", 0);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  controller.abort();
  t.mock.timers.tick(50);
  assert.equal(await response, "Réponse simulée");
  assert.equal(kill.mock.callCount(), 0);
});

test("annulation : la CLI traite SIGINT, renvoie 130 et retire son écouteur", async (t) => {
  const { launch, started, kill } = fakeChild(t);
  const errorOutput = t.mock.method(console, "error", () => {});
  const original = process.listeners("SIGINT");
  const run = createOrchestrator({
    callCodex: (text, signal) => callCodex(text, launch, emptyCodexConfig, 5000, signal),
    callClaude: () => assert.fail("Critic ne doit pas démarrer"),
  });
  const exitCode = main(["Tâche"], run);
  await started;
  const installed = process.listeners("SIGINT").filter((listener) => !original.includes(listener));
  assert.equal(installed.length, 1);
  installed[0]("SIGINT");
  installed[0]("SIGINT");
  assert.equal(await exitCode, 130);
  assert.deepEqual(process.listeners("SIGINT"), original);
  assert.equal(kill.mock.callCount(), 1);
  assert.equal(errorOutput.mock.calls[0].arguments[0], "Workflow annulé.");
});

test("classification : un code réseau Node conserve la cause sans recopier son message", async (t) => {
  const { child, launch } = fakeChild(t);
  const cause = Object.assign(new Error("proxy https://user:secret@example.invalid"), { code: "ECONNRESET" });
  const rejected = assert.rejects(callClaude(prompt, launch), (error) =>
    error instanceof OrcheflowError && error.code === "NETWORK_ERROR" && error.retryable &&
    error.provider === "Claude" && error.cause === cause && !error.message.includes("secret"));
  child.emit("error", cause);
  await rejected;
});

for (const [status, code, retryable] of [
  [401, "AUTHENTICATION_ERROR", false],
  [403, "PERMISSION_DENIED", false],
  [429, "UNKNOWN_ERROR", false],
  [529, "PROVIDER_UNAVAILABLE", true],
] as const) {
  test(`classification : résultat structuré Claude HTTP ${status}`, async (t) => {
    const { child, launch } = fakeChild(t);
    const cause = { type: "result", subtype: "success", is_error: true, api_error_status: status, result: "opaque" };
    const rejected = assert.rejects(callClaude(prompt, launch), {
      code, retryable, provider: "Claude", httpStatus: status, exitCode: 1, cause,
    });
    child.stdout.write(JSON.stringify(cause));
    child.emit("close", 1);
    await rejected;
  });
}

test("classification : un code fournisseur documenté distingue limitation et quota", async (t) => {
  for (const [provider, cause, code, retryable] of [
    ["Codex", { error: { code: "rate_limit_exceeded" } }, "RATE_LIMITED", true],
    ["Codex", { error: { code: "insufficient_quota" } }, "QUOTA_EXHAUSTED", false],
    ["Claude", { type: "error", error: { type: "rate_limit_error" } }, "UNKNOWN_ERROR", false],
    ["Claude", {
      type: "error",
      error: { type: "rate_limit_error", details: { error_code: "schema_compilation_rate_limit_exceeded" } },
    }, "RATE_LIMITED", true],
    ["Claude", {
      type: "error",
      error: { type: "rate_limit_error", details: { error_code: "enforced_spend_limit_reached" } },
    }, "QUOTA_EXHAUSTED", false],
  ] as const) {
    if (provider === "Codex") {
      const error = classifyError(cause, { provider });
      assert.equal(error.code, code);
      assert.equal(error.retryable, retryable);
      assert.equal(error.cause, cause);
    } else {
      const { child, launch } = fakeChild(t);
      const rejected = assert.rejects(callClaude(prompt, launch), { code, retryable, cause });
      child.stdout.write(JSON.stringify(cause));
      child.emit("close", 1);
      await rejected;
    }
  }
});

test("classification : crédits Codex épuisés signalés sans relance", async (t) => {
  const codex = fakeChild(t);
  const rejected = assert.rejects(callCodex(prompt, codex.launch, emptyCodexConfig), {
    code: "QUOTA_EXHAUSTED", provider: "Codex", retryable: false, exitCode: 1,
  });
  await codex.started;
  codex.child.stderr.write("user\nBonjour\nERROR: Your workspace is out of credits. Add credits to continue.\n");
  codex.child.emit("close", 1);
  await rejected;
});

test("classification : échec Codex opaque et réponse Claude malformée", async (t) => {
  const codex = fakeChild(t);
  const stderr = "401 ou 429, jeton=secret";
  const codexRejected = assert.rejects(callCodex(prompt, codex.launch, emptyCodexConfig), {
    code: "PROCESS_FAILED", provider: "Codex", retryable: false, exitCode: 1, cause: { stdout: "", stderr },
  });
  await codex.started;
  codex.child.stderr.write(stderr);
  codex.child.emit("close", 1);
  await codexRejected;

  const claude = fakeChild(t);
  const claudeRejected = assert.rejects(callClaude(prompt, claude.launch), {
    code: "INVALID_RESPONSE", provider: "Claude", retryable: false,
  });
  claude.child.stdout.write("JSON incomplet");
  claude.child.emit("close", 0);
  await claudeRejected;
  await assert.rejects(callCodex(prompt, codex.launch, async () => "["), {
    code: "INVALID_CONFIGURATION", provider: "Codex", retryable: false,
  });
});

test("classification : la CLI affiche les métadonnées sûres et préserve le code de sortie", async (t) => {
  const output = t.mock.method(console, "error", () => {});
  const secret = "Authorization: Bearer exemple-secret";
  const payload = { type: "result", is_error: true, api_error_status: 401, result: secret };
  const run = createOrchestrator({
    callCodex: async () => "Proposition",
    callClaude: async () => { throw payload; },
  });
  await assert.rejects(run("Tâche"), (error) =>
    error instanceof OrcheflowError && error.cause === payload &&
    error.provider === "Claude" && error.stage === "Critic" && error.httpStatus === 401 &&
    !JSON.stringify(error).includes(secret));
  assert.equal(await main(["Tâche"], run), 1);
  assert.equal(output.mock.calls[0].arguments[0], "Critic / Claude — [AUTHENTICATION_ERROR] Authentification refusée. HTTP 401.");
  assert.equal(await main(["Tâche"], async () => { throw new Error(secret); }), 1);
  assert.equal(output.mock.calls[1].arguments[0], "[UNKNOWN_ERROR] Cause de l’échec indéterminée.");
});

test("retry : attend close après un refus Claude structuré avant de relancer le connecteur", async (t) => {
  const first = fakeChild(t);
  const second = fakeChild(t);
  let attempts = 0;
  const run = createOrchestrator({
    retryPolicy: { maxAttempts: 2, delayMs: 0 },
    callCodex: async () => "Réponse Codex simulée",
    callClaude: (text, signal) => callClaude(text, ++attempts === 1 ? first.launch : second.launch, 5000, signal),
  });
  const result = run("Tâche simulée");
  await first.started;
  first.child.stdout.write(JSON.stringify({
    type: "error", error: { type: "rate_limit_error", details: { error_code: "schema_compilation_rate_limit_exceeded" } },
  }));
  await Promise.resolve();
  assert.equal(attempts, 1);
  first.child.emit("close", 1);
  await second.started;
  second.child.stdout.write('{"result":"Critique simulée"}');
  second.child.emit("close", 0);
  assert.equal((await result).review, "Critique simulée");
  assert.equal(attempts, 2);
});

test("cycle de vie : une fermeture absente après exit reste non confirmée après le délai", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { child, kill, unref, launch } = fakeChild(t);
  // The fake root already exited, but its streams have not delivered close.
  Object.assign(child, { pid: -1, exitCode: 0 });
  const controller = new AbortController();
  const outcome = callClaude(prompt, launch, 100, controller.signal);
  const settled = t.mock.fn();
  const rejected = assert.rejects(outcome, {
    code: "WORKFLOW_CANCELLED", launcherTermination: "unconfirmed",
  }).then(settled);

  controller.abort();
  t.mock.timers.tick(2499);
  await Promise.resolve();
  assert.equal(unref.mock.callCount(), 0);
  assert.equal(settled.mock.callCount(), 0);
  t.mock.timers.tick(1);
  await rejected;
  assert.equal(unref.mock.callCount(), 1);
  assert.equal(kill.mock.callCount(), 0);
  child.emit("close", 0);
  assert.equal(settled.mock.callCount(), 1);
});

test("cycle de vie : Windows ferme le lanceur et les deux descendants du scénario simulé", windowsOnly, async (t) => {
  const fixture = makeFixture(t);
  writeFileSync(fixture.env.ORCHEFLOW_TEST_FIXTURE, `
const { spawn } = require("node:child_process");
const descendant = spawn(process.execPath, ["-e", "console.log(JSON.stringify([process.ppid, process.pid])); setTimeout(() => {}, 8000);"], {
  stdio: ["ignore", "inherit", "inherit"], windowsHide: true,
});
descendant.on("error", (error) => { console.error(error.code); process.exitCode = 1; });
`);
  const controller = new AbortController();
  let markReady!: (pids: number[]) => void;
  const ready = new Promise<number[]>((resolve) => { markReady = resolve; });
  const launch = replaceSpawn((file, args, options) => {
    const child = fixture.launch(file, args, options);
    let output = "";
    child.stdout.on("data", (chunk: Buffer | string) => {
      output += chunk.toString();
      const newline = output.indexOf("\n");
      if (newline >= 0) {
        markReady([child.pid!, ...JSON.parse(output.slice(0, newline)) as number[]]);
      }
    });
    return child;
  });
  const rejected = assert.rejects(callClaude(prompt, launch, 5000, controller.signal), {
    code: "WORKFLOW_CANCELLED", launcherTermination: "confirmed",
  });

  const pids = await Promise.race([
    ready,
    rejected.then(() => assert.fail("le processus simulé s’est arrêté avant le signal de préparation")),
  ]);
  assert.equal(new Set(pids).size, 3);
  for (const pid of pids) {
    assert.ok(Number.isInteger(pid) && pid > 0);
    assert.equal(process.kill(pid, 0), true);
  }
  controller.abort();
  await rejected;

  function isAlive(pid: number): boolean {
    try {
      return process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") {
        return false;
      }
      throw error;
    }
  }

  const deadline = Date.now() + 2000;
  while (pids.some(isAlive) && Date.now() < deadline) {
    await sleep(20);
  }
  assert.deepEqual(pids.map(isAlive), [false, false, false]);
});

test("observabilité : le mode CLI JSON écrit ses traces et son diagnostic sur stderr", async (t) => {
  const previous = process.env.ORCHEFLOW_OBSERVABILITY;
  t.after(() => {
    if (previous === undefined) {
      delete process.env.ORCHEFLOW_OBSERVABILITY;
    } else {
      process.env.ORCHEFLOW_OBSERVABILITY = previous;
    }
  });
  process.env.ORCHEFLOW_OBSERVABILITY = "1";
  const stderr = t.mock.method(console, "error", () => {});
  const stdout = t.mock.method(console, "log", () => {});
  const code = await main(["Tâche privée"], (task, signal, onEvent) => createOrchestrator({
    callCodex: async () => "Réponse privée",
    async callClaude() { throw new Error("secret privé"); },
    onEvent,
  })(task, signal));

  assert.equal(code, 1);
  assert.equal(stdout.mock.callCount(), 0);
  const lines = stderr.mock.calls.map(({ arguments: args }) => String(args[0]));
  assert.doesNotMatch(lines.join("\n"), /privé/);
  const records = lines.map((line) => JSON.parse(line));
  assert.deepEqual(records.map(({ type }) => type), [
    "workflow.started", "stage.started", "stage.succeeded", "stage.started",
    "stage.failed", "workflow.failed", "diagnostic",
  ]);
  assert.match(records.at(-1).message, /UNKNOWN_ERROR/);
});

test("rapport : la CLI sépare les réponses du rapport et peut aussi émettre la trace", async (t) => {
  const saved = [process.env.ORCHEFLOW_EXECUTION_REPORT, process.env.ORCHEFLOW_OBSERVABILITY];
  t.after(() => {
    for (const [index, key] of ["ORCHEFLOW_EXECUTION_REPORT", "ORCHEFLOW_OBSERVABILITY"].entries()) {
      const value = saved[index];
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });
  process.env.ORCHEFLOW_EXECUTION_REPORT = "1";
  delete process.env.ORCHEFLOW_OBSERVABILITY;
  const stderr = t.mock.method(console, "error", () => {});
  const stdout = t.mock.method(console, "log", () => {});

  const success = await main(["Tâche privée"], (task, signal, onEvent) => createOrchestrator({
    callCodex: async () => "Production privée",
    callClaude: async () => "Critique privée",
    onEvent,
  })(task, signal));
  assert.equal(success, 0);
  assert.equal(stdout.mock.callCount(), 3);
  const records = () => stderr.mock.calls.map(({ arguments: args }) => JSON.parse(String(args[0])));
  assert.deepEqual(records().map(({ type }) => type), ["execution.report"]);
  assert.equal(records()[0].status, "succeeded");
  assert.doesNotMatch(JSON.stringify(records()), /privée/);

  process.env.ORCHEFLOW_OBSERVABILITY = "1";
  stderr.mock.resetCalls();
  stdout.mock.resetCalls();
  const cancelled = await main(["Tâche"], (task, signal, onEvent) => createOrchestrator({
    async callCodex() { throw new WorkflowCancelledError(); },
    callClaude: () => assert.fail(),
    onEvent,
  })(task, signal));
  assert.equal(cancelled, 130);
  assert.equal(stdout.mock.callCount(), 0);
  const combined = records();
  assert.deepEqual(combined.map(({ type }) => type), [
    "workflow.started", "stage.started", "stage.failed", "workflow.failed", "diagnostic", "execution.report",
  ]);
  assert.equal(combined.at(-1).runId, combined[0].runId);
  assert.equal(combined.at(-1).status, "cancelled");
});

test("UI : ouvre les CLI simulées dans le projet sans shell et conserve leurs restrictions", windowsOnly, async (t) => {
  const { cwd, env } = makeFixture(t);
  writeFileSync(env.ORCHEFLOW_TEST_FIXTURE, `
const fs = require("node:fs");
const args = process.argv.slice(2);
const result = JSON.stringify({ cwd: process.cwd(), args, stdin: fs.readFileSync(0).toString("base64"),
  cloudMcp: process.env.ENABLE_CLAUDEAI_MCP_SERVERS });
console.log(args.includes("--output-format") ? JSON.stringify({ result }) : result);
`);
  const target = { file: process.execPath, prefix: [env.ORCHEFLOW_TEST_FIXTURE], cwd };
  const claude = JSON.parse(await callClaude(prompt, undefined, 5000, undefined, target));
  assert.equal(claude.cwd, cwd);
  assert.equal(claude.args[claude.args.indexOf("--tools") + 1], "");
  assert.ok(claude.args.includes("--strict-mcp-config"));
  assert.equal(claude.cloudMcp, "false");
  assert.equal(claude.stdin, Buffer.from(prompt).toString("base64"));
  const writableClaude = JSON.parse(await callClaude(prompt, undefined, 5000, undefined, target, "workspace-write"));
  assert.equal(writableClaude.cwd, cwd);
  assert.equal(writableClaude.args[writableClaude.args.indexOf("--tools") + 1], "Read,Edit,Write,Glob,Grep");
  assert.equal(writableClaude.args[writableClaude.args.indexOf("--permission-mode") + 1], "acceptEdits");
  assert.ok(writableClaude.args.includes("--restricted"));
  assert.ok(writableClaude.args.includes("--strict-mcp-config"));
  assert.equal(writableClaude.args.some((arg: string) => arg.toLowerCase().includes("bash")), false);
  const codex = JSON.parse(await callCodex(prompt, undefined, async () =>
    '[mcp_servers.fixture]\ncommand="fixture"', 5000, undefined, target));
  assert.equal(codex.cwd, cwd);
  assert.ok(codex.args.includes("read-only"));
  assert.equal(codex.args.includes("workspace-write"), false);
  assert.ok(codex.args.includes("--skip-git-repo-check"));
  assert.ok(codex.args.includes("mcp_servers.fixture.enabled=false"));
  assert.equal(codex.stdin, Buffer.from(prompt).toString("base64"));
  const writableCodex = JSON.parse(await callCodex(prompt, undefined, emptyCodexConfig, 5000, undefined, target, "workspace-write"));
  assert.equal(writableCodex.cwd, cwd);
  assert.ok(writableCodex.args.includes("workspace-write"));
  assert.equal(writableCodex.args.includes("danger-full-access"), false);
});

test("Codex : le transport HTTPS respecte un fournisseur choisi par l’utilisateur", async (t) => {
  const usesHttps = async (config: string) => {
    let command = "";
    const { child, launch, started } = fakeChild(t);
    const result = callCodex(prompt, replaceSpawn((file, args, options) => { command = args.join(" "); return launch(file, args, options); }), async () => config, 5000);
    await started;
    child.stdout.write("ok");
    child.emit("close", 0);
    await result;
    return command.includes("model_provider=orcheflow_https");
  };
  assert.equal(await usesHttps(""), true);
  assert.equal(await usesHttps('model_provider = "openai"'), true);
  assert.equal(await usesHttps('[profiles.local]\nmodel_provider = "ollama"'), true, "un profil inactif ne compte pas");
  assert.equal(await usesHttps('model_provider = "ollama"'), false);
  assert.equal(await usesHttps('openai_base_url = "http://127.0.0.1:1/v1"'), false);
  assert.equal(await usesHttps('profile = "local"\n[profiles.local]\nmodel_provider = "ollama"'), false);
});

test("connexion perdue : un silence de 2 min après une coupure arrête Codex, sauf si l’appel reprend", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const cut = JSON.stringify({ type: "error", message: "Reconnecting... 2/5 (stream disconnected before completion)" }) + "\n";
  const line = (item: object, type = "item.completed") => JSON.stringify({ type, item }) + "\n";
  const start = async (...output: string[]) => {
    const fake = fakeChild(t);
    const settled = t.mock.fn();
    const result = callCodex(prompt, fake.launch, async () => "", 600_000, undefined, undefined, "workspace-write", () => {});
    result.then(settled, settled);
    await fake.started;
    for (const data of output) fake.child.stdout.write(data);
    await new Promise(setImmediate);
    return { ...fake, result, settled };
  };
  const waiting = JSON.stringify({ type: "error", message: "Reconnecting... waiting for network (Connection failed)" }) + "\n";
  const stalled = await start(waiting);
  const resumed = await start(cut, line({ type: "agent_message", text: "Fini" }));
  const acted = await start(line({ type: "file_change" }, "item.started"), cut);
  Object.assign(stalled.child, { pid: -1, exitCode: 0 });
  t.mock.timers.tick(60_000);
  stalled.child.stdout.write(waiting);
  await new Promise(setImmediate);
  t.mock.timers.tick(59_999);
  assert.equal(stalled.child.stdin.destroyed, false);
  t.mock.timers.tick(1);
  stalled.child.emit("close", 0);
  await assert.rejects(stalled.result, { code: "NETWORK_ERROR", launcherTermination: "confirmed" });
  await new Promise(setImmediate);
  assert.equal(resumed.settled.mock.callCount(), 0);
  assert.equal(acted.settled.mock.callCount(), 0, "une écriture commencée n’est pas interrompue");
  for (const { child } of [resumed, acted]) child.emit("close", 0);
  assert.equal(await resumed.result, "Fini");
  await assert.rejects(acted.result, { code: "INVALID_RESPONSE" });
});

test("connexion perdue : Codex qui abandonne ses reconnexions est distingué d’un échec du processus", async (t) => {
  const reconnecting = { type: "error", message: "Reconnecting... 5/5 (cause inconnue)" };
  for (const [message, code, before] of [
    ["stream disconnected before completion: secret", "NETWORK_ERROR"], ["autre échec", "PROCESS_FAILED"],
    ["autre échec", "NETWORK_ERROR", reconnecting], ["unexpected status 401", "PROCESS_FAILED", reconnecting],
  ] as const) {
    const { child, launch, started } = fakeChild(t);
    const result = callCodex(prompt, launch, async () => "", 5000, undefined, undefined, "read-only", () => {});
    await started;
    if (before) child.stdout.write(JSON.stringify(before) + "\n");
    child.stdout.write(JSON.stringify({ type: "turn.failed", error: { message } }) + "\n");
    await new Promise(setImmediate);
    child.emit("close", 1);
    await assert.rejects(result, { code, exitCode: 1 });
  }
});
