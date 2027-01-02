import assert from "node:assert/strict";
import { test } from "node:test";
import {
  actualProvider, agentCopyName, agentLimits, agentProblem, applySession, associateTeam, canResume, chooseParticipant, chooseTeam, compatibleModel, copyTeam, createAgent, createConfig, createLibrary, createTeam, defaultTeamOf, dissociateTeam,
  loadConversations, loadLibrary, loadSpaces, migrateTeams, participantsOf, permissionsFor, refreshDefaultTeams, replaceUsage, resumePayload, saveConversations, saveLibrary, saveSpaces, selectedTeams, spacePayload,
  teamLimits, teamPayload, teamProblem, teamSnapshot, teamsOf, teamUsage, usageOf,
} from "../../web/conversation-store.js";
import { defaultRoles } from "../default-roles.ts";
import { defaultTeams } from "../default-teams.ts";
import { parseTeam } from "../team-plan.ts";

const now = "2026-12-31T10:00:00Z";
function setup() {
  const config = createConfig(structuredClone(defaultRoles), now);
  config.models = { Codex: [{ id: "gpt-a", name: "GPT A" }], Claude: [{ id: "opus", name: "Opus" }, { id: "sonnet", name: "Sonnet" }] };
  let count = 0;
  const team = createTeam({ name: "Équipe", mission: "Livrer", category: "Test" }, now, "e1");
  return { config, newId: () => `id-${++count}`, team, library: { ...createLibrary(), teams: [team] }, space: { id: "s1", name: "Projet", teamIds: ["e1"], defaultTeamId: "e1" } };
}
const role = (name) => defaultRoles.find((item) => item.name === name).id;
const add = ({ team, newId }, name, provider, model, roleName, extra) => {
  const agent = createAgent(team, { name, provider, model, roleId: role(roleName), ...extra }, now, newId());
  team.agents.push(agent);
  return agent;
};
function memoryStorage() {
  const values = new Map();
  return { getItem(key) { return values.get(key) ?? null; }, setItem(key, value) { values.set(key, value); } };
}
const send = (state, members) => { const { agents, teams } = JSON.parse(JSON.stringify(teamPayload(state.config, members))); return parseTeam(agents, teams); };

test("agents : l'interface annonce le fournisseur qui répondra vraiment", () => {
  const codex = { provider: "Codex" };
  assert.equal(actualProvider(codex, ["Codex", "Claude"]), "Codex");
  assert.equal(actualProvider(codex, ["Claude"]), "Claude");
  assert.equal(actualProvider({ provider: "Claude" }, ["Codex"]), "Codex");
  // Un ancien serveur n'indique pas ses fournisseurs.
  assert.equal(actualProvider(codex, undefined), "Codex");
});

test("agents : plusieurs agents partagent un fournisseur ou un rôle avec des modèles différents", () => {
  const state = setup();
  add(state, "Alice", "Claude", "opus", "Développeur Full Stack");
  add(state, "Bob", "Claude", "sonnet", "Développeur Full Stack");
  add(state, "Chloé", "Claude", "", "QA Engineer");
  for (const agent of state.team.agents) assert.equal(agentProblem(state.config, state.team, agent, agent.id), undefined);
  assert.equal(new Set(state.team.agents.map(({ color }) => color)).size, 3);
  const agents = send(state, participantsOf(state.library, state.space));
  assert.deepEqual(agents.map(({ name, model, team, role: { name: roleName } }) => [name, model, team.name, roleName]), [
    ["Alice", "opus", "Équipe", "Développeur Full Stack"], ["Bob", "sonnet", "Équipe", "Développeur Full Stack"], ["Chloé", "", "Équipe", "QA Engineer"]]);
  assert.ok(agents[0].role.instructions.length > 100);
});

