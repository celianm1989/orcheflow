import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { Connect } from "./agent-link.js";
import type { ProposedFile } from "./isolated-workspace.js";
import { createNarrator } from "./progress.js";
import { acquireProjectLock, lockOwner, projectKey } from "./project-lock.js";
import { createSessionStore, sessionView, type Session } from "./session-store.js";
import { safeText } from "./team-cli.js";
import { runTeamSession } from "./team-session.js";

const entry = fileURLToPath(new URL("index.ts", import.meta.url));
const agents = [{ id: "a1", name: "Alice", description: "", provider: "Claude" as const, model: "", instructions: "", roleDescription: "", role: { name: "Développeur", instructions: "Travaille avec soin." } }];
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

function folders(t: TestContext) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "orcheflow sessions ")));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const root = join(base, "projet"); const home = join(base, "home");
  mkdirSync(root);
  const put = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
  const at = (path: string) => readFileSync(join(root, path), "utf8");
  const store = createSessionStore(home);
  const cli = async (...args: string[]) => {
    const child = spawn(process.execPath, ["--import", "tsx", entry, "--team", ...args], { env: { ...process.env, ORCHEFLOW_HOME: home, INIT_CWD: root }, stdio: ["ignore", "pipe", "pipe"] });
    let out = ""; let err = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { out += chunk; }); child.stderr.setEncoding("utf8").on("data", (chunk) => { err += chunk; });
    const [code] = await once(child, "close");
    return { code, out, err };
  };
  return { base, root, home, store, put, at, cli };
}
type Folders = ReturnType<typeof folders>;

/** Session terminée qui propose un fichier modifié et un fichier ajouté. */
async function proposal({ root, store, put }: Folders): Promise<Session> {
  put("a.js", "ancien\n");
  const session = store.create({ origin: "web", message: "Corrige la liste", project: { name: "projet", root }, folder: root, agents, providers: ["Claude"], permissions: { write: true, commands: true, install: false }, maxCalls: 10, maxCycles: 1 });
  const contents: Record<string, string> = { "a.js": "nouveau\n", "test/b.js": "test\n" };
  const common = { additions: 1, binary: false, truncated: false };
  const files: ProposedFile[] = [
    { ...common, path: "a.js", status: "modified", deletions: 1, diff: "@@ -1 +1 @@\n-ancien\n+nouveau\n", before: sha("ancien\n"), result: sha("nouveau\n") },
    { ...common, path: "test/b.js", status: "added", deletions: 0, diff: "@@ -0,0 +1 @@\n+test\n", result: sha("test\n") }];
  await store.publish(session, files, async (path) => Buffer.from(contents[path]));
  Object.assign(session, { state: "completed", isolated: true, requestKind: "bugfix", checks: [{ script: "test", status: "passed", exitCode: 0, durationMs: 1200, output: "1 test réussi" }],
    result: { status: "succeeded", delivery: "verified", final: "Corrigé.", limitations: [], correctionCycles: 0 } });
  await store.save(session);
  return session;
}
const decisions = (session?: Session) => session?.files.map(({ path, decision }) => [path, decision]);

