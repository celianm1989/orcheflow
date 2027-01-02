import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CONFIG_STORAGE_KEY, chooseAgentSetting, copyName, createConfig, loadConfig, matchesSearch, searchOptions, mergeModels, migrateRoleNames, modelProblem,
  parseMarkdown, providers, refreshDefaultRoles, replaceUsage, resolveAgent, resolveSetting, restoreInstructions, roleProblem, saveConfig, usageOf,
} from "../../web/conversation-store.js";
import { commonInstructions, modelPattern } from "../agent-role.ts";
import { defaultRoles } from "../default-roles.ts";

const now = "2026-12-31T10:00:00Z";
const fresh = () => createConfig(structuredClone(defaultRoles), now);
function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return { getItem(key) { return values.get(key) ?? null; }, setItem(key, value) { values.set(key, value); } };
}

test("rôles prédéfinis : les 95 rôles sont complets, distincts et valides", () => {
  assert.deepEqual(defaultRoles.map(({ name }) => name), [
    "Product Owner", "Product Manager", "Business Analyst", "UX Designer", "UI Designer", "Directeur artistique", "Tech Lead", "Architecte logiciel",
    "Développeur Frontend", "Développeur Backend", "Développeur Full Stack", "Code Reviewer", "AI Architect", "AI Engineer", "Prompt Engineer", "AI Evaluator",
    "QA Engineer", "QA Automation Engineer", "Security Engineer", "Enseignant", "Ingénieur pédagogique", "Release Manager", "Technical Writer", "Rédacteur LinkedIn",
    "Rédacteur de contenu", "Relecteur de documents", "Expert métier", "Analyste recherche", "Stratège marketing", "Stratège d’entreprise", "Analyste financier", "Spécialiste recrutement",
    "Analyste juridique", "Chef de projet", "Consultant en organisation", "Organisateur d’événements",
    "Community Manager", "Copywriter", "Consultant SEO", "Responsable communication", "Brand Manager", "Growth Marketer", "Responsable RH", "Responsable QVCT", "Coach professionnel", "Rédacteur pédagogique", "Concepteur e-learning",
    "Évaluateur pédagogique", "Stratège créatif", "Chercheur visuel", "Graphiste", "Illustrateur", "Photographe", "Vidéaste", "Scénariste", "Game Designer", "Architecte d’intérieur", "Styliste", "Responsable innovation",
    "Business Developer", "Commercial", "Account Manager", "Customer Success Manager", "Responsable service client", "Responsable e-commerce", "Responsable boutique", "Comptable", "Auditeur", "Gestionnaire administratif",
    "Responsable des achats", "Responsable conformité", "DPO", "Responsable des risques", "Sociologue", "Psychosociologue", "Statisticien", "Documentaliste", "Journaliste", "Travel Planner", "Programmateur culturel", "Restaurateur",
    "Spécialiste prévention santé", "Diététicien", "Éducateur spécialisé", "Travailleur social", "Coordinateur de soins", "Agent immobilier", "Gestionnaire immobilier", "Architecte du bâtiment", "Responsable logistique",
    "Responsable qualité", "Responsable production", "Responsable maintenance", "Consultant environnemental", "Assistant polyvalent",
  ]);
  const config = fresh();
  for (const role of config.roles) {
    assert.equal(roleProblem(config, role, role.id), undefined, role.name);
    const blocks = parseMarkdown(role.instructions);
    assert.deepEqual(blocks.filter(({ type }) => type === "heading").map(({ text }) => text), [
      "Mission", "Expertises", "Responsabilités", "Informations nécessaires", "Méthode de travail", "Livrables", "Critères de qualité", "Limites"], role.name);
    assert.ok(blocks.every(({ type, text }, index) => type !== "heading" || blocks[index + 1]?.type !== "heading" && text), role.name);
    assert.doesNotMatch(role.instructions, /Codex|Claude/, role.name);
    for (const rule of commonInstructions.split("\n").filter((line) => line.startsWith("- "))) assert.ok(!role.instructions.includes(rule), `${role.name} : ${rule}`);
    assert.equal(role.createdAt, now);
  }
  assert.equal(new Set(config.roles.map(({ id }) => id)).size, 95);
  assert.equal(new Set(config.roles.map(({ instructions }) => parseMarkdown(instructions)[1].text)).size, 95);
  for (const provider of ["Codex", "Claude"]) assert.ok(config.roles.some(({ id }) => id === config.defaults.roleIds[provider]));
});

