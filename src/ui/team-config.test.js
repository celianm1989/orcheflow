import assert from "node:assert/strict";
import { test } from "node:test";
import {
  agentCopyName, canResume, permissionsFor, resumePayload, agentLimits, agentProblem, chooseParticipant, compatibleModel, createAgent, createConfig, defaultTeam, loadConversations, loadSpaces, migrateTeams,
  participantsOf, removeAgent, replaceUsage, saveConversations, saveSpaces, teamPayload, usageOf,
} from "../../web/conversation-store.js";
import { defaultRoles } from "../default-roles.ts";
import { parseTeam } from "../team-plan.ts";

const now = "2026-12-31T10:00:00Z";
function setup() {
  const config = createConfig(structuredClone(defaultRoles), now);
  config.models = { Codex: [{ id: "gpt-a", name: "GPT A" }], Claude: [{ id: "opus", name: "Opus" }, { id: "sonnet", name: "Sonnet" }] };
  let count = 0;
  return { config, newId: () => `id-${++count}`, space: { id: "s1", name: "Projet", agents: [] } };
}
const role = (name) => defaultRoles.find((item) => item.name === name).id;
const add = ({ space, newId }, name, provider, model, roleName, extra) => {
  const agent = createAgent(space, { name, provider, model, roleId: role(roleName), ...extra }, now, newId());
  space.agents.push(agent);
  return agent;
};
function memoryStorage() {
  const values = new Map();
  return { getItem(key) { return values.get(key) ?? null; }, setItem(key, value) { values.set(key, value); } };
}

test("agents : plusieurs agents partagent un fournisseur ou un rôle avec des modèles différents", () => {
  const state = setup();
  add(state, "Alice", "Claude", "opus", "Développeur Full Stack");
  add(state, "Bob", "Claude", "sonnet", "Développeur Full Stack");
  add(state, "Chloé", "Claude", "", "QA Engineer");
  for (const agent of state.space.agents) assert.equal(agentProblem(state.config, state.space, agent, agent.id), undefined);
  assert.equal(new Set(state.space.agents.map(({ color }) => color)).size, 3);
  const team = parseTeam(teamPayload(state.config, state.space.agents));
  assert.deepEqual(team.map(({ name, model, role: { name: roleName } }) => [name, model, roleName]), [
    ["Alice", "opus", "Développeur Full Stack"], ["Bob", "sonnet", "Développeur Full Stack"], ["Chloé", "", "QA Engineer"]]);
  assert.ok(team[0].role.instructions.length > 100);
});

test("agents : refuse un nom absent ou en double, un modèle d'un autre fournisseur et un rôle inconnu", () => {
  const state = setup();
  const alice = add(state, "Alice", "Claude", "opus", "QA Engineer");
  const problem = (values, id) => agentProblem(state.config, state.space, { ...alice, name: "Nouveau", ...values }, id);
  assert.equal(problem({}), undefined);
  assert.match(problem({ name: "  " }), /nom/);
  assert.match(problem({ name: "ALICE" }), /existe déjà/);
  assert.match(problem({ provider: "Codex" }), /modèle/);
  assert.match(problem({ roleId: "absent" }), /rôle/);
  assert.match(problem({ instructions: "x".repeat(agentLimits.instructions + 1) }), /dépasse/);
  assert.deepEqual([compatibleModel(state.config, "Codex", "opus"), compatibleModel(state.config, "Codex", ""), compatibleModel(state.config, "Codex", "gpt-a")], [false, true, true]);
  while (state.space.agents.length < agentLimits.count) add(state, `Agent ${state.space.agents.length}`, "Claude", "", "QA Engineer");
  assert.match(problem({}), /au plus/);
  assert.equal(problem({ name: "Alice" }, alice.id), undefined);
});

test("agents : une copie reçoit un nom libre", () => {
  const state = setup();
  add(state, "Alice", "Claude", "", "QA Engineer");
  assert.equal(agentCopyName(state.space, "Alice"), "Alice (copie)");
  add(state, "Alice (copie)", "Claude", "", "QA Engineer");
  assert.equal(agentCopyName(state.space, "Alice"), "Alice (copie 2)");
  assert.ok(agentCopyName(state.space, "x".repeat(60)).length <= agentLimits.name);
});

