import assert from "node:assert/strict";
import { test } from "node:test";
import { associateTeam, createAgent, createConfig, createLibrary, createTeam, participantsOf, refreshDefaultTeams, teamPayload } from "../../web/conversation-store.js";
import { answerKey, defaultTemplates, normalizeTemplate, resolveAnswers } from "../../web/prompt-model.js";
import { agentSkills, assess, composeTeam, fitsWell, projectNeeds, recommendTeam, skills, teamAgents } from "../../web/team-recommender.js";
import { defaultRoles } from "../default-roles.ts";
import { defaultTeams } from "../default-teams.ts";
import { parseTeam } from "../team-plan.ts";

const now = "2027-01-02T10:00:00Z";
function setup() {
  let count = 0;
  const newId = () => `id-${++count}`;
  const config = createConfig(structuredClone(defaultRoles), now);
  const library = createLibrary();
  refreshDefaultTeams(library, defaultTeams, config, now, newId);
  return { config, library, newId };
}
const template = (id) => defaultTemplates.find((item) => item.id === id);
const guided = (id, answers = {}) => {
  const model = template(id);
  return { template: model, values: resolveAnswers(model, Object.fromEntries(Object.entries(answers).map(([key, value]) => [answerKey(model, model.fields.find((field) => field.id === key)), value]))) };
};
const free = (text) => ({ text, templates: defaultTemplates });
const recommend = (state, request, extra) => recommendTeam({ ...state, request, ...extra });
const need = (request, id) => projectNeeds(request).needs.find((item) => item.id === id);

test("recommandation : les compétences des modèles et des rôles existent", () => {
  const roles = new Set(defaultRoles.map(({ id }) => id));
  for (const [id, { roles: full, partial }] of Object.entries(skills)) for (const role of [...full, ...partial]) assert.ok(roles.has(role), `${id} : ${role}`);
  for (const { id, skills: wanted, fields } of defaultTemplates) {
    for (const key of [...Object.keys(wanted), ...fields.flatMap(({ skill }) => skill ?? [])]) assert.ok(skills[key], `${id} : ${key}`);
  }
});

test("recommandation : chaque type de projet mène à une équipe adaptée", () => {
  const state = setup();
  const expected = { "web-app": "Tech Team", "ai-product": "AI Engineering Team", automation: "Business Process Automation Team", "ai-agent": "AI Agent Development Team", "technical-audit": "Architecture & Security Team",
    "quality-tests": "Quality Engineering Team", refactoring: "Software Modernization Team", "technical-docs": "Technical Documentation Team", training: "Learning Design Team",
    content: "Editorial Team", "linkedin-post": "Editorial Team", research: "Research & Analysis Team", product: "Product Strategy Team", project: "Project Management Team", marketing: "Marketing Strategy Team",
    artistic: "Creative Studio Team", company: "Business Strategy Team", recruitment: "Talent Acquisition Team", documents: "Research & Analysis Team", event: "Event Planning Team" };
  for (const [id, name] of Object.entries(expected)) {
    const advice = recommend(state, guided(id), { projectTeamIds: ["software-delivery"], currentTeamIds: ["software-delivery"] });
    assert.deepEqual([id, advice.kind, advice.best.team.name], [id, "team", name]);
    assert.ok(advice.best.coverage.every(({ reasons }) => reasons.length), id);
  }
  // Une équipe du projet qui convient passe avant l'équipe spécialisée d'Orcheflow.
  const mine = { ...structuredClone(state.library.teams.find(({ id }) => id === "product-strategy")), id: "mienne", name: "Mon équipe produit" };
  state.library.teams.push(mine);
  assert.equal(recommend(state, guided("product"), { projectTeamIds: ["mienne"] }).best.team.id, "mienne");
  assert.equal(recommend(state, guided("custom-project")).kind, "none");
  assert.equal(recommend(state, free("Bonjour")).kind, "none");
});

