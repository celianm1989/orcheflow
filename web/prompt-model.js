/** Assistant de prompt, sans interface : réponses, préremplissage, contrôle, génération et modèles personnalisés. Aucun modèle d'IA n'est appelé. */
import { fold, freeName } from "./conversation-store.js";
import { AGENTS_CHOICE, defaultTemplates, OTHER_CHOICE } from "./prompt-templates.js";

export { AGENTS_CHOICE, defaultTemplates, OTHER_CHOICE };
export const TEMPLATE_STORAGE_KEY = "orcheflow.prompt-templates.v1";
/** Le serveur et le terminal refusent une demande plus longue. */
export const promptLimit = 8_000;
export const templateLimits = { name: 80, description: 300, role: 600, fields: 60, label: 120, help: 300, placeholder: 200, options: 30, option: 120 };
const answerLimits = { text: 300, textarea: 4_000, list: 500, items: 40 };

export const fieldTypes = {
  text: "Texte court", textarea: "Texte long", list: "Liste d’éléments", select: "Menu déroulant", multiselect: "Menu à choix multiples",
  radio: "Boutons radio", checkbox: "Case à cocher", number: "Nombre",
};
/** Sections du prompt, dans leur ordre d'écriture. */
export const promptSections = {
  title: "Titre de la demande", role: "Rôle", context: "Contexte", problem: "Problématique", goals: "Objectifs", functional: "Exigences fonctionnelles", technical: "Exigences techniques",
  constraints: "Contraintes", resources: "Ressources", deliverables: "Livrables", acceptance: "Critères d’acceptation", execution: "Instructions d’exécution",
};
const singleChoice = ({ type }) => type === "select" || type === "radio";
export const hasOptions = (field) => singleChoice(field) || field.type === "multiselect";
export const delegateLabel = (field) => field.delegateLabel ?? "Laisser les agents choisir";

/** Une même information garde sa réponse d'un modèle à l'autre. Un choix, lui, dépend des options de son modèle. */
export const answerKey = (template, field) => ["text", "textarea", "list"].includes(field.type) ? field.id : `${template.id}/${field.id}`;

const clean = (value) => String(value ?? "").trim();
const entryKey = (label) => fold(label.replace(/\*/g, "").replace(/’/g, "'"));
/** Une réponse d'un autre type, par exemple après la modification d'un modèle, est ignorée. */
function fits({ type }, value) {
  if (type === "list" || type === "multiselect") return Array.isArray(value) && value.every((item) => typeof item === "string");
  return type === "checkbox" ? typeof value === "boolean" : typeof value === "string";
}
function isBlank(field, value) {
  if (!fits(field, value)) return true;
  if (Array.isArray(value)) return !value.some(clean);
  return typeof value === "boolean" ? !value : !clean(value) || value === OTHER_CHOICE;
}

/** Informations déjà écrites dans le contexte du projet : « ## Titre » suivi d'un texte, ou « Intitulé : valeur ». */
export function contextEntries(text) {
  const entries = new Map();
  const add = (label, value) => { const key = entryKey(label); if (key && value.trim() && !entries.has(key)) entries.set(key, value.trim()); };
  let heading;
  let body = [];
  const close = () => { if (heading) add(heading, body.join("\n")); body = []; };
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const title = /^\s{0,3}#{1,6}\s+(.+?)\s*:?\s*$/.exec(line);
    if (title) { close(); heading = title[1]; continue; }
    body.push(line);
    const pair = /^\s*(?:[-*+]\s+)?([^:#]{2,50}?)\s*:\s*(\S.*)$/.exec(line);
    if (pair) add(pair[1], pair[2].replace(/^\*+\s*/, ""));
  }
  close();
  return entries;
}

const asItems = (value) => value.split("\n").map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim()).filter(Boolean);
/** Convertit un texte du projet en réponse, ou undefined s'il ne convient pas au champ. */
function fromText(field, value) {
  if (field.type === "list") { const items = asItems(value); return items.length === 1 ? items[0].split(/\s*[,;]\s+/) : items; }
  if (field.type === "textarea") return value.length <= answerLimits.textarea ? value : undefined;
  const line = asItems(value).join(", ");
  if (field.type === "text") return line.length <= answerLimits.text ? line : undefined;
  if (singleChoice(field)) return field.options.find((option) => fold(option) === fold(line)) ?? (field.allowOther && line.length <= templateLimits.option ? line : undefined);
  return undefined;
}

