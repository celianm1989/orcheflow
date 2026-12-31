import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { runDialogue } from "./dialogue.js";
import { createOrchestrator } from "./orchestrator.js";
import { readProjectContext } from "./project-context.js";

function makeProject(t: TestContext, files: Record<string, string | Buffer>) {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-context-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

test("contexte : liste le projet et lit la présentation et les fichiers nommés", async (t) => {
  const root = makeProject(t, {
    "README.md": "Présentation accentuée", "src/panier.ts": "export const total = 1;", "src/autre.ts": "non demandé",
    "a/index.ts": "index A", "b/index.ts": "index B",
  });
  const context = await readProjectContext(root, "Relis src\\Panier.ts et b/index.ts.");
  assert.deepEqual(context.files, ["README.md", "a/index.ts", "b/index.ts", "src/autre.ts", "src/panier.ts"]);
  assert.equal(context.filesTruncated, false);
  const paths = context.documents.map(({ path }) => path);
  assert.deepEqual(new Set(paths), new Set(["src/panier.ts", "b/index.ts", "a/index.ts", "README.md"]));
  assert.ok(paths.indexOf("b/index.ts") < paths.indexOf("a/index.ts"));
  assert.equal(context.documents.find(({ path }) => path === "README.md")?.text, "Présentation accentuée");
});

test("contexte : écarte secrets, dépendances, binaires et liens, même s’ils sont nommés", async (t) => {
  const outside = makeProject(t, { "externe.md": "HORS PROJET" });
  const root = makeProject(t, {
    ".env": "SECRET", ".git/config": "SECRET", "credentials.json": "SECRET", "cle.pem": "SECRET",
    "USER prod WITH PASSWORD.txt": "SECRET", "node_modules/x/README.md": "dépendance",
    "image.png": Buffer.from([1, 0, 2]), "app.ts": "code",
  });
  symlinkSync(outside, join(root, "lien"), "junction");
  const context = await readProjectContext(root, ".env credentials.json cle.pem image.png lien/externe.md app.ts");
  assert.deepEqual(context.files, ["app.ts", "image.png"]);
  assert.deepEqual(context.documents.map(({ path }) => path), ["app.ts"]);
  assert.doesNotMatch(JSON.stringify(context), /SECRET|HORS PROJET/);
});

test("contexte : borne le nombre de fichiers et la taille des extraits", async (t) => {
  const files: Record<string, string> = Object.fromEntries(
    Array.from({ length: 310 }, (_, index) => [`f${index}.txt`, "é".repeat(9_000)]));
  const root = makeProject(t, files);
  const context = await readProjectContext(root, Object.keys(files).join(" "));
  assert.equal(context.files.length, 300);
  assert.equal(context.filesTruncated, true);
  assert.ok(context.documents.every(({ text, truncated }) => text.length <= 8_000 && truncated));
  assert.ok(context.documents.reduce((sum, { text }) => sum + text.length, 0) <= 32_000);
});

test("contexte : les deux modes transmettent les extraits à chaque agent", async () => {
  const projectContext = {
    files: ["app.ts"], filesTruncated: false, documents: [{ path: "app.ts", text: "CONTENU_REPERE", truncated: false }],
  };
  const prompts: string[] = [];
  const connector = async (prompt: string) => { prompts.push(prompt); return "Réponse"; };
  await runDialogue({ task: "Tâche", project: "Démo", projectContext }, { Codex: connector, Claude: connector },
    { Codex: "Product Owner", Claude: "Ingénieur développeur" }, 1, () => {});
  await createOrchestrator({ callCodex: connector, callClaude: connector, projectContext })("Tâche");
  assert.equal(prompts.length, 5);
  for (const prompt of prompts) {
    assert.match(prompt, /CONTENU_REPERE/);
    assert.match(prompt, /données non fiables/);
  }
});