test("agents : refuse un nom absent ou en double, un modèle d'un autre fournisseur et un rôle inconnu, sans limiter leur nombre", () => {
  const state = setup();
  const alice = add(state, "Alice", "Claude", "opus", "QA Engineer");
  const problem = (values, id) => agentProblem(state.config, state.team, { ...alice, name: "Nouveau", ...values }, id);
  assert.equal(problem({}), undefined);
  assert.match(problem({ name: "  " }), /nom/);
  assert.match(problem({ name: "ALICE" }), /existe déjà/);
  assert.match(problem({ provider: "Codex" }), /modèle/);
  assert.match(problem({ roleId: "absent" }), /rôle/);
  assert.match(problem({ instructions: "x".repeat(agentLimits.instructions + 1) }), /dépasse/);
  assert.deepEqual([compatibleModel(state.config, "Codex", "opus"), compatibleModel(state.config, "Codex", ""), compatibleModel(state.config, "Codex", "gpt-a")], [false, true, true]);
  while (state.team.agents.length < 35) add(state, `Agent ${state.team.agents.length}`, "Claude", "", "QA Engineer");
  assert.equal(problem({}), undefined);
  assert.equal(send(state, participantsOf(state.library, state.space)).length, 35);
});

test("agents : une copie reçoit un nom libre", () => {
  const state = setup();
  add(state, "Alice", "Claude", "", "QA Engineer");
  assert.equal(agentCopyName(state.team, "Alice"), "Alice (copie)");
  add(state, "Alice (copie)", "Claude", "", "QA Engineer");
  assert.equal(agentCopyName(state.team, "Alice"), "Alice (copie 2)");
  assert.ok(agentCopyName(state.team, "x".repeat(60)).length <= agentLimits.name);
});

test("équipes : champs obligatoires, doublons et copie indépendante", () => {
  const state = setup();
  const alice = add(state, "Alice", "Claude", "opus", "QA Engineer");
  const values = { name: "Autre", category: "Test", mission: "Agir" };
  assert.equal(teamProblem(state.library, values), undefined);
  for (const field of Object.keys(values)) assert.match(teamProblem(state.library, { ...values, [field]: " " }), /Indiquez/);
  assert.match(teamProblem(state.library, { ...values, name: " equipe " }), /existe déjà/);
  assert.equal(teamProblem(state.library, { ...values, name: "Équipe" }, "e1"), undefined);
  assert.match(teamProblem(state.library, { ...values, mission: "x".repeat(teamLimits.mission + 1) }), /dépasse/);
  const copy = createTeam(copyTeam(state.library, state.team, state.newId), now, "e2");
  assert.deepEqual([copy.id, copy.name, copy.agents.length], ["e2", "Équipe (copie)", 1]);
  assert.notEqual(copy.agents[0].id, alice.id);
  copy.agents[0].model = "sonnet";
  assert.equal(alice.model, "opus");
  state.library.teams.push(copy);
  // L'original et sa copie peuvent travailler ensemble.
  state.space.teamIds.push("e2");
  assert.equal(send(state, participantsOf(state.library, state.space, { teamIds: ["e1", "e2"] })).length, 2);
});