/** Valeurs proposées d'après le projet, avec leur origine. Elles ne remplacent jamais une réponse. */
export function prefill(template, space) {
  const found = {};
  if (!space) return found;
  const sources = [[contextEntries(space.instructions), "des instructions du projet"], [contextEntries(space.memory), "de la mémoire du projet"]];
  for (const field of template.fields) {
    const key = answerKey(template, field);
    const last = field.remember ? space.promptAnswers?.values?.[key] : undefined;
    const candidates = last === undefined ? [] : [[last, "de votre dernière demande guidée"]];
    for (const [entries, source] of sources) for (const alias of [field.label, ...field.aliases ?? []]) {
      const text = entries.get(entryKey(alias));
      if (text) candidates.push([fromText(field, text), source]);
    }
    if (field.project) candidates.push([space[field.project], "du projet"]);
    const [value, source] = candidates.find(([candidate]) => !isBlank(field, candidate)) ?? [];
    if (source) found[field.id] = { value, source };
  }
  return found;
}

/** Réponses effectives : celles de l'utilisateur, sinon celles du projet, sinon celles du modèle. Un champ vidé reste vide. */
export function resolveAnswers(template, answers = {}, proposed = {}) {
  return Object.fromEntries(template.fields.map((field) => {
    const own = answers[answerKey(template, field)];
    return [field.id, [own, proposed[field.id]?.value, field.default].find((value) => value !== undefined && fits(field, value))];
  }));
}

/** Un champ conditionnel n'existe que si la réponse dont il dépend est affichée et convient. */
export function relevantFields(template, values) {
  const shown = new Map();
  const isShown = (field) => {
    if (!shown.has(field)) {
      shown.set(field, true); // Une boucle entre conditions ne bloque pas le formulaire.
      const parent = field.when && template.fields.find(({ id }) => id === field.when.field);
      if (parent) shown.set(field, isShown(parent) && [values[parent.id]].flat().some((value) => field.when.is.includes(value === undefined ? "" : value)));
    }
    return shown.get(field);
  };
  return template.fields.filter(isShown);
}

/** Problèmes par champ. Un champ facultatif vide n'en a pas. */
export function answerProblems(template, values) {
  const problems = {};
  for (const field of relevantFields(template, values)) {
    const value = values[field.id];
    const floor = template.fields.find(({ id }) => id === field.atLeast);
    const amount = (item) => Number(String(item).replace(",", "."));
    const problem = answerProblem(field, value) ?? (floor && !isBlank(floor, values[floor.id]) && !isBlank(field, value) && amount(value) < amount(values[floor.id]) ? `Indiquez une valeur au moins égale à « ${floor.label} ».` : undefined);
    if (problem) problems[field.id] = problem;
  }
  return problems;
}
function answerProblem(field, value) {
  if (singleChoice(field) && value === OTHER_CHOICE) return "Précisez votre réponse, ou choisissez une autre option.";
  if (isBlank(field, value)) return field.required ? field.type === "checkbox" ? "Cochez cette case pour continuer." : "Ce champ est obligatoire." : undefined;
  if (field.type === "number") {
    const amount = Number(value.replace(",", "."));
    if (!Number.isFinite(amount)) return "Indiquez un nombre.";
    if (field.integer && !Number.isInteger(amount)) return "Indiquez un nombre entier.";
    if (field.min !== undefined && amount < field.min) return `Le minimum est ${field.min}.`;
    if (field.max !== undefined && amount > field.max) return `Le maximum est ${field.max}.`;
  }
  if (singleChoice(field) && value !== AGENTS_CHOICE && !field.allowOther && !field.options.includes(value)) return "Ce choix n’est plus proposé. Choisissez-en un autre.";
  if (value === AGENTS_CHOICE && !field.delegable) return "Ce choix n’est plus proposé. Choisissez-en un autre.";
  const max = answerLimits[field.type] ?? answerLimits.text;
  if ([value].flat().some((item) => String(item).length > max)) return `${Array.isArray(value) ? "Chaque élément" : "Le texte"} est limité à ${max.toLocaleString("fr")} caractères.`;
  if (Array.isArray(value) && value.length > answerLimits.items) return `La liste est limitée à ${answerLimits.items} éléments.`;
  return undefined;
}

