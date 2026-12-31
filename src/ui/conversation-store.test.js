import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CONVERSATION_STORAGE_KEY, SPACE_STORAGE_KEY, loadConversations, loadSpaces, memoryTemplate, plainTitle, referenceProblem,
  rememberRun, saveConversations, saveSpaces, spaceLimits, spacePayload, titleFromMessage, transmittedTurns,
} from "../../web/conversation-store.js";

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return { getItem(key) { return values.get(key) ?? null; }, setItem(key, value) { values.set(key, value); } };
}

test("conversations : sauvegarde et restaure les tours, résultats, questions et dossiers", () => {
  const storage = memoryStorage();
  const conversations = [{ id: "1", title: "Ajouter un panier", createdAt: "2026-12-31T10:00:00Z", updatedAt: "2026-12-31T10:04:00Z", project: { id: "p", name: "Démo", root: "C:\\Demo", path: "src" }, settings: { mode: "autonomous-dialogue" }, turns: [{ message: "Ajouter un panier", exchanges: [{ text: "Plan" }], question: { text: "Cible ?" }, questionAnswerText: "Web", result: { final: "Livré", generatedFiles: ["src/app.js"] } }] }];
  assert.equal(saveConversations(storage, conversations), true);
  assert.deepEqual(loadConversations(storage), conversations);
});

test("conversations : n’enregistre pas le snapshot temporaire utilisé pour détecter les fichiers modifiés", () => {
  const storage = memoryStorage();
  saveConversations(storage, [{ id: "2", title: "Test", createdAt: "now", updatedAt: "now", project: { name: "P", root: "C:\\P" }, turns: [{ message: "x", filesBefore: [{ path: "a.ts", size: 2 }] }] }]);
  assert.equal(loadConversations(storage)[0].turns[0].filesBefore, undefined);
});

test("conversations : ignore une version ou un JSON invalide et signale un quota dépassé", () => {
  assert.deepEqual(loadConversations(memoryStorage({ [CONVERSATION_STORAGE_KEY]: "not-json" })), []);
  assert.deepEqual(loadConversations(memoryStorage({ [CONVERSATION_STORAGE_KEY]: JSON.stringify({ version: 2, conversations: [] }) })), []);
  assert.equal(saveConversations({ getItem() { return null; }, setItem() { throw new Error("quota"); } }, []), false);
});

test("conversations : titre court dérivé de la première demande sans appel modèle", () => {
  assert.equal(titleFromMessage("  Crée  une liste\naccessible  "), "Crée une liste accessible");
  assert.equal(titleFromMessage("x".repeat(80)).length, 58);
  assert.equal(titleFromMessage(""), "Nouvelle conversation");
});

test("conversations : titre sans marques Markdown, y compris pour un titre déjà enregistré", () => {
  assert.equal(titleFromMessage("# Contexte\n\n## Objectif\nCréer **une page**"), "Contexte Objectif Créer une page");
  assert.equal(plainTitle("# Mission ## Objectif : corriger…"), "Mission Objectif : corriger…");
  assert.equal(plainTitle("Porter le module C# vers #core"), "Porter le module C# vers #core");
  assert.equal(titleFromMessage("# "), "Nouvelle conversation");
});

const sensitive = "secret|token";
const space = (over = {}) => ({
  id: "s1", name: "Boutique", description: "", icon: "🛒", color: "#7fb069", instructions: "Tester", memory: memoryTemplate,
  folder: { id: "1", name: "Demo", root: "C:\\Demo" }, settings: { mode: "autonomous", maxCycles: "1" }, references: [], archived: false, ...over,
});

test("projets : plusieurs projets sont restaurés sans toucher aux conversations enregistrées", () => {
  const storage = memoryStorage();
  const conversations = [{ id: "1", title: "Ancienne", createdAt: "a", updatedAt: "a", project: { name: "P", root: "C:\\P" }, turns: [] }];
  saveConversations(storage, conversations);
  const spaces = [space(), space({ id: "s2", name: "Blog", archived: true, references: [{ name: "a.md", text: "x" }] })];
  assert.equal(saveSpaces(storage, spaces), true);
  assert.deepEqual(loadSpaces(storage), spaces);
  assert.deepEqual(loadConversations(storage), conversations);
  assert.deepEqual(loadSpaces(memoryStorage({ [SPACE_STORAGE_KEY]: "not-json" })), []);
  assert.equal(saveSpaces({ setItem() { throw new Error("quota"); } }, spaces), false);
});

test("projets : les tours d’un autre projet ne sont jamais retransmis", () => {
  const turns = [{ message: "libre" }, { message: "A", spaceId: "a" }, { message: "B", spaceId: "b" }];
  const sent = (spaceId) => transmittedTurns({ spaceId, turns }).map((turn) => turn.message);
  assert.deepEqual(sent("a"), ["libre", "A"]);
  assert.deepEqual(sent("b"), ["libre", "B"]);
  assert.deepEqual(sent(undefined), ["libre"]);
  assert.equal(transmittedTurns({ turns: Array(5).fill({ message: "x" }) }).length, 3);
});

test("projets : le contexte envoyé ne contient que les champs utiles aux agents", () => {
  const payload = spacePayload(space({ references: [{ name: "a.md", text: "x", addedAt: "hier" }] }));
  assert.deepEqual(payload, { name: "Boutique", instructions: "Tester", memory: memoryTemplate, references: [{ name: "a.md", text: "x" }] });
});

test("projets : contrôle le format, le nom et la taille des fichiers de référence", () => {
  const problem = (name, text = "x", target = space()) => referenceProblem(target, { name, text }, sensitive);
  for (const name of ["notes.md", "a.txt", "data.json", "app.TS"]) assert.equal(problem(name), undefined, name);
  assert.match(problem("photo.png"), /format/);
  assert.match(problem(".env"), /format/);
  assert.match(problem("Secrets.json"), /secret/);
  assert.match(problem("a.md", "a\0b"), /binaire/);
  assert.match(problem("a.md", "x".repeat(spaceLimits.fileChars + 1)), /caractères/);
  const full = space({ references: Array.from({ length: spaceLimits.files }, (_, index) => ({ name: `${index}.md`, text: "x" })) });
  assert.match(problem("autre.md", "x", full), /déjà/);
  assert.equal(problem("3.md", "nouvelle version", full), undefined);
});

test("projets : la mémoire reçoit un résultat court, garde dix entrées et préserve le texte de l’utilisateur", () => {
  const run = (index) => ({ date: "2026-12-31", title: `Tâche ${index}`, status: "terminé", summary: `# Fait $& ${"y".repeat(500)}` });
  let memory = memoryTemplate.replace("## Objectifs\n", "## Objectifs\nVendre des livres\n");
  for (let index = 1; index <= 12; index++) memory = rememberRun(memory, run(index));
  const entries = memory.split("\n").filter((line) => line.startsWith("- 2026-12-31"));
  assert.equal(entries.length, 10);
  assert.match(entries[0], /^- 2026-12-31 · Tâche 12 \(terminé\) : Fait \$& y+…$/);
  assert.ok(entries[0].length < 350);
  assert.match(memory, /Vendre des livres/);
  assert.match(memory, /## Prochaines étapes/);
  assert.match(rememberRun("", run(1)), /^## État d’avancement\n- 2026/);
  const full = "z".repeat(spaceLimits.memory - 10);
  assert.equal(rememberRun(full, run(1)), full);
});
