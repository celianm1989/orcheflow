import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createUiServer } from "./server.ts";
import {
  AGENTS_CHOICE, answerKey, answerProblems, buildPrompt, contextEntries, copyTemplate, createField, createTemplate, currentPrompt, defaultTemplates, hasAnswers, hasOptions, loadTemplates, normalizeTemplate, OTHER_CHOICE,
  prefill, preparePrompt, promptLimit, promptSections, relevantFields, rememberAnswers, resolveAnswers, saveTemplates, templateProblem,
} from "../../web/prompt-model.js";
import { loadSpaces, saveConversations, loadConversations, saveSpaces, spacePayload } from "../../web/conversation-store.js";

const template = (id) => defaultTemplates.find((item) => item.id === id);
const memoryStorage = () => { const values = new Map(); return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); } }; };
/** Réponses données par identifiant de champ, rangées comme le fait le formulaire. */
const answer = (model, values) => Object.fromEntries(Object.entries(values).map(([id, value]) => [answerKey(model, model.fields.find((field) => field.id === id)), value]));
const prompt = (id, values, space) => { const model = template(id); return currentPrompt(model, { answers: answer(model, values) }, space).text; };
const section = (text, title) => text.split(`\n## ${title}\n\n`)[1]?.split("\n\n## ")[0];

test("prompt : les 25 types de projet ont un modèle valide, court au départ, avec des exemples et des repères", () => {
  assert.equal(defaultTemplates.length, 25);
  assert.equal(new Set(defaultTemplates.map(({ id }) => id)).size, 25);
  const types = new Set();
  for (const model of defaultTemplates) {
    assert.equal(templateProblem(defaultTemplates, model), undefined, model.name);
    assert.equal(new Set(model.fields.map(({ id }) => id)).size, model.fields.length, model.name);
    const required = model.fields.filter((field) => field.required);
    assert.ok(required.length >= 1 && required.length <= 2, `${model.name} : ${required.length} champs obligatoires`);
    for (const field of model.fields) {
      const name = `${model.name} · ${field.label}`;
      types.add(field.type);
      assert.ok(Object.hasOwn(promptSections, field.target), name);
      assert.ok(field.group, name);
      if (["text", "textarea", "list", "number"].includes(field.type)) assert.match(field.placeholder ?? "", /^Ex\. /, name);
      // Une option masquée n'ajoute rien au prompt sans que l'utilisateur le voie.
      if (field.advanced) assert.ok(field.default === undefined && !field.required, name);
      if (field.when) assert.ok(model.fields.some(({ id }) => id === field.when.field), name);
      // Un point d'interrogation ajouterait une question que l'utilisateur n'a pas posée.
      assert.doesNotMatch([field.label, ...field.options ?? []].join(" "), /\?/, name);
    }
    assert.ok(model.fields.some(({ id }) => id === "autonomy") && model.fields.some(({ id }) => id === "notes"), model.name);
  }
  assert.deepEqual([...types].sort(), ["checkbox", "list", "multiselect", "number", "radio", "select", "text", "textarea"]);
});

