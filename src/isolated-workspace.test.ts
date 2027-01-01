import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, test, type TestContext } from "node:test";
import { applyChange, isolateWorkspace, type IsolatedWorkspace, type ProposedFile } from "./isolated-workspace.js";
import { confinedEnvironment, parseTestTarget, runTargetedTest, targetedTestArguments } from "./project-checks.js";
import { exploreProject, parseExploreRequests, readProjectContext } from "./project-context.js";

function folder(t: TestContext, files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "orcheflow copie test ")));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); }
  return root;
}
const git = (root: string, ...args: string[]) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", "-c", "user.name=T", "-c", "user.email=t@example.invalid", ...args], { cwd: root, stdio: "pipe", encoding: "utf8" });
function repository(t: TestContext, files: Record<string, string>): string {
  const root = folder(t, files);
  git(root, "init", "--quiet"); git(root, "add", "--all"); git(root, "commit", "--quiet", "-m", "départ");
  return root;
}
async function isolate(t: TestContext, root: string): Promise<IsolatedWorkspace> {
  const copy = await isolateWorkspace(root);
  assert.ok(copy && !("problem" in copy));
  t.after(() => copy.dispose());
  return copy;
}

describe("copie isolée et outils d'investigation", { concurrency: 4 }, () => {
  test("la copie reflète l'état réel : modifications, fichiers non suivis et suppressions, sans secrets ni fichiers ignorés", async (t) => {
    const root = repository(t, { ".gitignore": "ignore/\n", "a.js": "1\n", "b.js": "1\n", "parti.js": "1\n" });
    writeFileSync(join(root, "a.js"), "modifié\n");
    writeFileSync(join(root, "indexe.js"), "indexé\n"); git(root, "add", "indexe.js");
    writeFileSync(join(root, "nouveau.js"), "non suivi\n");
    writeFileSync(join(root, ".env"), "CLE=1\n");
    mkdirSync(join(root, "ignore")); writeFileSync(join(root, "ignore/x.js"), "x");
    unlinkSync(join(root, "parti.js"));
    const status = git(root, "status", "--porcelain");
    const copy = await isolate(t, root);
    const read = (path: string) => readFileSync(join(copy.root, path), "utf8");
    assert.deepEqual([read("a.js"), read("b.js"), read("indexe.js"), read("nouveau.js")], ["modifié\n", "1\n", "indexé\n", "non suivi\n"]);
    for (const path of ["parti.js", ".env", "ignore/x.js", ".git"]) assert.equal(existsSync(join(copy.root, path)), false, path);
    assert.deepEqual([...copy.omitted], [".env"]);
    assert.equal(git(root, "status", "--porcelain"), status);
    assert.deepEqual(await copy.diff(["a.js", "nouveau.js"]), []);
  });

  test("le diff montre ajouts et suppressions ; l'application respecte une édition faite entre-temps", async (t) => {
    const root = repository(t, { "a.js": "un\ndeux\n", "b.js": "b\n", "c.js": "c\n", "d.js": "d\n" });
    const copy = await isolate(t, root);
    writeFileSync(join(copy.root, "a.js"), "un\ntrois\n");
    writeFileSync(join(copy.root, "b.js"), "b2\n");
    unlinkSync(join(copy.root, "c.js")); unlinkSync(join(copy.root, "d.js"));
    mkdirSync(join(copy.root, "neuf")); writeFileSync(join(copy.root, "neuf/e.js"), "e\n");
    const apply = async (file: ProposedFile) => applyChange(root, file, await copy.content(file.path), "essai");
    const files = await copy.diff(["a.js", "b.js", "c.js", "d.js", "neuf/e.js"]);
    const [a, b, c, d, e] = files;
    assert.deepEqual(files.map(({ status, additions, deletions }) => [status, additions, deletions]), [["modified", 1, 1], ["modified", 1, 1], ["deleted", 0, 1], ["deleted", 0, 1], ["added", 1, 0]]);
    assert.match(a.diff, /^-deux$/m); assert.match(a.diff, /^\+trois$/m);
    writeFileSync(join(root, "b.js"), "édition\n");
    writeFileSync(join(root, "d.js"), "édition\n");
    assert.deepEqual(await Promise.all([a, b, c, d, e].map(apply)), ["applied", "conflict", "applied", "conflict", "applied"]);
    assert.equal(readFileSync(join(root, "a.js"), "utf8"), "un\ntrois\n");
    assert.equal(readFileSync(join(root, "b.js"), "utf8"), "édition\n");
    assert.equal(readFileSync(join(root, "d.js"), "utf8"), "édition\n");
    assert.equal(existsSync(join(root, "c.js")), false);
    assert.equal(readFileSync(join(root, "neuf/e.js"), "utf8"), "e\n");
    // Un fichier supprimé par le développeur n'est pas recréé, et un contenu différent du diff affiché n'est pas appliqué.
    unlinkSync(join(root, "b.js"));
    assert.equal(await apply(b), "conflict");
    writeFileSync(join(copy.root, "b.js"), "autre contenu\n");
    await assert.rejects(apply(b));
    await assert.rejects(apply({ ...a, path: "../dehors.js" }));
  });

  test("hors d'un dépôt Git, aucune copie n'est proposée", async (t) => {
    assert.equal(await isolateWorkspace(folder(t, { "a.js": "1" })), undefined);
  });

  test("l'investigation trouve un fichier absent du contexte et respecte les exclusions", async (t) => {
    const files: Record<string, string> = { "lib/deep/persist.js": Array.from({ length: 400 }, (_, index) => `ligne ${index + 1}`).join("\n") + "\nfunction enregistrer() {}\n", ".env": "enregistrer=secret", "node_modules/x/i.js": "enregistrer", "api-token.txt": "enregistrer" };
    for (let index = 0; index < 30; index++) files[`src/f${index}.js`] = `export const n = ${index};\n`;
    const root = folder(t, files);
    const outside = folder(t, { "prive.js": "enregistrer dehors" });
    let linked = true;
    try { symlinkSync(outside, join(root, "lien"), "junction"); } catch { linked = false; }
    const context = await readProjectContext(root, "Quand je recharge la page, l’article disparaît.");
    assert.ok(!context.documents.some(({ path }) => path === "lib/deep/persist.js"));
    const requests = parseExploreRequests([{ type: "search", query: "enregistrer" }, { type: "read", path: "lib/deep/persist.js", startLine: 399, endLine: 401 },
      { type: "read", path: ".env", startLine: 1, endLine: 5 }, { type: "read", path: "../dehors.js", startLine: 1, endLine: 5 }, { type: "read", path: linked ? "lien/prive.js" : "absent.js", startLine: 1, endLine: 5 }]);
    const [found, lines, ...refused] = await exploreProject(root, requests);
    assert.ok(found.type === "search" && lines?.type === "read");
    assert.deepEqual(found.matches.map(({ path, line }) => [path, line]), [["lib/deep/persist.js", 401]]);
    assert.match(lines.text, /function enregistrer/);
    for (const result of refused) assert.ok(result.type === "read" && result.error && !result.text, JSON.stringify(result));
  });

  test("le test ciblé n'accepte que des arguments structurés", () => {
    for (const file of ["../x.test.js", "C:/x.test.js", "--eval=1", "a\0.test.js", "/etc/x.test.js"]) assert.equal(parseTestTarget({ file, expectedFailure: "x" }), undefined, file);
    assert.equal(parseTestTarget({ file: "test/a.test.js" }), undefined);
    const args = targetedTestArguments(".", "node --test", { file: "test/a.test.js", name: "a & b (c)" })!;
    assert.ok(args.includes("test/a.test.js"));
    assert.ok(args.some((value) => value.includes("a & b \\(c\\)")), args.join(" "));
  });

  const project = (body: string) => ({ "package.json": JSON.stringify({ type: "module", scripts: { test: "node --test" } }), "test/x.test.js": `import test from 'node:test';\nimport assert from 'node:assert/strict';\n${body}\n` });
  const target = { file: "test/x.test.js", expectedFailure: "attendu" };

  test("le code exécuté n'écrit que dans la copie, ne joint que ce poste et ne voit pas les identifiants", async (t) => {
    const outside = join(folder(t, {}), "dehors.txt");
    const root = repository(t, project(`
      import { writeFileSync } from 'node:fs'; import net from 'node:net'; import http from 'node:http';
      test('limites', async () => {
        writeFileSync('dedans.txt', 'ok');
        let write; try { writeFileSync(${JSON.stringify(outside)}, 'x'); } catch (error) { write = error.code; }
        const network = await new Promise((resolve) => net.connect(80, '192.0.2.1').on('error', (error) => resolve(error.message)).on('connect', () => resolve('joint')));
        const server = http.createServer((_, response) => response.end('local')).listen(0, '127.0.0.1');
        await new Promise((resolve) => server.on('listening', resolve));
        const local = await (await fetch('http://127.0.0.1:' + server.address().port)).text(); server.closeAllConnections(); server.close();
        console.log('BILAN ' + JSON.stringify({ write, network, local, keys: Object.keys(process.env).filter((name) => /token|api_key|claude/i.test(name)) }));
        assert.fail('attendu');
      });`));
    const copy = await isolate(t, root);
    const { check, expectedFailureFound } = await runTargetedTest(copy.root, target, undefined, copy.confinement);
    assert.equal(expectedFailureFound, true, check.output);
    const summary = JSON.parse(/BILAN (\{.*\})/.exec(check.output)![1]);
    assert.deepEqual(summary, { write: "ERR_ACCESS_DENIED", network: "Réseau non autorisé par Orcheflow : 192.0.2.1", local: "local", keys: [] });
    assert.equal(existsSync(outside), false);
    assert.equal(existsSync(join(copy.root, "dedans.txt")), true);
  });

  test("les variables d'identification sont retirées de l'environnement confiné", () => {
    const env = confinedEnvironment({ writable: [tmpdir()], temporary: tmpdir() }, { PATH: "p", OPENAI_API_KEY: "x", ANTHROPIC_API_KEY: "x", GITHUB_TOKEN: "x", CLAUDECODE: "1", NODE_TEST_CONTEXT: "child-v8", NODE_OPTIONS: "--inspect" });
    assert.equal(env.PATH, "p");
    for (const name of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GITHUB_TOKEN", "CLAUDECODE", "NODE_TEST_CONTEXT"]) assert.equal(name in env, false, name);
    assert.doesNotMatch(env.NODE_OPTIONS!, /inspect/);
  });

  test("le test ciblé s'arrête au délai et à l'annulation", async (t) => {
    const { root, confinement } = await isolate(t, repository(t, project("test('long', () => new Promise((resolve) => setTimeout(resolve, 60000)));")));
    const started = Date.now();
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 1500);
    const [late, cancelled] = await Promise.all([runTargetedTest(root, target, undefined, confinement, 1500), runTargetedTest(root, target, controller.signal, confinement)]);
    assert.equal(late.check.status, "timed-out");
    assert.equal(cancelled.check.status, "cancelled");
    assert.ok(Date.now() - started < 20_000);
  });

  test("un échec pour une autre raison ne vaut pas reproduction", async (t) => {
    const { root, confinement } = await isolate(t, repository(t, project("import './absent.js';\ntest('x', () => assert.fail('attendu'));")));
    const { check, expectedFailureFound } = await runTargetedTest(root, target, undefined, confinement);
    assert.equal(check.status, "failed");
    assert.equal(expectedFailureFound, false);
  });
});