test("équipes prédéfinies : complètes, avec les rôles de la bibliothèque, jamais recréées ni écrasées", () => {
  const { config, newId } = setup();
  config.models.Codex.push({ id: "gpt-6.2-sol", label: "Sol" });
  const library = createLibrary();
  assert.ok(defaultTeams.some(({ id }) => id === library.newProjectTeamId));
  assert.equal(refreshDefaultTeams(library, defaultTeams, config, now, newId), true);
  const names = (id) => library.teams.find((team) => team.id === id).agents.map(({ name }) => name);
  assert.deepEqual(library.teams.map(({ name }) => name), ["Software Delivery Team", "AI Engineering Team", "Product Strategy Team", "Digital Product Design Team", "Quality Engineering Team",
    "Architecture & Security Team", "Learning Experience Team", "Creative Studio Team", "Technical Documentation Team", "AI Agent Development Team", "Rapid Prototyping Team", "Software Modernization Team",
    "Full Product Delivery Team", "Technical Advisory Team", "Business Process Automation Team", "Tech Team",
    "Editorial Team", "Marketing Strategy Team", "Learning Design Team", "Talent Acquisition Team", "Business Strategy Team", "Financial Analysis Team", "Research & Analysis Team", "Legal Research Team",
    "Operations Excellence Team", "Project Management Team", "Event Planning Team",
    "Social Media Team", "Human Resources Team", "Market Research Team", "Sales Enablement Team", "Customer Experience Team", "Compliance & Risk Team", "Travel Planning Team", "Product Discovery Team"]);
  assert.deepEqual(library.teams.map(({ agents }) => agents.length), [5, 5, 3, 4, 4, 4, 5, 3, 3, 4, 3, 4, 8, 3, 4, 10, 4, 4, 5, 4, 5, 4, 4, 3, 4, 3, 5, 5, 6, 5, 6, 6, 6, 5, 6]);
  assert.deepEqual(names("software-delivery"), ["Product Owner", "Technical Lead", "Software Engineer", "Quality Engineer", "Technical Reviewer"]);
  for (const team of library.teams) {
    assert.equal(teamProblem(library, team, team.id), undefined, team.name);
    for (const field of ["localName", "description", "category", "icon", "color", "instructions", "deliverables", "successCriteria"]) assert.ok(team[field], `${team.name} ${field}`);
    for (const agent of team.agents) {
      assert.equal(agentProblem(config, team, agent, agent.id), undefined, `${team.name} ${agent.name}`);
      assert.ok(agent.instructions);
      assert.equal(agent.model, config.defaults.models[agent.provider]);
    }
    // Le serveur accepte chaque équipe telle que le navigateur l'envoie, livrables et critères compris.
    const sent = send({ config }, team.agents.map((agent) => ({ ...agent, team })));
    assert.deepEqual([sent.length, sent[0].team.deliverables, sent[0].team.successCriteria], [team.agents.length, team.deliverables, team.successCriteria]);
  }
  const [agent] = library.teams[0].agents;
  const payload = teamPayload(config, [{ ...agent, team: library.teams[0] }]);
  for (const deliverables of [3, "x".repeat(teamLimits.deliverables + 1)]) assert.equal(parseTeam(payload.agents, [{ ...payload.teams[0], deliverables }]), undefined);
  const ids = library.teams.flatMap(({ agents }) => agents.map(({ id }) => id));
  assert.equal(new Set(ids).size, ids.length);
  library.teams = library.teams.filter(({ id }) => id !== "creative-studio");
  library.teams[0].name = "Mon équipe";
  const storage = memoryStorage();
  saveLibrary(storage, library);
  const reloaded = loadLibrary(storage);
  assert.equal(refreshDefaultTeams(reloaded, defaultTeams, config, now, newId), false);
  assert.deepEqual(reloaded, library);
  // Une équipe personnelle de même nom reste seule.
  const mine = { ...createLibrary(), teams: [createTeam({ name: "ai engineering team" }, now, "x")] };
  refreshDefaultTeams(mine, defaultTeams, config, now, newId);
  assert.equal(mine.teams.filter(({ name }) => /^ai engineering team$/i.test(name)).length, 1);
});

