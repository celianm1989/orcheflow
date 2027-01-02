import assert from "node:assert/strict";
import { test } from "node:test";
import { createConfig, createLibrary, refreshDefaultTeams } from "../../web/conversation-store.js";
import { domainOf, domains, missionsOf, missionTemplate } from "../../web/professions.js";
import { answerKey, answerProblems, copyTemplate, defaultTemplates, normalizeTemplate, preparePrompt, rememberAnswers, resolveAnswers } from "../../web/prompt-model.js";
import { fitsWell, recommendTeam, skills } from "../../web/team-recommender.js";
import { defaultRoles } from "../default-roles.ts";
import { defaultTeams } from "../default-teams.ts";

const now = "2027-01-02T10:00:00Z";
const template = (id) => defaultTemplates.find((item) => item.id === id);
const answers = (model, values) => Object.fromEntries(Object.entries(values).map(([id, value]) => [answerKey(model, model.fields.find((field) => field.id === id)), value]));
const every = domains.flatMap((domain) => domain.professions.flatMap((profession) => profession.missions.map((mission) => ({ domain, profession, mission }))));
const adapt = ({ domain, profession, mission }) => missionTemplate(template(mission.templateId), { domainId: domain.id, profession: profession.name, mission: mission.name });

test("métiers : chaque mission ouvre un modèle existant, et tous les modèles restent accessibles", () => {
  assert.equal(domains.length, 13);
  assert.equal(new Set(domains.map(({ id }) => id)).size, domains.length);
  for (const { id, professions, skills: wanted = {} } of domains) {
    assert.equal(new Set(professions.map(({ name }) => name)).size, professions.length, id);
    for (const key of Object.keys(wanted)) assert.ok(skills[key], key);
  }
  for (const { profession, mission } of every) { assert.ok(template(mission.templateId), `${profession.name} : ${mission.templateId}`); assert.doesNotMatch(mission.name ?? "", /\|/); }
  const reached = new Set(every.map(({ mission }) => mission.templateId));
  assert.deepEqual(defaultTemplates.map(({ id }) => id).filter((id) => !reached.has(id)), ["custom-project"]);
  // Sans métier, toutes les missions du domaine sont proposées, une seule fois.
  const all = missionsOf("education").map(({ templateId, name }) => `${templateId}/${name}`);
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual(missionsOf("hr", "Recruteur").map(({ name }) => name), ["Offre d’emploi", "Grille d’entretien"]);
  assert.deepEqual(missionsOf("inconnu"), []);
});

test("métiers : la mission précise le formulaire sans changer le modèle ni les réponses", () => {
  const before = structuredClone(defaultTemplates);
  const interview = missionTemplate(template("recruitment"), { domainId: "hr", profession: "Recruteur", mission: "Grille d’entretien" });
  assert.deepEqual([interview.id, interview.name, resolveAnswers(interview, {}).deliverables], ["recruitment", "Grille d’entretien", ["Grille d’entretien"]]);
  assert.equal(interview.fields.length, template("recruitment").fields.length);
  // Une mission d'un métier décrit d'abord un processus ; une équipe technique l'automatise.
  const outcome = (choice) => resolveAnswers(missionTemplate(template("automation"), choice), {}).outcome;
  assert.match(outcome({ domainId: "hr", mission: "Processus internes" }), /par écrit/);
  assert.match(outcome({ domainId: "software", mission: "Automatisation d’une tâche technique" }), /réalisée/);
  assert.match(outcome({}), /réalisée/);
  // Sans domaine, ou avec une mission inconnue, le modèle générique reste utilisable.
  assert.equal(missionTemplate(template("content"), {}), template("content"));
  assert.equal(missionTemplate(template("content"), { domainId: "hr", mission: "Ancienne mission" }).name, template("content").name);
  assert.equal(missionTemplate(undefined, { domainId: "hr" }), undefined);
  assert.deepEqual(defaultTemplates, before);
});