test("recommandation : les réponses changent les besoins, avec leurs raisons", () => {
  const plain = guided("web-app");
  assert.equal(need(plain, "aiEngineering"), undefined);
  const rich = guided("web-app", { product: "Un assistant conversationnel qui traite des données de santé", frontend: "React" });
  assert.deepEqual(need(rich, "aiEngineering").reasons, ["« assistant conversationnel »"]);
  assert.match(need(rich, "security").reasons.join(), /données de santé/); // Le mot est cité avec ses accents.
  assert.deepEqual(need(rich, "frontend").reasons, ["type de projet", "« React »"]);
  // Une réponse négative retire la compétence, une négation ne la demande pas.
  assert.equal(need(guided("web-app", { backend: "Aucun" }), "backend"), undefined);
  assert.equal(need(guided("web-app", { product: "Un catalogue sans paiement" }), "security"), undefined);
  assert.ok(need(guided("web-app", { auth: "Oui" }), "security"));
  // L'agent IA de Tech Team n'est utile que si la demande comporte de l'IA.
  const state = setup();
  const useful = (request) => { const team = state.library.teams.find(({ id }) => id === "tech-team"); return assess(state.config, team.agents, projectNeeds(request).needs).useful.map(({ name }) => name); };
  assert.ok(!useful(plain).includes("AI Engineer"));
  assert.ok(useful(rich).includes("AI Engineer"));
});

test("recommandation : la complexité renforce le cadrage et la relecture", () => {
  assert.equal(projectNeeds(guided("web-app", { product: "Un minuteur" })).complexity, "simple");
  const large = projectNeeds(guided("web-app", { product: `Plateforme multi-utilisateurs avec synchronisation. ${"Détail du besoin. ".repeat(60)}`, needs: Array.from({ length: 10 }, (_, index) => `Fonction ${index}`) }));
  assert.equal(large.complexity, "élevée");
  assert.equal(large.needs.find(({ id }) => id === "product").weight, 3);
});

test("recommandation : la saisie libre reconnaît le type de projet", () => {
  const state = setup();
  const web = recommend(state, free("Crée une application web de recettes avec React, sans paiement"));
  assert.deepEqual([web.type.id, web.detected, web.best.team.id], ["web-app", true, "tech-team"]);
  assert.equal(web.needs.some(({ id }) => id === "security"), false);
  // Le sujet d'un post n'est pas le travail à faire : il n'apporte qu'un expert.
  const post = recommend(state, free("Écris un post LinkedIn sur la sécurité des agents IA et des prompts"));
  assert.equal(post.type.id, "linkedin-post");
  assert.deepEqual([post.kind, post.best.team.id], ["team", "editorial"]);
  assert.match(post.needs.find(({ id }) => id === "expertise").reasons.join(), /sécurité/);
  // Dans une demande de logiciel, le vocabulaire d'un métier décrit l'application, pas le travail à faire.
  const app = recommend(state, free("Crée une application web pour gérer des recrutements, des contrats et le planning des événements"));
  assert.equal(app.best.team.id, "tech-team");
  for (const id of ["recruitment", "legal", "planning", "events"]) assert.equal(app.needs.some((item) => item.id === id), false, id);
  for (const [text, id] of [["Rédige une offre d’emploi pour un développeur Python", "talent-acquisition"], ["Prépare un business plan pour mon restaurant", "business-strategy"], ["Audit SEO de mon site", "marketing-strategy"],
    ["Organise un mariage de 80 personnes", "event-planning"], ["Rédige une clause de confidentialité", "legal-research"], ["Prépare un voyage de dix jours au Portugal", "travel-planning"], ["Fais une étude de marché sur les paniers de légumes", "market-research"]]) assert.equal(recommend(state, free(text)).best.team.id, id, text);
});

test("recommandation : une composition sur mesure comble l'absence d'équipe, sans rien créer", () => {
  const state = setup();
  state.library.teams = state.library.teams.filter(({ agents }) => !agents.some(({ roleId }) => ["redacteur-contenu", "copywriter", "community-manager", "growth-marketer"].includes(roleId)));
  const before = structuredClone(state.library);
  const advice = recommend(state, guided("linkedin-post", { subject: "Le télétravail" }));
  assert.equal(advice.kind, "custom");
  assert.deepEqual(advice.members.map(({ name, fromRole }) => [name, Boolean(fromRole)]), [["Rédacteur LinkedIn", true], ["Recruitment Reviewer", false], ["Technical Expert", false], ["Stratège marketing", true]]);
  assert.equal(new Set(advice.members.map(({ provider }) => provider)).size, 2); // Complémentarité par défaut…
  state.config.skillProviders = { writing: "Claude" };
  assert.equal(recommend(state, guided("linkedin-post")).members[0].provider, "Claude"); // … et préférence de l'utilisateur d'abord.
  assert.deepEqual(state.library, before);

  // La composition enregistrée est une équipe ordinaire, acceptée par le serveur.
  const team = createTeam({ name: "Éditoriale", mission: "Écrire", category: "Mes équipes", agents: teamAgents(state.config, advice.members, now, state.newId) }, now, "nouvelle");
  const originals = new Set(before.teams.flatMap(({ agents }) => agents.map(({ id }) => id)));
  assert.ok(team.agents.every((agent) => !originals.has(agent.id) && !("team" in agent) && !("fromRole" in agent)));
  state.library.teams.push(team);
  const space = { id: "s", teamIds: [] }; associateTeam(space, team.id);
  const { agents, teams } = JSON.parse(JSON.stringify(teamPayload(state.config, participantsOf(state.library, space, {}))));
  assert.equal(parseTeam(agents, teams).length, 4);
  // Elle est ensuite recommandée comme les autres.
  assert.equal(recommend(state, guided("linkedin-post")).best.team.id, "nouvelle");
});