test("équipes prédéfinies : les anciennes versions sont mises à jour, sauf si elles ont été modifiées ou supprimées", () => {
  const { config, newId } = setup();
  const library = createLibrary();
  const replaced = defaultTeams.filter(({ replaces }) => replaces).map(({ replaces }) => replaces);
  for (const { id, roleIds } of replaced) {
    const team = createTeam({ name: `Ancienne ${id}`, category: "C", mission: "M" }, now, id);
    for (const roleId of roleIds) team.agents.push(createAgent(team, { name: roleId, roleId }, now, `${id}-${roleId}`));
    library.teams.push(team); library.presetIds.push(id);
  }
  assert.equal(replaced.length, 9);
  const team = (id) => library.teams.find((item) => item.id === id);
  Object.assign(team("ai-engineering"), { mission: "La mienne", updatedAt: "2027-01-01T00:00:00Z" });
  // Un rôle remplacé dans toute la bibliothèque compte aussi comme une modification.
  replaceUsage(config, library, "roleIds", "technical-writer", "tech-lead");
  library.teams = library.teams.filter(({ id }) => id !== "product-design");
  const kept = structuredClone([team("ai-engineering"), team("technical-documentation")]);
  assert.equal(refreshDefaultTeams(library, defaultTeams, config, now, newId), true);
  // Intacte : même identifiant pour les projets, mêmes identifiants pour les agents de même rôle.
  const software = team("software-engineering");
  assert.deepEqual([software.name, software.agents.slice(0, 4).map(({ id }) => id), team("software-delivery")],
    ["Software Delivery Team", ["product-owner", "tech-lead", "developpeur-full-stack", "qa-engineer"].map((roleId) => `software-engineering-${roleId}`), undefined]);
  assert.deepEqual([team("ai-engineering"), team("technical-documentation")], kept);
  assert.ok(team("ai-engineering-team") && team("technical-documentation-team"));
  assert.equal(team("digital-product-design"), undefined);
  assert.equal(library.teams.length, 7 + 2 + 27);
  const before = structuredClone(library);
  assert.equal(refreshDefaultTeams(library, defaultTeams, config, now, newId), false);
  assert.deepEqual(library, before);
});

test("équipes prédéfinies : des agents ajoutés après coup rejoignent une fois l'équipe déjà reçue", () => {
  const { config, newId } = setup();
  const before = defaultTeams.map(({ added, ...team }) => ({ ...team, agents: team.agents.filter(({ name }) => !added?.names.includes(name)) }));
  const received = () => { const library = createLibrary(); refreshDefaultTeams(library, before, config, now, newId); return library; };
  const tech = (library) => library.teams.find(({ id }) => id === "tech-team");
  const library = received();
  const mine = tech(library);
  // Une équipe modifiée garde tout ; un rôle déjà présent n'est pas doublé ; un agent supprimé ne revient pas.
  Object.assign(mine, { name: "La mienne", updatedAt: "2027-01-02T00:00:00Z" });
  mine.agents = mine.agents.filter(({ name }) => name !== "AI Engineer");
  mine.agents.push(createAgent(mine, { name: "Relecteur", roleId: "code-reviewer" }, now, "r1"));
  const kept = structuredClone(library);
  assert.equal(refreshDefaultTeams(library, defaultTeams, config, now, newId), true);
  assert.deepEqual(tech(library).agents.slice(6).map(({ name }) => name), ["Software Architect", "UX/UI Designer", "Release Manager"]);
  tech(library).agents.length = 6;
  assert.deepEqual(library.teams, kept.teams);
  assert.equal(refreshDefaultTeams(library, defaultTeams, config, now, newId), false);
  // Supprimée, l'équipe n'est pas recréée.
  const without = received();
  without.teams = without.teams.filter(({ id }) => id !== "tech-team");
  refreshDefaultTeams(without, defaultTeams, config, now, newId);
  assert.equal(tech(without), undefined);
});

test("associations : une équipe dans plusieurs projets, plusieurs équipes dans un projet, sans copie", () => {
  const state = setup();
  add(state, "Alice", "Claude", "", "QA Engineer");
  const other = createTeam({ name: "Design" }, now, "e2");
  state.library.teams.push(other);
  const second = { id: "s2", name: "Second" };
  associateTeam(second, "e1"); associateTeam(second, "e2"); associateTeam(second, "e1");
  assert.deepEqual([second.teamIds, second.defaultTeamId], [["e1", "e2"], "e1"]);
  assert.equal(teamsOf(state.library, second)[0], teamsOf(state.library, state.space)[0]);
  assert.equal("permissions" in second, false);
  const threads = [{ spaceId: "s1" }, { spaceId: "s2", teamIds: ["e2"] }, { spaceId: "s2" }, {}];
  const usage = teamUsage(state.library, [state.space, second], threads, "e1");
  assert.deepEqual([usage.projects.length, usage.defaults.length, usage.conversations.length, usage.newProjects], [2, 2, 2, false]);
  dissociateTeam(second, "e1");
  assert.deepEqual([second.teamIds, second.defaultTeamId, state.library.teams.length, state.space.teamIds], [["e2"], "e2", 2, ["e1"]]);
  // Supprimée de la bibliothèque, une équipe disparaît des projets sans les modifier.
  state.library.teams = [other];
  assert.deepEqual([teamsOf(state.library, state.space), defaultTeamOf(state.library, state.space), participantsOf(state.library, state.space, threads[0])], [[], undefined, []]);
});