test("mise à jour : seuls les rôles prédéfinis jamais modifiés reçoivent les nouveaux profils", () => {
  const old = defaultRoles.map((role) => ({ ...role, instructions: `Ancien ${role.id}` }));
  const config = createConfig(structuredClone(old), now);
  const later = "2026-12-31T12:00:00Z";
  const find = (id) => config.roles.find((role) => role.id === id);
  Object.assign(find("tech-lead"), { instructions: "Mes consignes", updatedAt: later });
  Object.assign(find("qa-engineer"), { name: "Ma QA", updatedAt: later });
  config.roles = config.roles.filter(({ id }) => id !== "enseignant");
  const custom = { id: "x", name: "Juriste", category: "Droit", description: "d", instructions: "i", createdAt: now, updatedAt: now };
  config.roles.push({ ...custom });
  config.defaults.roleIds.Claude = "tech-lead";
  const ids = config.roles.map(({ id }) => id);
  assert.equal(refreshDefaultRoles(config, defaultRoles), true);
  assert.deepEqual(config.roles.map(({ id }) => id), ids);
  assert.equal(find("product-owner").instructions, defaultRoles[0].instructions);
  assert.equal(find("product-owner").createdAt, now);
  assert.equal(find("tech-lead").instructions, "Mes consignes");
  assert.deepEqual([find("qa-engineer").name, find("qa-engineer").instructions], ["Ma QA", "Ancien qa-engineer"]);
  assert.equal(find("enseignant"), undefined);
  assert.deepEqual(find("x"), custom);
  assert.deepEqual(config.defaults.roleIds, { Codex: "product-owner", Claude: "tech-lead" });
  assert.equal(refreshDefaultRoles(config, defaultRoles), false);

  const preset = (id) => defaultRoles.find((role) => role.id === id);
  restoreInstructions(find("tech-lead"), preset("tech-lead"), "2026-12-31T13:00:00Z");
  assert.deepEqual(find("tech-lead"), { ...preset("tech-lead"), createdAt: now, updatedAt: now });
  restoreInstructions(find("qa-engineer"), preset("qa-engineer"), "2026-12-31T13:00:00Z");
  assert.deepEqual(find("qa-engineer"), { ...preset("qa-engineer"), name: "Ma QA", createdAt: now, updatedAt: "2026-12-31T13:00:00Z" });
});

test("nouveau rôle prédéfini : ajouté une fois à une bibliothèque déjà enregistrée, sans toucher au reste", () => {
  const later = "2027-01-01T10:00:00Z";
  const added = ["ai-architect", "release-manager", "redacteur-linkedin"];
  // Bibliothèque enregistrée avant ces rôles : elle ne sait pas encore quels rôles elle a reçus.
  const saved = () => {
    const { presetIds: _, ...config } = createConfig(structuredClone(defaultRoles.filter(({ id }) => !added.includes(id))), now);
    config.roles = config.roles.filter(({ id }) => id !== "enseignant");
    Object.assign(config.roles.find(({ id }) => id === "tech-lead"), { instructions: "Mes consignes", updatedAt: later });
    return config;
  };
  const config = saved();
  const before = structuredClone(config.roles);
  assert.equal(refreshDefaultRoles(config, defaultRoles, later), true);
  assert.deepEqual(config.roles, [...before, ...defaultRoles.filter(({ id }) => added.includes(id)).map((role) => ({ ...role, createdAt: later, updatedAt: later }))]);
  assert.equal(refreshDefaultRoles(config, defaultRoles, later), false);
  // Supprimés ensuite, ils ne reviennent pas, même après un enregistrement.
  config.roles = config.roles.filter(({ id }) => !added.includes(id));
  const storage = memoryStorage();
  saveConfig(storage, config);
  const reloaded = loadConfig(storage);
  assert.equal(refreshDefaultRoles(reloaded, defaultRoles, later), false);
  assert.deepEqual(reloaded.roles, before);
  // Une bibliothèque qui a déjà reçu le rédacteur LinkedIn ne reçoit que l'architecte.
  const recent = createConfig(structuredClone(defaultRoles.filter(({ id }) => id !== "ai-architect")), now);
  const count = recent.roles.length;
  assert.equal(refreshDefaultRoles(recent, defaultRoles, later), true);
  assert.deepEqual(recent.roles.slice(count).map(({ id }) => id), ["ai-architect"]);
  // Un rôle personnel de même nom reste seul et intact.
  const named = saved();
  named.roles.push({ id: "x", name: "redacteur linkedin", category: "Moi", description: "d", instructions: "i", createdAt: now, updatedAt: now },
    { id: "y", name: "ai architect", category: "Moi", description: "d", instructions: "i", createdAt: now, updatedAt: now }, { id: "z", name: "release manager", category: "Moi", description: "d", instructions: "i", createdAt: now, updatedAt: now });
  const mine = structuredClone(named.roles);
  refreshDefaultRoles(named, defaultRoles, later);
  assert.deepEqual(named.roles, mine);
});