test("recommandation : compléter une équipe garde ses agents et ajoute les seuls manquants", () => {
  const state = setup();
  const { needs } = projectNeeds(guided("ai-product"));
  const team = state.library.teams.find(({ id }) => id === "ai-engineering-team");
  const start = team.agents.map((agent) => ({ ...agent, team }));
  const missing = assess(state.config, start, needs).missing.map(({ id }) => id);
  assert.ok(missing.includes("testing"));
  const members = composeTeam({ ...state, needs, start });
  assert.deepEqual(members.slice(0, start.length).map(({ id }) => id), start.map(({ id }) => id));
  const result = assess(state.config, members, needs);
  assert.deepEqual(result.missing, []);
  assert.equal(result.useful.length, members.length);
  // Deux agents de même nom restent distincts.
  const twins = teamAgents(state.config, [members[0], members[0]], now, state.newId);
  assert.notEqual(twins[0].name, twins[1].name);
});

test("recommandation : équipes et rôles personnalisés comptent, agents inactifs et équipes vides non", () => {
  const state = setup();
  state.config.roles.push({ id: "perso", name: "Spécialiste chiffres", category: "Données", description: "Analyse de données et tableaux de bord.", instructions: "x" });
  const agent = (name, roleId, extra) => createAgent({}, { name, roleId, ...extra }, now, state.newId());
  assert.deepEqual(agentSkills(state.config, agent("Nadia", "perso")), { data: 0.5 });
  assert.equal(agentSkills(state.config, agent("Data Analyst", "perso")).data, 1);
  state.library.teams.push(createTeam({ name: "Chiffres", agents: [agent("Data Analyst", "perso"), agent("Business Analyst", "business-analyst"), agent("Dev", "developpeur-backend"), agent("QA", "qa-engineer")] }, now, "chiffres"),
    createTeam({ name: "Vide" }, now, "vide"));
  const advice = recommend(state, guided("data-analysis"));
  assert.equal(advice.best.team.id, "chiffres");
  assert.ok(!advice.ranking.some(({ team }) => team.id === "vide"));
  state.library.teams.find(({ id }) => id === "chiffres").agents[0].active = false;
  assert.notEqual(recommend(state, guided("data-analysis")).best.ratio, 1);
});

test("recommandation : sans équipe ni rôle adapté, les compétences manquantes sont signalées", () => {
  const state = setup();
  state.config.roles = state.config.roles.filter(({ id }) => ["product-owner", "developpeur-frontend"].includes(id));
  state.library.teams = [createTeam({ name: "Petite", agents: [createAgent({}, { name: "Front", roleId: "developpeur-frontend" }, now, "f")] }, now, "petite")];
  const advice = recommend(state, guided("web-app"));
  const result = advice.kind === "custom" ? advice.custom : advice.best;
  assert.equal(fitsWell(result), false);
  assert.ok(["backend", "design", "testing"].every((id) => result.missing.some((item) => item.id === id)));
});

test("recommandation : un modèle personnel garde ses compétences", () => {
  const state = setup();
  const model = normalizeTemplate({ id: "perso", name: "Mon audit", fields: [{ id: "a", type: "text", label: "Sujet", target: "context", group: "Demande" }], skills: { security: 3, architecture: 3, review: 3 } });
  assert.equal(recommend(state, { template: model, values: {} }).best.team.id, "architecture-security");
  const { skills: _skills, ...old } = model; // Modèle enregistré avant cette fonction.
  assert.equal(recommend(state, { template: old, values: {} }).kind, "none");
});