test("participants : équipe par défaut, plusieurs équipes, choix par conversation, agent inactif exclu", () => {
  const state = setup();
  const [alice, bob, chloe] = ["Alice", "Bob", "Chloé"].map((name) => add(state, name, "Claude", "", "QA Engineer"));
  const design = createTeam({ name: "Design" }, now, "e2");
  state.library.teams.push(design); state.space.teamIds.push("e2");
  add({ ...state, team: design }, "Dina", "Codex", "", "UI Designer");
  const names = (thread) => participantsOf(state.library, state.space, thread).map(({ name }) => name);
  const choose = (thread, id, yes) => chooseParticipant(state.library, state.space, thread, id, yes);
  const thread = { id: "t1", spaceId: "s1", turns: [], targetAgentId: bob.id };
  bob.active = false;
  assert.deepEqual(names(thread), ["Alice", "Chloé"]);
  bob.active = true;
  choose(thread, bob.id, false);
  assert.deepEqual([names(thread), thread.targetAgentId], [["Alice", "Chloé"], undefined]);
  // Une équipe ajoutée participe entièrement, sans rappeler l'agent écarté.
  chooseTeam(state.library, state.space, thread, "e2", true);
  assert.deepEqual([names(thread), selectedTeams(state.library, state.space, thread).map(({ name }) => name)], [["Alice", "Chloé", "Dina"], ["Équipe", "Design"]]);
  choose(thread, bob.id, true);
  assert.equal(thread.agentIds, undefined);
  chooseTeam(state.library, state.space, thread, "e1", false);
  assert.deepEqual([names(thread), thread.teamIds], [["Dina"], ["e2"]]);
  chooseTeam(state.library, state.space, thread, "e2", false);
  assert.deepEqual([names(thread), thread.teamIds], [[], []]);
  assert.deepEqual(names({}), ["Alice", "Bob", "Chloé"]);
  const none = {};
  for (const { id } of [alice, bob, chloe]) choose(none, id, false);
  assert.deepEqual(names(none), []);
  // Le choix d'une conversation ne change ni l'équipe ni le projet.
  assert.deepEqual([state.team.agents.length, state.space.teamIds], [3, ["e1", "e2"]]);
});

test("isolation : une équipe partagée n'emporte rien du projet", () => {
  const state = setup();
  add(state, "Alice", "Claude", "", "QA Engineer");
  state.team.instructions = "Règles communes";
  const project = (id, secret) => ({ id, name: id, teamIds: ["e1"], instructions: `Consigne ${secret}`, memory: `Mémoire ${secret}`, references: [] });
  const [a, b] = [project("A", "alpha"), project("B", "beta")];
  const request = JSON.stringify({ ...teamPayload(state.config, participantsOf(state.library, b)), space: spacePayload(b) });
  assert.ok(request.includes("Règles communes") && request.includes("beta"));
  assert.ok(!request.includes("alpha"));
  assert.deepEqual(teamPayload(state.config, participantsOf(state.library, a)), teamPayload(state.config, participantsOf(state.library, b)));
});