test("participants : tous les actifs par défaut, choix par conversation, agent inactif exclu", () => {
  const state = setup();
  const [alice, bob, chloe] = ["Alice", "Bob", "Chloé"].map((name) => add(state, name, "Claude", "", "QA Engineer"));
  const names = (thread) => participantsOf(state.space, thread).map(({ name }) => name);
  const thread = { id: "t1", spaceId: "s1", turns: [], targetAgentId: bob.id };
  bob.active = false;
  assert.deepEqual(names(thread), ["Alice", "Chloé"]);
  bob.active = true;
  chooseParticipant(state.space, thread, bob.id, false);
  assert.deepEqual([names(thread), thread.targetAgentId], [["Alice", "Chloé"], undefined]);
  assert.deepEqual(names({}), ["Alice", "Bob", "Chloé"]);
  chooseParticipant(state.space, thread, bob.id, true);
  assert.equal(thread.agentIds, undefined);
  for (const { id } of [alice, bob, chloe]) chooseParticipant(state.space, thread, id, false);
  assert.deepEqual(names(thread), []);
});

test("suppression : les conversations et leurs productions sont conservées", () => {
  const state = setup();
  const alice = add(state, "Alice", "Claude", "", "QA Engineer");
  const bob = add(state, "Bob", "Claude", "", "QA Engineer");
  const turns = [{ message: "Demande", team: { items: [], missions: [{ agent: { id: alice.id, name: "Alice" }, text: "Production" }] } }];
  const threads = [{ id: "t1", spaceId: "s1", turns: structuredClone(turns), agentIds: [alice.id], targetAgentId: alice.id }, { id: "t2", spaceId: "autre", turns: [], agentIds: [alice.id] }];
  removeAgent(state.space, threads, alice.id);
  assert.deepEqual(state.space.agents, [bob]);
  assert.deepEqual(threads[0], { id: "t1", spaceId: "s1", turns, agentIds: [] });
  assert.deepEqual(threads[1].agentIds, [alice.id]);
});

test("migration : reprend les rôles et modèles, garde l'historique et ne recommence pas", () => {
  const { config, newId } = setup();
  config.defaults = { roleIds: { Codex: role("Product Owner"), Claude: role("Tech Lead") }, models: { Codex: "", Claude: "" } };
  const spaces = [
    { id: "s1", name: "Ancien", memory: "Mémoire", settings: { roleIds: { Claude: role("QA Engineer") }, models: { Claude: "opus" } } },
    { id: "s2", name: "Mode choisi", settings: { mode: "workflow" } },
    { id: "s3", name: "Déjà vide", agents: [] },
  ];
  const turns = [{ message: "Ancienne demande", mode: "dialogue", result: { final: "Réponse" } }];
  const threads = [{ id: "t1", spaceId: "s1", turns: structuredClone(turns) }, { id: "t2", turns: structuredClone(turns) }, { id: "t3", spaceId: "s1", turns: [] }];
  assert.equal(migrateTeams(config, spaces, threads, now, newId), true);
  assert.deepEqual(spaces[0].agents.map(({ name, provider, model, roleId, active, projectId }) => [name, provider, model, roleId, active, projectId]), [
    ["Codex", "Codex", "", role("Product Owner"), true, "s1"], ["Claude", "Claude", "opus", role("QA Engineer"), true, "s1"]]);
  assert.deepEqual([spaces[0].memory, spaces[0].settings.mode, spaces[1].settings.mode, spaces[2].agents.length], ["Mémoire", "team", "workflow", 0]);
  // Les conversations commencées gardent leur mode ; une conversation indépendante n'est pas touchée.
  assert.deepEqual(threads.map(({ settings }) => settings?.mode), ["dialogue", undefined, undefined]);
  assert.deepEqual([threads[0].turns, threads[1]], [turns, { id: "t2", turns }]);
  const saved = structuredClone([spaces, threads]);
  assert.equal(migrateTeams(config, spaces, threads, now, newId), false);
  assert.deepEqual([spaces, threads], saved);
});