/** Écrit une réponse en Markdown. `short` : elle tient sur une ligne de liste. */
function writeAnswer(field, value) {
  if (field.type === "checkbox") return { short: true, text: `- ${field.label}` };
  const imposed = field.delegable ? " (choix imposé)" : "";
  const items = Array.isArray(value) ? value.map(clean).filter(Boolean) : undefined;
  if (field.lead) return items ? { text: items.map((item) => `- ${item}`).join("\n") } : { text: clean(value) };
  if (items && field.type === "list" && items.length > 1) return { text: `**${field.label}**\n${items.map((item) => `- ${item}`).join("\n")}` };
  const text = items ? items.join(", ") : `${clean(value)}${field.unit ? ` ${field.unit}` : ""}`;
  return text.includes("\n") ? { text: `**${field.label}**\n\n${text}` } : { short: true, text: `- ${field.label} : ${text}${imposed}` };
}

/** Première ligne du prompt et titre de la conversation. */
export function promptTitle(template, values) {
  const field = relevantFields(template, values).find((item) => item.target === "title" && !isBlank(item, values[item.id]));
  return field ? `${template.name} : ${[values[field.id]].flat().map(clean).filter(Boolean).join(", ").replace(/\s+/g, " ")}` : template.name;
}

/** Nom de la conversation. Sans nom de produit, les premiers mots de la demande évitent des conversations homonymes. */
function requestTitle(template, values) {
  const title = promptTitle(template, values);
  const main = relevantFields(template, values).find((field) => field.required && typeof values[field.id] === "string" && clean(values[field.id]));
  if (title !== template.name || !main) return title;
  const words = clean(values[main.id]).replace(/\s+/g, " ");
  return `${title} : ${words.length > 60 ? `${words.slice(0, 59).trimEnd()}…` : words}`;
}

/** Construit le prompt. Une section vide est omise, une information manquante n'est pas inventée, une décision laissée aux agents est nommée comme telle. */
export function buildPrompt(template, values) {
  const sections = Object.fromEntries(Object.keys(promptSections).map((key) => [key, []]));
  const delegated = [];
  const titleField = relevantFields(template, values).find((item) => item.target === "title" && !isBlank(item, values[item.id]));
  for (const field of relevantFields(template, values)) {
    const value = values[field.id];
    if (field === titleField || isBlank(field, value)) continue;
    if (value === AGENTS_CHOICE) { if (field.delegable) delegated.push(field.label); continue; }
    // Un second titre éventuel reste une information du contexte.
    sections[field.target === "title" ? "context" : field.target]?.push({ lead: field.lead, ...writeAnswer(field, value) });
  }
  if (template.requester) sections.context.push({ short: true, text: `- Métier ou domaine : ${template.requester}` });
  if (template.rules?.length) sections.constraints.push({ text: `**Règles à respecter**\n${template.rules.map((rule) => `- ${rule}`).join("\n")}` });
  if (clean(template.role)) sections.role.unshift({ text: clean(template.role) });
  const blocks = [`# ${promptTitle(template, values)}`];
  for (const [key, label] of Object.entries(promptSections)) {
    // Les textes sans intitulé d'abord : ils ouvrent la section.
    const entries = [...sections[key].filter(({ lead }) => lead), ...sections[key].filter(({ lead }) => !lead)];
    if (entries.length) {
      blocks.push(`## ${template.sections?.[key] ?? label}\n\n${entries.map(({ text, short }, index) => `${index ? short && entries[index - 1].short ? "\n" : "\n\n" : ""}${text}`).join("")}`);
    }
    if (key === "constraints" && delegated.length) blocks.push(`## Décisions laissées aux agents\n\nÀ choisir selon le contexte, en expliquant brièvement chaque choix :\n${delegated.map((name) => `- ${name}`).join("\n")}`);
  }
  return blocks.join("\n\n");
}

/** Brouillon d'une demande guidée, gardé par la conversation ou par l'accueil du projet. */
export const hasAnswers = (draft) => Boolean(draft && (draft.text !== undefined || Object.values(draft.answers ?? {}).some((value) => Array.isArray(value) ? value.some(clean) : typeof value === "boolean" || clean(value))));