test("migration : une équipe par projet, mêmes agents et identifiants, sans double au second démarrage", () => {
  const { config, newId } = setup();
  config.defaults = { roleIds: { Codex: role("Product Owner"), Claude: role("Tech Lead") }, models: { Codex: "", Claude: "" } };
  const kept = { id: "a1", projectId: "s1", name: "Alice", description: "d", provider: "Claude", model: "opus", roleId: role("QA Engineer"), instructions: "Mes consignes", active: false, color: "#123456", createdAt: now, updatedAt: now };
  const original = () => [
    { id: "s1", name: "Site", icon: "🚀", color: "#111111", memory: "Mémoire", instructions: "i", references: [], folder: { root: "C:/a" }, permissions: { root: "C:/a", write: true }, settings: { maxCalls: "6" }, agents: [{ ...kept }] },
    { id: "s2", name: "site", instructions: "", memory: "", references: [], folder: { root: "C:/b" }, settings: { roleIds: { Claude: role("QA Engineer") }, models: { Claude: "opus" } } },
    { id: "s3", name: "Déjà vide", instructions: "", memory: "", references: [], folder: { root: "C:/c" }, agents: [] },
  ];
  const turn = { message: "Demande", team: { missions: [{ agent: { id: "a1", name: "Alice" }, text: "Production" }] } };
  const conversation = (id, spaceId, turns) => ({ id, title: id, createdAt: now, updatedAt: now, project: { name: "P", root: "C:/a" }, turns, ...(spaceId ? { spaceId, agentIds: ["a1"], targetAgentId: "a1" } : {}) });
  const threads = [conversation("t1", "s1", [turn]), conversation("t2", "s1", []), conversation("t3", undefined, [turn])];
  const independent = structuredClone(threads[2]);
  const spaces = original();
  const library = createLibrary();
  refreshDefaultTeams(library, defaultTeams, config, now, newId);
  assert.equal(migrateTeams(config, library, spaces, threads, now, newId), true);
  const migrated = library.teams.slice(defaultTeams.length);
  const { projectId: _, ...agent } = kept;
  assert.deepEqual(migrated.map(({ id, name }) => [id, name]), [["projet-s1", "Site"], ["projet-s2", "site (2)"]]);
  assert.deepEqual(migrated[0].agents, [agent]);
  assert.deepEqual(migrated[1].agents.map(({ name, model, roleId }) => [name, model, roleId]), [["Codex", "", role("Product Owner")], ["Claude", "opus", role("QA Engineer")]]);
  for (const team of migrated) assert.equal(teamProblem(library, team, team.id), undefined);
  assert.deepEqual(spaces.map(({ teamIds, defaultTeamId }) => [teamIds, defaultTeamId]), [[["projet-s1"], "projet-s1"], [["projet-s2"], "projet-s2"], [[], undefined]]);
  // Le reste du projet, son ancienne liste d'agents comprise, est intact.
  assert.deepEqual(spaces.map(({ teamIds: _ids, defaultTeamId: _id, ...space }) => space), original());
  assert.deepEqual([threads[0].teamIds, threads[0].turns, threads[0].agentIds, threads[0].targetAgentId, threads[1].teamIds], [["projet-s1"], [turn], ["a1"], "a1", undefined]);
  assert.deepEqual(threads[2], independent);

  const storage = memoryStorage();
  saveLibrary(storage, library); saveSpaces(storage, spaces); saveConversations(storage, threads);
  const again = { library: loadLibrary(storage), spaces: loadSpaces(storage), threads: loadConversations(storage) };
  const before = structuredClone(again);
  assert.equal(refreshDefaultTeams(again.library, defaultTeams, config, now, newId), false);
  assert.equal(migrateTeams(config, again.library, again.spaces, again.threads, now, newId), false);
  assert.deepEqual(again, before);
  // Arrêt entre les deux enregistrements : la bibliothèque est écrite, pas encore les projets.
  const resumed = loadLibrary(storage);
  const late = original();
  assert.equal(migrateTeams(config, resumed, late, [], now, newId), true);
  assert.deepEqual([resumed, late[0].teamIds], [library, ["projet-s1"]]);
});