test("aperçu Markdown : titres, listes, paragraphes et texte brut", () => {
  assert.deepEqual(parseMarkdown("## Mission\r\nLigne 1\nLigne 2\n\n- a\n* b\n  suite\n2. c\n3. d\n\n<b>x</b>\n#sans titre"), [
    { type: "heading", level: 2, text: "Mission" }, { type: "p", text: "Ligne 1\nLigne 2" }, { type: "ul", items: ["a", "b suite"] },
    { type: "ol", items: ["c", "d"], start: 2 }, { type: "p", text: "<b>x</b>\n#sans titre" },
  ]);
  assert.deepEqual(parseMarkdown(""), []);
});

test("configuration : un rôle supprimé, modifié ou ajouté le reste après un redémarrage", () => {
  const storage = memoryStorage();
  assert.equal(loadConfig(storage), undefined);
  const config = fresh();
  config.roles = config.roles.filter(({ id }) => id !== "enseignant");
  config.roles[0].instructions = "Mes consignes";
  config.roles.push({ id: "x", name: "Juriste", category: "Droit", description: "d", instructions: "i", createdAt: now, updatedAt: now });
  assert.equal(saveConfig(storage, config), true);
  assert.deepEqual(loadConfig(storage), config);
  assert.equal(loadConfig(memoryStorage({ [CONFIG_STORAGE_KEY]: "not-json" })), undefined);
  assert.equal(saveConfig({ setItem() { throw new Error("quota"); } }, config), false);
});

test("rôles : champs obligatoires, doublons, copie et recherche", () => {
  const config = fresh();
  const values = { name: "Juriste", category: "Droit", description: "Relit", instructions: "Relis" };
  assert.equal(roleProblem(config, values), undefined);
  for (const field of Object.keys(values)) assert.match(roleProblem(config, { ...values, [field]: "  " }), /Indiquez/);
  assert.match(roleProblem(config, { ...values, name: " developpeur  FULL stack" }), /existe déjà/);
  assert.equal(roleProblem(config, { ...values, name: "Product owner" }, "product-owner"), undefined);
  assert.equal(copyName(config, "Tech Lead"), "Tech Lead (copie)");
  config.roles.push({ ...config.roles[0], id: "c", name: "Tech Lead (copie)" });
  assert.equal(copyName(config, "Tech Lead"), "Tech Lead (copie 2)");
  assert.equal(matchesSearch("developpement ACCESSIBLES", "Développeur Frontend", "Développement", "interfaces accessibles"), true);
  assert.equal(matchesSearch("cuisine", "Développeur Frontend"), false);
  assert.equal(matchesSearch("", "x"), true);
  const options = ["Architecture Team", "Technical Advisory Team", "Tech Team", "Design"].map((label) => ({ label, search: label.startsWith("Archi") ? "Tech Lead" : "" }));
  assert.deepEqual(searchOptions(options, "tech team").map(({ label }) => label), ["Tech Team", "Technical Advisory Team", "Architecture Team"]);
  assert.deepEqual(searchOptions(options, ""), options);
});

test("héritage : conversation, puis projet, puis Orcheflow, puis fournisseur", () => {
  const config = fresh();
  const agent = (space, thread, provider = "Claude") => {
    const { role, roleSource, model, modelSource } = resolveAgent(config, space, thread, provider);
    return [role.id, roleSource, model, modelSource];
  };
  assert.deepEqual(agent({}, {}), ["developpeur-full-stack", "Orcheflow", "", "Orcheflow"]);
  const space = { roleIds: { Claude: "tech-lead" }, models: { Claude: "opus" } };
  assert.deepEqual(agent(space, {}), ["tech-lead", "projet", "opus", "projet"]);
  assert.deepEqual(agent(space, { roleIds: { Claude: "qa-engineer" }, models: { Claude: "" } }), ["qa-engineer", "conversation", "", "conversation"]);
  assert.deepEqual(agent(space, {}, "Codex"), ["product-owner", "Orcheflow", "gpt-6.2-sol", "Orcheflow"]);
  assert.deepEqual(agent(space, { roleIds: { Claude: "inconnu" } }).slice(0, 2), ["tech-lead", "projet"]);
  assert.equal(resolveSetting(config, { rounds: "3" }, { rounds: "1" }, "rounds"), "1");
  assert.equal(resolveSetting(config, { rounds: "3" }, {}, "rounds"), "3");
  assert.equal(resolveSetting(config, undefined, {}, "rounds"), undefined);
  // Le choix d'une conversation ne touche pas une autre et peut être annulé.
  const first = { roleIds: { Codex: "tech-lead" } };
  const second = chooseAgentSetting(first, "roleIds", "Claude", "tech-lead");
  assert.deepEqual(first, { roleIds: { Codex: "tech-lead" } });
  assert.deepEqual(chooseAgentSetting(second, "roleIds", "Claude", undefined), first);
});

