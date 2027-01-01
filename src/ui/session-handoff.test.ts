import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

// Processus réels : serveur et terminal tels que lancés par npm, avec les agents simulés de --demo-bug.
const demos = new URL("../../demos/persistence-bug/", import.meta.url);
const { findBrowser } = await import(new URL("browser.js", demos).href);
const { prepareDemo } = await import(new URL("prepare.js", demos).href);
const script = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const symptom = "Quand j’ajoute un article à la liste et que je recharge la page, il disparaît.";
const permissions = { write: true, commands: true, install: true };
const agents = [{ id: "a1", name: "Alice", description: "", provider: "Claude", model: "", instructions: "", role: { name: "Développeur", description: "", instructions: "Travaille avec soin." } }];

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close(); await once(probe, "close");
  return port;
}

function setup(t: TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "orcheflow relais ")));
  const root = join(base, "liste"); const home = join(base, "home");
  prepareDemo(root);
  const children = new Set<ChildProcess>();
  const launch = (args: string[], env: NodeJS.ProcessEnv = {}) => {
    const child = spawn(process.execPath, ["--import", "tsx", ...args], { env: { ...process.env, ORCHEFLOW_HOME: home, INIT_CWD: root, ORCHEFLOW_PROJECTS: JSON.stringify({ Liste: root }), ...env }, stdio: ["ignore", "pipe", "pipe"] });
    children.add(child);
    child.once("close", () => children.delete(child));
    child.stdout!.setEncoding("utf8"); child.stderr!.setEncoding("utf8");
    return child;
  };
  const kill = async (child: ChildProcess) => { if (children.has(child)) { child.kill("SIGKILL"); await once(child, "close"); } };
  t.after(async () => {
    for (const child of [...children]) await kill(child);
    rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const startCli = (args: string[], env?: NodeJS.ProcessEnv) => launch([script("../index.ts"), "--team", ...args], env);
  const cli = async (...args: string[]) => {
    const child = startCli(args);
    let out = ""; let err = "";
    child.stdout!.on("data", (chunk) => { out += chunk; }); child.stderr!.on("data", (chunk) => { err += chunk; });
    const [code] = await once(child, "close");
    return { code, out, err };
  };
  async function serve() {
    const port = await freePort();
    const child = launch([script("start.ts"), "--demo-bug"], { ORCHEFLOW_UI_PORT: String(port) });
    child.stderr!.resume();
    await once(child.stdout!, "data");
    const origin = `http://127.0.0.1:${port}`;
    const get = async (path: string) => await (await fetch(`${origin}${path}`)).json() as any;
    const post = (path: string, body: object) => fetch(`${origin}${path}`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) });
    const run = async (extra: object = {}) => {
      const response = await post("/api/run", { projectId: "1", message: symptom, history: [], mode: "team", allowCodexWrite: false, agents, permissions, maxCalls: 10, maxCycles: 1, ...extra });
      assert.equal(response.status, 200, await response.clone().text());
      return (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
    };
    return { get, post, run, origin, stop: () => kill(child) };
  }
  return { root, home, cli, startCli, kill, serve, at: (path: string) => readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n") };
}
const fixed = /items = nextItems;\n\s+errorMessage\.textContent = saveItems/;

describe("relais entre le web et le terminal", { concurrency: 2, skip: !findBrowser() && "Chrome ou Edge est absent" }, () => {
test("web → arrêt du serveur → terminal → web", async (t) => {
  const { root, cli, serve, at } = setup(t);
  const first = await serve();
  const { proposal } = (await first.run()).at(-1).result;
  await first.stop();
  await assert.rejects(fetch(first.origin));
  assert.doesNotMatch(at("public/app.js"), fixed);

  const id = proposal.id.slice(0, 8);
  assert.match((await cli("list")).out, new RegExp(`${id}.*terminée, web, 0/2`));
  const checks = (await cli("checks", id)).out;
  assert.match(checks, /échec attendu, le bug est reproduit[\s\S]*l’article a disparu après le rechargement/);
  assert.match(checks, /Après la correction : réussite/);
  assert.match((await cli("diff", id)).out, /public\/app\.js[\s\S]*^\+ {2}items = nextItems;$/m);
  const applied = await cli("apply", id, "public/app.js");
  assert.equal(applied.code, 0, applied.err);
  assert.match(at("public/app.js"), fixed);
  assert.equal(existsSync(join(root, "test/persistence.test.js")), false);

  const second = await serve();
  const session = await second.get(`/api/session?id=${proposal.id}`);
  assert.equal(session.state, "completed");
  assert.deepEqual(session.result.proposal.files.map(({ path, decision }: any) => [path, decision]), [["public/app.js", "applied"], ["test/persistence.test.js", "pending"]]);
  assert.equal(session.result.reproduction.after.status, "passed");
  const again = await (await second.post("/api/proposal/apply", { id: proposal.id, path: "public/app.js" })).json() as any;
  assert.deepEqual([again.decision, again.already], ["applied", true]);
});

test("terminal tué pendant la correction → application partielle → reprise dans le web", async (t) => {
  const { home, cli, startCli, kill, serve, at } = setup(t);
  assert.equal((await cli("permissions", "allow", "write", "commands", "install")).code, 0);
  const working = startCli(["start", symptom, "--demo-bug", "--provider", "claude"], { ORCHEFLOW_DEMO_DELAY_MS: "1200" });
  working.stdout!.resume(); working.stderr!.resume();
  const sessions = join(home, "sessions");
  const stored = () => { try { return JSON.parse(readFileSync(join(sessions, readdirSync(sessions)[0], "session.json"), "utf8")); } catch { return undefined; } };
  const writing = (session: any) => session?.missions.some(({ kind, status }: any) => kind === "write" && status === "started");
  const deadline = Date.now() + 60_000;
  while (!writing(stored())) { assert.ok(Date.now() < deadline && working.exitCode === null, "la correction aurait dû commencer"); await sleep(50); }
  await kill(working);

  const { id } = stored();
  const shown = (await cli("show", id)).out;
  assert.match(shown, /^interrompue/m);
  assert.match(shown, /\[interrompue\] Corriger l’enregistrement/);
  assert.match(shown, /\[terminée\] Reproduire/);
  assert.match((await cli("checks", id)).out, /échec attendu, le bug est reproduit/);
  assert.equal((await cli("apply", id, "test/persistence.test.js")).code, 0);

  const web = await serve();
  assert.deepEqual((await web.get("/api/permissions?projectId=1")).permissions, permissions);
  const listed = (await web.get("/api/sessions")).sessions[0];
  assert.deepEqual([listed.id, listed.origin, listed.state, listed.applied], [id, "terminal", "interrupted", 1]);
  const lines = await web.run({ sessionId: id });
  const { result } = lines.at(-1);
  assert.equal(result.status, "succeeded", result.final);
  assert.ok(!lines.some(({ type }) => type === "team.analysis"), "la reprise ne relance pas l’analyse");
  assert.ok(!lines.some(({ type, kind, status }) => type === "team.mission" && kind === "reproduce" && status === "started"), "la reproduction établie n’est pas refaite");
  assert.equal(result.reproduction.after.status, "passed");
  assert.equal((await web.post("/api/proposal/apply", { id, path: "public/app.js" })).status, 200);
  assert.match(at("public/app.js"), fixed);
  assert.match((await cli("show", id)).out, /^terminée[\s\S]*\[appliqué\] public\/app\.js/m);
});
});