test("métiers : le choix suit la demande, sans donnée superflue dans le prompt", () => {
  const model = missionTemplate(template("recruitment"), { domainId: "hr", profession: "Recruteur", mission: "Offre d’emploi" });
  const sent = preparePrompt(model, { answers: answers(model, { subject: "AI Engineer", requiredSkills: ["Python"], salaryMin: "65", salaryMax: "80" }) });
  assert.match(sent.text, /^# Offre d’emploi : AI Engineer\n/);
  assert.match(sent.text, /- Métier ou domaine : Recruteur \(Ressources humaines\)/);
  assert.doesNotMatch(sent.text, /undefined|\n\n\n/);
  assert.deepEqual(sent.guided.choice, { domainId: "hr", profession: "Recruteur", mission: "Offre d’emploi" });
  const space = {};
  rememberAnswers(space, sent);
  assert.deepEqual(space.promptAnswers.choice, sent.guided.choice);
});

test("métiers : les garde-fous sont toujours écrits dans la demande", () => {
  const expected = { finance: /valider les livrables financiers par un professionnel/, legal: /validation obligatoire d’un professionnel/, health: /aucun diagnostic/ };
  for (const item of every) {
    const model = adapt(item);
    const values = Object.fromEntries(model.fields.filter(({ required }) => required).map((field) => [answerKey(model, field), field.type === "list" ? ["Sujet"] : "Sujet"]));
    const { text, problem } = preparePrompt(model, { answers: values });
    assert.equal(problem, undefined, item.mission.name);
    if (expected[item.domain.id]) assert.match(text, expected[item.domain.id], item.mission.name);
    for (const rule of model.rules) assert.ok(text.includes(rule), `${item.mission.name} : ${rule}`);
  }
  assert.match(template("recruitment").rules.join(), /évaluation finale des candidats à une personne/);
  assert.match(template("artistic").rules.join(), /que si un outil disponible/);
  // Un modèle copié par l'utilisateur garde les règles du modèle d'origine.
  assert.deepEqual(normalizeTemplate(copyTemplate(defaultTemplates, template("recruitment"), "copie")).rules, template("recruitment").rules);
  assert.ok(domainOf("legal").rules.length);
});

test("métiers : la rémunération maximale ne peut pas être inférieure à la minimale", () => {
  const model = template("recruitment");
  const problems = (salaryMin, salaryMax) => Object.keys(answerProblems(model, resolveAnswers(model, answers(model, { subject: "Poste", salaryMin, salaryMax }))));
  assert.deepEqual(problems("80", "65"), ["salaryMax"]);
  for (const [low, high] of [["65", "80"], ["65", "65"], ["65", ""], ["", "80"]]) assert.deepEqual(problems(low, high), [], `${low}-${high}`);
});

test("métiers : chaque mission reçoit une recommandation utilisable", () => {
  let count = 0;
  const config = createConfig(structuredClone(defaultRoles), now); const library = createLibrary();
  refreshDefaultTeams(library, defaultTeams, config, now, () => `id-${++count}`);
  for (const item of every) {
    const model = adapt(item);
    const advice = recommendTeam({ config, library, request: { template: model, values: resolveAnswers(model, {}) } });
    const label = `${item.domain.name} · ${item.mission.name ?? model.name}`;
    assert.ok(fitsWell(advice.kind === "custom" ? advice.custom : advice.best), label);
    if (item.domain.id === "legal") assert.match(advice.best.team.id, /^(legal-research|compliance-risk)$/, label);
    if (item.mission.team) assert.deepEqual([label, advice.kind, advice.best.team.id], [label, "team", item.mission.team]);
    if (item.mission.team) assert.equal(advice.best.useful.length, advice.best.agents.length, label);
    if (item.domain.id === "finance") assert.ok((advice.kind === "custom" ? advice.custom : advice.best).coverage.some(({ id, level }) => id === "finance" && level === 1), label);
  }
});

test("métiers : chaque métier a son rôle ou un rôle existant qui fait le même travail", () => {
  const covered = { "Responsable marketing": "stratege-marketing", "Content Manager": "stratege-marketing", "Chargé de relations presse": "responsable-communication", Recruteur: "specialiste-recrutement", "Talent Acquisition Manager": "specialiste-recrutement",
    "Responsable formation": "ingenieur-pedagogique", "Consultant RH": "consultant-organisation", "Gestionnaire RH": "responsable-rh", Formateur: "enseignant", "Professeur particulier": "enseignant", "Responsable pédagogique": "ingenieur-pedagogique",
    "Auteur de manuels": "redacteur-pedagogique", Entrepreneur: "stratege-entreprise", "Consultant en stratégie": "stratege-entreprise", "Consultant en transformation": "consultant-organisation", "Directeur des opérations": "consultant-organisation",
    "Chargé de prospection": "commercial", "Responsable fidélisation": "customer-success-manager", "Contrôleur de gestion": "analyste-financier", "Directeur financier": "analyste-financier", Juriste: "analyste-juridique", Avocat: "analyste-juridique",
    "Consultant RGPD": "dpo", Chercheur: "analyste-recherche", Analyste: "analyste-recherche", Étudiant: "analyste-recherche", "Organisateur d’événements": "organisateur-evenements", "Wedding Planner": "organisateur-evenements",
    "Responsable événementiel": "organisateur-evenements", "Agent de voyages": "travel-planner", "Responsable culturel": "programmateur-culturel", "Professionnel de santé": "specialiste-prevention-sante", "Responsable d’établissement": "consultant-organisation",
    Architecte: "architecte-batiment" };
  const ids = new Set(defaultRoles.map(({ id }) => id)); const names = new Set(defaultRoles.map(({ name }) => name));
  for (const { domain, profession } of every) if (domain.id !== "software") assert.ok(names.has(profession.name) || ids.has(covered[profession.name]), `${domain.name} : ${profession.name}`);
  // Les rôles sensibles portent leur garde-fou, y compris hors du mode guidé.
  const limits = (id) => defaultRoles.find((role) => role.id === id).instructions.split("## Limites")[1];
  for (const id of ["comptable", "auditeur", "responsable-achats", "gestionnaire-administratif"]) assert.match(limits(id), /validé par un professionnel/, id);
  for (const id of ["dpo", "responsable-conformite", "responsable-risques"]) assert.match(limits(id), /validation humaine qualifiée/, id);
  for (const id of ["specialiste-prevention-sante", "dieteticien", "educateur-specialise", "travailleur-social", "coordinateur-soins"]) assert.match(limits(id), /Ne pose aucun diagnostic/, id);
});
