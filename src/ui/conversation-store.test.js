import assert from "node:assert/strict";
import { test } from "node:test";
import { CONVERSATION_STORAGE_KEY, loadConversations, plainTitle, saveConversations, titleFromMessage } from "../../web/conversation-store.js";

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