test("suppression d’un rôle utilisé : usages signalés puis remplacés, historique intact", () => {
  const config = fresh();
  const library = { teams: [{ name: "P", agents: [{ name: "Paul", provider: "Codex", roleId: "product-owner", model: "" }] }, { name: "Q", agents: [] }] };
  const turns = [{ agents: { Codex: { role: "Product Owner", instructions: "Anciennes" } } }];
  const threads = [{ title: "T", turns }];
  const usage = usageOf(config, library, "roleIds", "product-owner");
  assert.deepEqual([usage.defaults, usage.agents.map(({ agent, team }) => [agent.name, team.name])], [false, [["Paul", "P"]]]);
  replaceUsage(config, library, "roleIds", "product-owner", "tech-lead");
  assert.deepEqual(library.teams.map(({ agents }) => agents.map(({ roleId }) => roleId)), [["tech-lead"], []]);
  assert.deepEqual(config.defaults.roleIds, { Codex: "tech-lead", Claude: "developpeur-full-stack" });
  assert.equal(threads[0].turns[0].agents.Codex.instructions, "Anciennes");
});

test("modèles : identifiants validés, fournisseurs séparés, liste locale fusionnée ou réduite", () => {
  const config = fresh();
  const problem = (id, previous) => modelProblem(config, "Claude", id, modelPattern.source, previous);
  for (const id of ["claude-opus-5-6", "opus[1m]", "us.anthropic.claude:0", "org/model@1"]) assert.equal(problem(id), undefined, id);
  for (const id of ["", "--model", "a b", "a&calc", "a|b", "%PATH%", 'a"b', "a\nb", "x".repeat(101)]) assert.match(problem(id), /invalide/, id);
  assert.match(problem("opus"), /déjà/);
  assert.equal(problem("opus", "opus"), undefined);
  assert.equal(modelProblem(config, "Codex", "opus", modelPattern.source), undefined);
  assert.equal(mergeModels(config, "Codex", [{ id: "gpt-6.2-sol", label: "Autre" }, { id: "gpt-6-luna", label: "Luna" }]), 1);
  assert.deepEqual(config.models.Codex.map(({ label }) => label), ["GPT-6.2-Sol", "Luna"]);
  const library = { teams: [{ agents: providers.map((provider) => ({ provider, model: "gpt-6.2-sol" })) }] };
  assert.equal(usageOf(config, library, "models", "gpt-6.2-sol", "Codex").defaults, true);
  replaceUsage(config, library, "models", "gpt-6.2-sol", undefined, "Codex");
  assert.deepEqual(library.teams[0].agents.map(({ model }) => model), ["", "gpt-6.2-sol"]);
  assert.equal(config.defaults.models.Codex, "");
});

test("migration : les rôles saisis avant la bibliothèque sont conservés", () => {
  const config = fresh();
  let count = 0;
  const owners = [
    { settings: { mode: "autonomous", roles: { Codex: "Product Owner", Claude: "Ingénieur développeur" } } },
    { settings: { roles: { Codex: "Conteur", Claude: "conteur" } } }, { settings: {} }, {},
  ];
  migrateRoleNames(config, owners, now, () => `new-${++count}`);
  assert.deepEqual(owners[0].settings, { mode: "autonomous", roleIds: { Codex: "product-owner", Claude: "developpeur-full-stack" } });
  assert.deepEqual(owners[1].settings, { roleIds: { Codex: "new-1", Claude: "new-1" } });
  assert.equal(config.roles.length, defaultRoles.length + 1);
  assert.equal(roleProblem(config, config.roles.at(-1), "new-1"), undefined);
  assert.deepEqual(owners.slice(2), [{ settings: {} }, {}]);
});