/** Le texte modifié à la main l'emporte. `stale` : le formulaire a changé depuis. */
export function currentPrompt(template, draft, space) {
  const values = resolveAnswers(template, draft.answers, prefill(template, space));
  const generated = buildPrompt(template, values);
  const edited = draft.text !== undefined;
  return { values, generated, edited, text: edited ? draft.text : generated, stale: edited && draft.base !== generated };
}

/** Contrôle la demande avant l'envoi. Un texte modifié à la main est envoyé tel quel : seuls sa présence et sa longueur comptent. */
export function preparePrompt(template, draft, space) {
  if (!template) return { problem: "Choisissez d’abord une mission.", problems: {} };
  const { values, text, edited } = currentPrompt(template, draft, space);
  const problems = edited ? {} : answerProblems(template, values);
  const count = Object.keys(problems).length;
  const message = text.trim();
  const problem = count ? `${count === 1 ? "Un champ est à compléter ou à corriger" : `${count} champs sont à compléter ou à corriger`}.`
    : !message ? "Le prompt est vide. Reprenez le texte du formulaire ou écrivez votre demande."
    : message.length > promptLimit ? `Le prompt compte ${message.length.toLocaleString("fr")} caractères, pour ${promptLimit.toLocaleString("fr")} au plus. Raccourcissez une réponse, ou ajoutez les documents longs aux fichiers du projet.` : undefined;
  if (problem) return { problem, problems };
  const shown = relevantFields(template, values);
  const keep = (fields) => Object.fromEntries(fields.filter(({ id }) => values[id] !== undefined).map((field) => [answerKey(template, field), structuredClone(values[field.id])]));
  return {
    text: message, title: requestTitle(template, values),
    /** Gardé par l'historique pour rouvrir le formulaire avec les mêmes réponses. */
    guided: { templateId: template.id, templateName: template.name, answers: keep(shown), ...(template.choice ? { choice: template.choice } : {}), ...(edited ? { edited: true } : {}) },
    /** Réponses saisies, gardées par le projet pour ne pas les redemander. Une proposition acceptée telle quelle suit sa source, qui peut changer. */
    remembered: keep(shown.filter((field) => field.remember && Object.hasOwn(draft.answers ?? {}, answerKey(template, field)))),
  };
}

/** Garde dans le projet le type choisi et les réponses à reproposer. */
export function rememberAnswers(space, { guided, remembered }) {
  // Une réponse vidée n'est plus reproposée.
  const values = Object.entries({ ...space.promptAnswers?.values, ...remembered }).filter(([, value]) => [value].flat().some((item) => clean(item)));
  space.promptAnswers = { templateId: guided.templateId, ...(guided.choice ? { choice: guided.choice } : {}), values: Object.fromEntries(values) };
}

const isField = (field) => field && typeof field.id === "string" && typeof field.label === "string" && Object.hasOwn(fieldTypes, field.type) && Object.hasOwn(promptSections, field.target) && (!hasOptions(field) || Array.isArray(field.options));
/** Modèles de l'utilisateur, communs à tous les projets. Ceux d'Orcheflow restent dans le code. */
export function loadTemplates(storage) {
  try {
    const data = JSON.parse(storage.getItem(TEMPLATE_STORAGE_KEY) ?? "null");
    if (data?.version !== 1 || !Array.isArray(data.templates)) return [];
    return data.templates.filter((item) => item && typeof item.id === "string" && typeof item.name === "string" && Array.isArray(item.fields) && item.fields.every(isField));
  } catch { return []; }
}
export function saveTemplates(storage, templates) {
  try { storage.setItem(TEMPLATE_STORAGE_KEY, JSON.stringify({ version: 1, templates })); return true; }
  catch { return false; }
}

export const createField = (id) => ({ id, type: "text", label: "", target: "context", group: "Demande" });
export const createTemplate = (id) => ({ id, name: "", icon: "📝", description: "", role: "", fields: [] });
/** Copie indépendante. Les champs gardent leur identifiant : ils partagent ainsi leurs réponses avec le modèle d'origine. */
export function copyTemplate(templates, template, id) {
  const { createdAt: _created, updatedAt: _updated, ...copy } = structuredClone(template);
  return { ...copy, id, name: freeName(templates, template.name, templateLimits.name, (index) => index === 1 ? " (copie)" : ` (copie ${index})`) };
}