describe("sessions partagées", { concurrency: 3 }, () => {
test("le terminal liste, affiche, puis applique un fichier choisi sans toucher aux autres", async (t) => {
  const f = folders(t); const { id } = await proposal(f); const short = id.slice(0, 8);
  const list = await f.cli("list");
  assert.match(list.out, new RegExp(`${short}.*terminée, web, 0/2`));
  assert.match((await f.cli("checks", short)).out, /npm run test : réussite[\s\S]*1 test réussi/);
  const diff = await f.cli("diff", short, "a.js");
  assert.match(diff.out, /-ancien\n\+nouveau/);
  assert.doesNotMatch(diff.out, /b\.js/);
  const wrong = await f.cli("apply", short, "a.js", "inconnu.js");
  assert.equal(wrong.code, 2);
  assert.equal(f.at("a.js"), "ancien\n");
  const applied = await f.cli("apply", short, "a.js");
  assert.equal(applied.code, 0, applied.err);
  assert.equal(f.at("a.js"), "nouveau\n");
  assert.equal(existsSync(join(f.root, "test/b.js")), false);
  assert.deepEqual(decisions(await f.store.view(id)), [["a.js", "applied"], ["test/b.js", "pending"]]);
});

test("deux processus appliquent la même proposition : une seule écriture, et l'édition suivante est préservée", async (t) => {
  const f = folders(t); const { id } = await proposal(f);
  const results = await Promise.all([f.cli("apply", id, "a.js"), f.cli("apply", id, "a.js")]);
  assert.deepEqual(results.map(({ code }) => code), [0, 0], results.map(({ err }) => err).join());
  assert.equal(results.filter(({ out }) => /déjà appliqué/.test(out)).length, 1);
  f.put("a.js", "nouveau, puis retouché\n");
  const again = await f.cli("apply", id, "a.js");
  assert.match(again.out, /déjà appliqué, rien n’a été réécrit/);
  assert.equal(f.at("a.js"), "nouveau, puis retouché\n");
  assert.equal((await f.store.view(id))?.files[0].decision, "applied");
});

test("un fichier modifié entre-temps est un conflit, pour le terminal comme pour le web", async (t) => {
  const f = folders(t); const { id } = await proposal(f);
  f.put("a.js", "édité\n");
  const result = await f.cli("apply", id, "--all");
  assert.equal(result.code, 1);
  assert.match(result.err, /a\.js.*Votre version est conservée/);
  assert.equal(f.at("a.js"), "édité\n");
  assert.equal(f.at("test/b.js"), "test\n");
  assert.equal((await f.store.apply(id, "a.js", "web")).value, "conflict");
  assert.equal(f.at("a.js"), "édité\n");
});

test("une écriture non enregistrée avant l'arrêt est reconnue, et une édition ultérieure n'est pas écrasée", async (t) => {
  const f = folders(t); const { id } = await proposal(f);
  const file = join(f.home, "sessions", id, "session.json");
  const before = readFileSync(file);
  await f.store.apply(id, "a.js", "web");
  writeFileSync(file, before); // Arrêt après l'écriture du fichier, avant celle de la session.
  assert.equal((await f.store.read(id))?.files[0].decision, "pending");
  const again = await f.cli("apply", id, "a.js");
  assert.match(again.out, /déjà appliqué/);
  writeFileSync(file, before);
  f.put("a.js", "nouveau, puis retouché\n");
  assert.equal((await f.cli("apply", id, "a.js")).code, 1);
  assert.equal(f.at("a.js"), "nouveau, puis retouché\n");
});

test("le diff reste lisible pendant qu'une autre interface travaille, mais rien ne peut être écrit", async (t) => {
  const f = folders(t); const { id } = await proposal(f);
  const reserved = await acquireProjectLock(projectKey(f.root), { interface: "web", operation: "run", sessionId: "autre" });
  assert.ok("lock" in reserved);
  try {
    const [diff, apply, refuse] = await Promise.all([f.cli("diff", id), f.cli("apply", id, "a.js"), f.cli("refuse", id)]);
    assert.equal(diff.code, 0);
    assert.match(diff.out, /\+nouveau/);
    assert.deepEqual([apply.code, refuse.code], [1, 1]);
    assert.match(apply.err, /L’interface web travaille déjà sur ce projet/);
    assert.equal(f.at("a.js"), "ancien\n");
  } finally { await reserved.lock.release(); }
  assert.equal((await f.cli("apply", id, "a.js")).code, 0);
});

test("une exécution sans processus vivant est interrompue, et le verrou d'un processus tué est libéré", async (t) => {
  const f = folders(t); const session = await proposal(f);
  const agent = { id: "a1", name: "Alice", provider: "Claude" as const, role: "Développeur" };
  Object.assign(session, { state: "running", missions: [{ run: 1, id: "M1", title: "Corriger", kind: "write", agent, status: "started" }] });
  delete session.result;
  await f.store.save(session);
  const holder = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `const { acquireProjectLock, projectKey } = await import(${JSON.stringify(new URL("project-lock.ts", import.meta.url).href)});
     await acquireProjectLock(projectKey(${JSON.stringify(f.root)}), { interface: "terminal", operation: "run", sessionId: ${JSON.stringify(session.id)} }); console.log("pris"); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "inherit"] });
  await once(holder.stdout, "data");
  assert.equal((await lockOwner(projectKey(f.root)))?.interface, "terminal");
  const running = (await f.store.view(session.id))!;
  assert.equal(running.state, "running");
  assert.equal(sessionView(running).result?.proposal?.files.length, 2);
  holder.kill("SIGKILL"); await once(holder, "close");
  const stopped = (await f.store.view(session.id))!;
  assert.deepEqual([stopped.state, stopped.missions[0].status], ["interrupted", "interrupted"]);
  assert.match((await f.cli("show", session.id)).out, /\[interrompue\] Corriger/);
});

test("les permissions accordées dans le terminal sont celles du dossier, et se retirent", async (t) => {
  const f = folders(t);
  assert.equal((await f.cli("permissions", "allow", "commands")).code, 2);
  assert.equal(await f.store.permissions(f.root), undefined);
  await f.cli("permissions", "allow", "write", "commands");
  assert.deepEqual(await f.store.permissions(f.root), { write: true, commands: true, install: false });
  await f.cli("permissions", "deny");
  assert.deepEqual(await f.store.permissions(f.root), { write: false, commands: false, install: false });
});

test("reprise après application partielle et édition : l'appliqué reste, l'édition devient le nouveau départ", async (t) => {
  const f = folders(t); const { root, store } = f;
  for (const name of ["a", "b", "c"]) f.put(`${name}.js`, `${name} ancien\n`);
  const git = (...args: string[]) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", "-c", "user.name=T", "-c", "user.email=t@example.invalid", ...args], { cwd: root, stdio: "pipe" });
  git("init", "--quiet"); git("add", "--all"); git("commit", "--quiet", "-m", "départ");
  let second = false;
  const seen: string[] = [];
  const connect: Connect = (project) => {
    const call = async (prompt: string) => {
      const reply = (status: string, extra = {}) => JSON.stringify({ status: "done", summary: "Fait", result: "Fait.", items: [{ id: "E1", status, evidence: "Preuve" }], ...extra });
      if (prompt.includes("Étape : analyse de la demande")) {
        assert.equal(second, false, "la reprise ne relance pas l'analyse");
        return JSON.stringify({ requestKind: "build", items: [{ id: "E1", type: "feature", text: "Fichiers à jour" }], missions: [{ id: "M1", agentId: "a1", title: "Écrire", mission: "Écris.", kind: "write", items: ["E1"] }] });
      }
      if (prompt.includes("Étape : mission de réalisation")) {
        if (second) seen.push(...["a", "b", "c"].map((name) => readFileSync(join(project.root, `${name}.js`), "utf8")));
        else for (const name of ["a", "b", "c"]) writeFileSync(join(project.root, `${name}.js`), `${name} nouveau\n`);
        return reply(second ? "met" : "unmet");
      }
      return reply(second ? "met" : "unmet");
    };
    return { Codex: call, Claude: call };
  };
  const environment = { store, connect, available: ["Claude"] as const, retryDelaysMs: [], askUser: async () => { throw new Error("aucune question attendue"); },
    narrator: createNarrator("fr", () => {}), write: () => {}, onUnconfirmedWrite: () => {}, signal: new AbortController().signal };
  const session = store.create({ origin: "terminal", message: "Mets les fichiers à jour", project: { name: "projet", root }, folder: root, agents, providers: [], permissions: { write: true, commands: false, install: false }, maxCalls: 6, maxCycles: 0 });
  await runTeamSession(session, { agents, history: [] }, environment);
  assert.equal(session.state, "partial");
  assert.deepEqual(decisions(await store.view(session.id)), [["a.js", "pending"], ["b.js", "pending"], ["c.js", "pending"]]);

  await store.apply(session.id, "a.js", "terminal");
  f.put("b.js", "b édité\n");
  second = true;
  const reloaded = (await createSessionStore(f.home).read(session.id))!;
  const result = await runTeamSession(reloaded, { agents, history: [] }, environment);
  assert.deepEqual(seen.slice(0, 3), ["a nouveau\n", "b édité\n", "c nouveau\n"]);
  assert.ok(result.limitations.some((text) => /b\.js/.test(text) && /Votre version est conservée/.test(text)), result.final);
  assert.deepEqual(decisions(await store.view(session.id)), [["a.js", "applied"], ["c.js", "pending"]]);
  assert.equal(f.at("b.js"), "b édité\n");
  assert.equal(f.at("c.js"), "c ancien\n");
});
});

test("un contenu ne peut ni piloter le terminal, ni inverser l'affichage d'un diff", () => {
  assert.equal(safeText("+\x1b[2Ja\x07b\u202ec\r\nd\te"), "+\\u001b[2Ja\\u0007b\\u202ec\nd\te");
});