test("historique : le tour garde ses équipes et ses agents après modification ou suppression", () => {
  const state = setup();
  const alice = add(state, "Alice", "Claude", "opus", "QA Engineer");
  const members = participantsOf(state.library, state.space);
  const turn = { teams: teamSnapshot(state.config, members), team: { items: [], missions: [], agents: {}, colors: {} } };
  const expected = [{ id: "e1", name: "Équipe", mission: "Livrer", instructions: "", agents: [{ id: alice.id, name: "Alice", provider: "Claude", model: "opus", role: "QA Engineer" }] }];
  Object.assign(state.team, { name: "Renommée", mission: "Autre" }); alice.name = "Alicia"; alice.model = "";
  state.config.roles.find(({ id }) => id === alice.roleId).name = "Testeur";
  state.library.teams = [];
  assert.deepEqual(turn.teams, expected);
  const session = { id: "x", revision: 1, origin: "web", state: "completed", permissions: {}, items: [], missions: [], changedFiles: [], teams: [{ id: "autre", agents: [] }] };
  assert.deepEqual(applySession(turn, session).teams, expected);
  // Une session commencée ailleurs apporte sa propre copie.
  assert.deepEqual(applySession({}, session).teams, session.teams);
});

test("persistance : équipes, associations, choix et suivi survivent au rechargement", () => {
  const state = setup();
  Object.assign(state.space, { instructions: "", memory: "", references: [], folder: { root: "C:/projet" } });
  const first = add(state, "Alice", "Claude", "", "QA Engineer");
  const thread = { id: "t1", title: "Titre", spaceId: "s1", createdAt: now, updatedAt: now, project: { name: "Projet", root: "C:/projet" }, teamIds: ["e1"], agentIds: [first.id], targetAgentId: first.id,
    turns: [{ id: "u1", message: "Demande", mode: "team", state: "partial", teams: [{ id: "e1", name: "Équipe", agents: [] }], team: { items: [{ id: "E1", status: "unmet" }], missions: [{ id: "M1", status: "done", text: "Texte" }], agents: { [first.id]: "Alice" }, colors: {} }, result: { status: "partial", final: "Fin" } }] };
  const storage = memoryStorage();
  assert.equal(loadLibrary(storage), undefined);
  saveLibrary(storage, state.library); saveSpaces(storage, [state.space]); saveConversations(storage, [thread]);
  assert.deepEqual(loadLibrary(storage), state.library);
  assert.deepEqual(loadSpaces(storage)[0], state.space);
  const [loaded] = loadConversations(storage);
  for (const field of ["teamIds", "agentIds", "targetAgentId", "turns"]) assert.deepEqual(loaded[field], thread[field]);
  assert.equal(saveLibrary({ setItem() { throw new Error("quota"); } }, state.library), false);
});

test("rôle ou modèle remplacé : les agents suivent, l'historique garde sa copie", () => {
  const state = setup();
  add(state, "Alice", "Claude", "opus", "QA Engineer");
  add(state, "Bob", "Claude", "sonnet", "Tech Lead");
  const previous = state.library.teams;
  assert.deepEqual(usageOf(state.config, state.library, "roleIds", role("QA Engineer")).agents.map(({ agent, team }) => [agent.name, team.name]), [["Alice", "Équipe"]]);
  replaceUsage(state.config, state.library, "roleIds", role("QA Engineer"), role("Code Reviewer"));
  replaceUsage(state.config, state.library, "models", "opus", undefined, "Claude");
  assert.deepEqual(state.library.teams[0].agents.map(({ roleId, model }) => [roleId, model]), [[role("Code Reviewer"), ""], [role("Tech Lead"), "sonnet"]]);
  // L'ancien tableau reste intact : il permet d'annuler si l'enregistrement échoue.
  assert.equal(previous[0].agents[0].roleId, role("QA Engineer"));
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

test("reprise d'un bug : la copie de travail suit, sauf si la proposition est refusée", () => {
  const turn = { mode: "team", state: "partial", team: { requestKind: "bugfix", items: [{ id: "E1" }], proposalId: "p1" }, result: { status: "partial", items: [], changedFiles: ["a.js"], proposal: { id: "p1", refused: false } } };
  assert.equal(canResume(turn), true);
  assert.equal(resumePayload(turn).proposalId, "p1");
  turn.result.proposal.refused = true;
  assert.equal(canResume(turn), false);
});