test("prompt : le texte est généré par sections, sans section vide ni information inventée", () => {
  const text = prompt("web-app", { name: "Carnet", product: "Gérer des recettes", needs: ["Ajouter une recette", " ", "Chercher"], frontend: "React", database: "DuckDB" });
  assert.match(text, /^# Développement d’une application web : Carnet\n/);
  assert.equal(section(text, "Contexte"), "Gérer des recettes");
  assert.match(section(text, "Exigences fonctionnelles"), /\*\*Fonctionnalités principales\*\*\n- Ajouter une recette\n- Chercher\n\n- Adaptation aux mobiles/);
  // Décisions imposées et décisions déléguées sont distinguées.
  assert.match(section(text, "Exigences techniques"), /- Framework frontend : React \(choix imposé\)\n- Base de données : DuckDB \(choix imposé\)/);
  assert.match(section(text, "Décisions laissées aux agents"), /- Backend\n- Authentification$/);
  for (const absent of ["Problématique", "Ressources", "Contraintes"]) assert.equal(section(text, absent), undefined, absent);
  assert.doesNotMatch(text, /undefined|__|Services externes|Palette|\n\n\n/);
});

test("prompt : LinkedIn et produit IA suivent leurs propres champs", () => {
  const post = prompt("linkedin-post", { subject: "Télétravail", tone: "Simple", avoid: ["game changer"], visual: "Proposer une idée de visuel", visualDetails: "Tableau", variants: "2" });
  assert.match(post, /^# Publication LinkedIn : Télétravail/);
  assert.match(section(post, "Forme attendue"), /- Ton rédactionnel : Simple\n- Longueur souhaitée : Moyenne/);
  assert.equal(section(post, "Contraintes"), "- Expressions à éviter : game changer");
  assert.equal(section(post, "Ressources"), "- Description du visuel : Tableau");
  assert.doesNotMatch(post, /frontend|Base de données/);
  const product = prompt("ai-product", { problem: "Relire les contrats", rag: "Oui", aiProviders: ["Claude"], privacy: ["Aucune donnée personnelle"] });
  assert.match(section(product, "Exigences techniques"), /- Utilisation d’un RAG : Oui \(choix imposé\)/);
  assert.match(section(product, "Contraintes"), /- Modèles ou fournisseurs autorisés : Claude\n- Contraintes de confidentialité : Aucune donnée personnelle/);
});

test("prompt : un champ conditionnel masqué ne part pas, même rempli", () => {
  const model = template("linkedin-post");
  const values = resolveAnswers(model, answer(model, { subject: "Sujet", visual: "Aucun", visualDetails: "Photo" }));
  assert.ok(!relevantFields(model, values).some(({ id }) => id === "visualDetails"));
  assert.doesNotMatch(buildPrompt(model, values), /Photo/);
  const loop = { ...createTemplate("x"), name: "Boucle", fields: [{ ...createField("a"), label: "A", when: { field: "b", is: ["1"] } }, { ...createField("b"), label: "B", when: { field: "a", is: ["1"] } }] };
  assert.equal(relevantFields(loop, {}).length, 0);
});

test("prompt : chaque réponse est contrôlée selon son type", () => {
  const model = template("quality-tests");
  const problems = (values) => answerProblems(model, resolveAnswers(model, answer(model, values)));
  assert.deepEqual(Object.keys(problems({})), ["subject"]);
  assert.deepEqual(problems({ subject: "Panier" }), {});
  assert.match(problems({ subject: "Panier", coverage: "120" }).coverage, /maximum est 100/);
  assert.match(problems({ subject: "Panier", coverage: "80,5" }).coverage, /entier/);
  assert.match(problems({ subject: "Panier", coverage: "?" }).coverage, /nombre/);
  assert.match(problems({ subject: "Panier", testFramework: OTHER_CHOICE }).testFramework, /Précisez/);
  assert.match(problems({ subject: "x".repeat(301) }).subject, /300/);
  assert.match(answerProblems(template("bug-fix"), { subject: "a", actual: "b", reproducible: "Jamais" }).reproducible, /n’est plus proposé/);
});

test("prompt : les informations du projet sont proposées avec leur origine, sans remplacer une réponse", () => {
  const space = {
    name: "Blog vélo", description: "Un blog sur la mobilité", references: [],
    instructions: "- **Ton** : direct et chaleureux\nPublic cible : cyclistes débutants\n\n## Expressions à éviter\n- incontournable\n- game changer",
    memory: "## Objectifs\n\n## Contraintes\n- Pas de photo de clients\n\n## Appel à l'action\nPoser une question",
  };
  assert.equal(contextEntries(space.instructions).get("ton"), "direct et chaleureux");
  const post = template("linkedin-post");
  const proposed = prefill(post, space);
  assert.deepEqual(proposed.tone, { value: "direct et chaleureux", source: "des instructions du projet" });
  assert.deepEqual(proposed.avoid.value, ["incontournable", "game changer"]);
  assert.deepEqual(proposed.callToAction, { value: "Poser une question", source: "de la mémoire du projet" });
  assert.equal(proposed.context.value, "Un blog sur la mobilité");
  const values = resolveAnswers(post, answer(post, { tone: "", audience: "Élus" }), proposed);
  assert.equal(values.tone, ""); // Effacer une proposition la garde effacée.
  assert.equal(values.audience, "Élus");
  const web = prefill(template("web-app"), space);
  assert.deepEqual([web.name.value, web.product.value, web.constraints.value], ["Blog vélo", "Un blog sur la mobilité", ["Pas de photo de clients"]]);
  assert.equal(web.goal, undefined);
  assert.deepEqual(prefill(post, undefined), {});
});

test("prompt : les réponses communes suivent le changement de type et la demande suivante du même projet", () => {
  const web = template("web-app");
  const answers = answer(web, { name: "Carnet", product: "Recettes", audience: "Familles", frontend: "React", needs: ["Ajouter"] });
  const mobile = resolveAnswers(template("mobile-app"), answers);
  assert.deepEqual([mobile.name, mobile.product, mobile.needs], ["Carnet", "Recettes", ["Ajouter"]]);
  // Un choix propre à un modèle ne fuit pas dans un autre, et le retour au premier le retrouve.
  assert.doesNotMatch(buildPrompt(template("mobile-app"), mobile), /React \(/);
  assert.equal(resolveAnswers(web, answers).frontend, "React");

  const space = { id: "s", name: "Projet", description: "", instructions: "", memory: "", references: [], folder: { root: "C:\\p" } };
  const sent = preparePrompt(web, { answers }, space);
  rememberAnswers(space, sent);
  assert.equal(sent.title, "Développement d’une application web : Carnet");
  // Sans nom, la conversation prend les premiers mots de la demande ; le prompt garde son titre.
  const unnamed = preparePrompt(web, { answers: { ...answers, name: "", product: "Recettes  de\nfamille" } }, { ...space, name: "", promptAnswers: undefined });
  assert.equal(unnamed.title, "Développement d’une application web : Recettes de famille");
  assert.match(unnamed.text, /^# Développement d’une application web\n/);
  const next = prefill(web, space);
  assert.deepEqual(next.audience, { value: "Familles", source: "de votre dernière demande guidée" });
  assert.equal(next.frontend.value, "React");
  assert.equal(next.needs, undefined); // Seules les informations durables sont reproposées.
  // Une proposition des instructions n'est pas figée, et une réponse vidée n'est plus reproposée.
  const linked = { ...space, instructions: "Ton : sobre", promptAnswers: undefined };
  const post = template("linkedin-post");
  rememberAnswers(linked, preparePrompt(post, { answers: answer(post, { subject: "Vélo", audience: "Élus" }) }, linked));
  assert.deepEqual(linked.promptAnswers.values, { audience: "Élus" });
  linked.instructions = "Ton : chaleureux";
  assert.equal(prefill(post, linked).tone.value, "chaleureux");
  rememberAnswers(linked, preparePrompt(post, { answers: answer(post, { subject: "Vélo", audience: "" }) }, linked));
  assert.deepEqual(linked.promptAnswers.values, {});
  const storage = memoryStorage();
  saveSpaces(storage, [space]);
  assert.equal(loadSpaces(storage)[0].promptAnswers.templateId, "web-app");
  // Les réponses gardées ne partent pas avec le contexte du projet.
  assert.deepEqual(Object.keys(spacePayload(space)), ["name", "instructions", "memory", "references"]);
});

test("prompt : le texte modifié à la main est envoyé tel quel et le formulaire se rouvre depuis l'historique", () => {
  const model = template("bug-fix");
  const draft = { templateId: model.id, answers: answer(model, { subject: "Panier vide" }) };
  const refused = preparePrompt(model, draft);
  assert.match(refused.problem, /Un champ/);
  assert.deepEqual(Object.keys(refused.problems), ["actual"]);
  const { generated } = currentPrompt(model, draft);
  Object.assign(draft, { text: "  Mon texte  ", base: generated });
  assert.equal(currentPrompt(model, draft).stale, false);
  draft.answers.expected = "Articles conservés";
  assert.deepEqual([currentPrompt(model, draft).text, currentPrompt(model, draft).stale], ["  Mon texte  ", true]);
  const sent = preparePrompt(model, draft);
  assert.deepEqual([sent.text, sent.title, sent.guided.edited], ["Mon texte", "Correction d’un bug : Panier vide", true]);
  assert.equal(buildPrompt(model, resolveAnswers(model, sent.guided.answers)), currentPrompt(model, draft).generated);
  assert.match(preparePrompt(model, { ...draft, text: " " }).problem, /vide/);
  assert.match(preparePrompt(model, { ...draft, text: "x".repeat(promptLimit + 1) }).problem, /8.000 au plus/);
  assert.match(preparePrompt(undefined, {}).problem, /une mission/);

  // Le brouillon est enregistré avec la conversation.
  const storage = memoryStorage();
  const thread = { id: "t", title: "T", createdAt: "a", updatedAt: "b", turns: [], project: { root: "C:\\p", name: "P" }, promptDraft: draft };
  saveConversations(storage, [thread]);
  assert.deepEqual(loadConversations(storage)[0].promptDraft, draft);
  assert.deepEqual([hasAnswers(undefined), hasAnswers({ templateId: "x", answers: { a: "", b: [""] } }), hasAnswers(draft)], [false, false, true]);
});

test("modèles : créer, dupliquer, modifier, réutiliser et supprimer un modèle personnel", () => {
  const storage = memoryStorage();
  const copy = copyTemplate(defaultTemplates, template("linkedin-post"), "perso");
  assert.equal(copy.name, "Publication LinkedIn (copie)");
  copy.fields = [copy.fields[1], copy.fields[0], { ...createField("humeur"), label: " Humeur ", type: "select", options: ["Calme", " ", "Vive"], delegable: true, default: AGENTS_CHOICE, target: "technical", required: true, advanced: true }];
  const saved = normalizeTemplate(copy);
  assert.deepEqual([saved.fields[2].label, saved.fields[2].options, saved.fields[2].advanced], ["Humeur", ["Calme", "Vive"], undefined]);
  assert.equal(templateProblem(defaultTemplates, saved), undefined);
  assert.equal(template("linkedin-post").fields[0].id, "subject"); // Le modèle d'Orcheflow ne change pas.
  assert.ok(saveTemplates(storage, [saved]));
  const [loaded] = loadTemplates(storage);
  assert.deepEqual(loaded, saved);
  // Le même modèle sert dans deux projets, chacun avec son contexte.
  for (const name of ["A", "B"]) {
    const model = { ...loaded, fields: [...loaded.fields, { ...createField("nom"), label: "Client", target: "context", project: "name" }] };
    assert.match(currentPrompt(model, { answers: { subject: "S" } }, { name }).text, new RegExp(`- Client : ${name}`));
  }
  assert.match(section(currentPrompt(loaded, { answers: { subject: "S" } }).text, "Décisions laissées aux agents"), /Humeur/);
  assert.ok(saveTemplates(storage, []));
  assert.deepEqual(loadTemplates(storage), []);
  storage.setItem("orcheflow.prompt-templates.v1", JSON.stringify({ version: 1, templates: [{ id: "x", name: "Abîmé", fields: [{ id: "a", type: "inconnu" }] }] }));
  assert.deepEqual(loadTemplates(storage), []);
  assert.equal(saveTemplates({ setItem() { throw new Error("plein"); } }, []), false);
});

test("modèles : un modèle incomplet ou incohérent est refusé avec un motif", () => {
  const problem = (fields, values = {}) => templateProblem(defaultTemplates, normalizeTemplate({ ...createTemplate("n"), name: "Neuf", ...values, fields: fields.map((field, index) => ({ ...createField(`f${index}`), label: `Champ ${index}`, ...field })) }));
  assert.equal(problem([{}]), undefined);
  assert.match(problem([{}], { name: " " }), /nom/);
  assert.match(problem([{}], { name: "AUDIT TECHNIQUE" }), /existe déjà/);
  assert.match(problem([]), /au moins un champ/);
  assert.match(problem([{ label: "" }]), /intitulé/);
  assert.match(problem([{ label: "A" }, { label: "a" }]), /deux fois/);
  assert.match(problem([{ type: "radio", options: ["Seul"] }]), /au moins deux choix/);
  assert.match(problem([{ type: "select", options: ["A", "a"] }]), /proposé deux fois/);
  assert.match(problem([{ type: "number", min: 5, max: 2 }]), /dépasse/);
  assert.match(problem([{ type: "number", min: 1, max: 5, default: "9" }]), /par défaut.*maximum/);
  // Un réglage devenu sans objet est retiré au lieu de bloquer.
  const [field] = normalizeTemplate({ ...createTemplate("n"), fields: [{ ...createField("a"), label: "A", options: ["x"], min: 1, default: ["x"], when: { field: "absent", is: [] } }] }).fields;
  assert.ok(!hasOptions(field));
  assert.deepEqual(Object.keys(field).sort(), ["group", "id", "label", "target", "type"]);
});

test("prompt : le serveur fournit l'assistant et transmet la demande générée à l'équipe, sans appel supplémentaire", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "orcheflow-prompt-"));
  const prompts = [];
  const reply = async (text) => {
    prompts.push(text);
    return JSON.stringify({ requestKind: "information", items: [{ id: "E1", type: "objective", text: "Proposer" }], answer: "Voici la réponse.", itemReports: [{ id: "E1", status: "answered", evidence: "Réponse" }], missions: [] });
  };
  const server = createUiServer([{ id: "1", name: "Projet", root }], () => ({ Codex: reply, Claude: reply }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(root, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const page = await (await fetch(origin)).text();
  for (const id of ["mode-free", "mode-guided", "prompt-builder", "start-guided"]) assert.match(page, new RegExp(`id="${id}"`));
  assert.match(page, /data-config-tab="templates"/);
  for (const file of ["prompt-builder.js", "prompt-model.js", "prompt-templates.js", "professions.js", "team-recommender.js", "team-advisor.js"]) {
    const response = await fetch(`${origin}/${file}`);
    assert.equal(response.status, 200, file);
    assert.match(response.headers.get("content-type"), /text\/javascript/);
  }
  const model = template("custom-project");
  const sent = preparePrompt(model, { answers: answer(model, { goal: "Préparer la journée portes ouvertes", notes: "Citer « prix » et <balise>" }) }, undefined);
  assert.equal(prompts.length, 0); // Générer le texte n'appelle aucun agent.
  const response = await fetch(`${origin}/api/run`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({
    projectId: "1", message: sent.text, history: [], mode: "team", maxCalls: 6, maxCycles: 0,
    agents: [{ id: "a1", name: "Paul", description: "", provider: "Codex", model: "", instructions: "", role: { name: "Product Owner", description: "", instructions: "Profil" } }],
  }) });
  assert.equal(response.status, 200);
  await response.text();
  assert.ok(prompts[0].includes(JSON.stringify(sent.text).slice(1, -1)));
});