/** Retire les réglages sans objet après un changement de type, d'option ou d'ordre. */
export function normalizeTemplate(template) {
  const ids = new Set(template.fields.map(({ id }) => id));
  const fields = template.fields.map((source) => {
    const field = { ...source, label: clean(source.label), group: clean(source.group) || "Demande" };
    if (hasOptions(field)) field.options = (field.options ?? []).map(clean).filter(Boolean); else { delete field.options; delete field.allowOther; delete field.fromMission; }
    if (field.type !== "list") delete field.colors;
    if (!singleChoice(field)) { delete field.delegable; delete field.delegateLabel; }
    if (field.type !== "number") for (const key of ["min", "max", "unit", "integer", "atLeast"]) delete field[key];
    if (["checkbox", "radio", "select", "multiselect"].includes(field.type)) delete field.placeholder;
    for (const key of ["description", "placeholder", "unit"]) { if (!clean(field[key])) delete field[key]; else field[key] = clean(field[key]); }
    for (const key of ["required", "advanced", "remember", "lead", "allowOther", "delegable", "colors"]) if (!field[key]) delete field[key];
    // Un champ obligatoire reste toujours visible.
    if (field.required) delete field.advanced;
    if (field.when && !ids.has(field.when.field)) delete field.when;
    if (isBlank(field, field.default) || (singleChoice(field) && !field.allowOther && field.default !== AGENTS_CHOICE && !field.options.includes(field.default)) ||
      (field.default === AGENTS_CHOICE && !field.delegable)) delete field.default;
    return field;
  });
  return { ...template, name: clean(template.name), description: clean(template.description), role: clean(template.role), fields };
}

/** Motif de refus d'un modèle déjà normalisé, ou undefined s'il convient. */
export function templateProblem(templates, template) {
  if (!template.name) return "Donnez un nom au modèle.";
  for (const [key, label] of [["name", "Le nom"], ["description", "La description"], ["role", "Le rôle"]]) if ((template[key] ?? "").length > templateLimits[key]) return `${label} dépasse ${templateLimits[key]} caractères.`;
  const twin = templates.find((item) => item.id !== template.id && fold(item.name) === fold(template.name));
  if (twin) return `Le modèle « ${twin.name} » existe déjà. Choisissez un autre nom.`;
  if (!template.fields.length) return "Ajoutez au moins un champ.";
  if (template.fields.length > templateLimits.fields) return `Un modèle contient ${templateLimits.fields} champs au plus.`;
  const labels = new Set();
  for (const [index, field] of template.fields.entries()) {
    if (!field.label) return `Donnez un intitulé au champ ${index + 1}.`;
    const name = `Champ « ${field.label} »`;
    if (labels.has(fold(field.label))) return `${name} : cet intitulé est utilisé deux fois.`;
    labels.add(fold(field.label));
    for (const [key, max] of [["label", templateLimits.label], ["group", templateLimits.label], ["description", templateLimits.help], ["placeholder", templateLimits.placeholder]]) if ((field[key] ?? "").length > max) return `${name} : un texte dépasse ${max} caractères.`;
    if (hasOptions(field)) {
      if (field.options.length + Number(Boolean(field.allowOther)) + Number(Boolean(field.delegable)) < 2) return `${name} : proposez au moins deux choix.`;
      if (field.options.length > templateLimits.options || field.options.some((option) => option.length > templateLimits.option)) return `${name} : ${templateLimits.options} choix au plus, de ${templateLimits.option} caractères chacun.`;
      if (new Set(field.options.map(fold)).size < field.options.length) return `${name} : un choix est proposé deux fois.`;
    }
    if (field.type === "number" && [field.min, field.max].some((value) => value !== undefined && !Number.isFinite(value))) return `${name} : le minimum et le maximum sont des nombres.`;
    if (field.type === "number" && field.min > field.max) return `${name} : le minimum dépasse le maximum.`;
    const problem = field.default === undefined ? undefined : answerProblem({ ...field, required: false }, field.default);
    if (problem) return `${name}, valeur par défaut : ${problem}`;
  }
  return undefined;
}