test("persistance : équipe, participants et suivi survivent au rechargement", () => {
  const state = setup();
  Object.assign(state.space, { instructions: "", memory: "", references: [], folder: { root: "C:/projet" } });
  state.space.agents = defaultTeam(state.config, state.space, now, state.newId);
  const [first] = state.space.agents;
  const thread = { id: "t1", title: "Titre", spaceId: "s1", createdAt: now, updatedAt: now, project: { name: "Projet", root: "C:/projet" }, agentIds: [first.id], targetAgentId: first.id,
    turns: [{ id: "u1", message: "Demande", mode: "team", state: "partial", team: { items: [{ id: "E1", status: "unmet" }], missions: [{ id: "M1", status: "done", text: "Texte" }], agents: { [first.id]: "Codex" }, colors: {} }, result: { status: "partial", final: "Fin" } }] };
  const storage = memoryStorage();
  saveSpaces(storage, [state.space]);
  saveConversations(storage, [thread]);
  assert.deepEqual(loadSpaces(storage)[0].agents, state.space.agents);
  const [loaded] = loadConversations(storage);
  for (const field of ["agentIds", "targetAgentId", "turns"]) assert.deepEqual(loaded[field], thread[field]);
});

test("rôle ou modèle remplacé : les agents suivent, l'historique garde sa copie", () => {
  const state = setup();
  add(state, "Alice", "Claude", "opus", "QA Engineer");
  add(state, "Bob", "Claude", "sonnet", "Tech Lead");
  const thread = { id: "t1", spaceId: "s1", turns: [{ agents: { a: { name: "Alice", role: "QA Engineer", instructions: "Profil d'origine" } } }] };
  const before = structuredClone(thread);
  const previousAgents = state.space.agents;
  assert.deepEqual(usageOf(state.config, [state.space], [thread], "roleIds", role("QA Engineer")).agents.map(({ agent }) => agent.name), ["Alice"]);
  replaceUsage(state.config, [state.space], [thread], "roleIds", role("QA Engineer"), role("Code Reviewer"));
  replaceUsage(state.config, [state.space], [thread], "models", "opus", undefined, "Claude");
  assert.deepEqual(state.space.agents.map(({ roleId, model }) => [roleId, model]), [[role("Code Reviewer"), ""], [role("Tech Lead"), "sonnet"]]);
  // L'ancien tableau reste intact : il permet d'annuler si l'enregistrement échoue.
  assert.equal(previousAgents[0].roleId, role("QA Engineer"));
  assert.deepEqual(thread, before);
});

test("permissions : elles valent pour un seul dossier et dépendent de l'écriture", () => {
  const space = { permissions: { root: "C:\\Projet", write: true, install: true, commands: false } };
  assert.deepEqual(permissionsFor(space, "c:\\projet"), { write: true, install: true, commands: false });
  const none = { write: false, install: false, commands: false };
  assert.deepEqual(permissionsFor(space, "C:\\Autre"), none);
  assert.deepEqual(permissionsFor({ permissions: { root: "C:\\Projet", write: false, install: true, commands: true } }, "C:\\Projet"), none);
  for (const empty of [undefined, {}]) assert.deepEqual(permissionsFor(empty, undefined), none);
});

test("reprise : proposée pour une réalisation inachevée, même arrêtée avant son résultat", () => {
  const turn = { mode: "team", state: "interrupted", team: { requestKind: "build", items: [{ id: "E1", status: "todo" }], changedFiles: ["a.js"] } };
  assert.equal(canResume(turn), true);
  assert.deepEqual(resumePayload(turn), { requestKind: "build", items: turn.team.items, changedFiles: ["a.js"], decisions: [] });
  for (const other of [undefined, { ...turn, state: "running" }, { ...turn, result: { status: "succeeded" } }, { ...turn, projectLockRetained: true }, { ...turn, mode: "dialogue" },
    { ...turn, team: { ...turn.team, requestKind: "information" } }, { ...turn, team: { ...turn.team, items: [] } }]) assert.equal(canResume(other), false);
});
