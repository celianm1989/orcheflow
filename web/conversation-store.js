export const CONVERSATION_STORAGE_KEY = "orcheflow.conversations.v1";

// Retire les marques Markdown (titres, gras) qui gênent la lecture dans la liste.
export function plainTitle(text) {
  return String(text ?? "")
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/(\s)#{2,6}\s+/g, "$1")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\s+/g, " ").trim();
}

export function titleFromMessage(message) {
  const clean = plainTitle(message);
  if (!clean) return "Nouvelle conversation";
  return clean.length > 58 ? `${clean.slice(0, 57).trimEnd()}…` : clean;
}

export function loadConversations(storage) {
  try {
    const raw = storage.getItem(CONVERSATION_STORAGE_KEY);
    if (!raw) return [];
    const data = JSON.parse(raw);
    if (data?.version !== 1 || !Array.isArray(data.conversations)) return [];
    return data.conversations.filter((item) => item && typeof item.id === "string" &&
      typeof item.title === "string" && typeof item.createdAt === "string" &&
      typeof item.updatedAt === "string" && Array.isArray(item.turns) &&
      item.project && typeof item.project.root === "string" && typeof item.project.name === "string");
  } catch { return []; }
}

export function saveConversations(storage, conversations) {
  try {
    const saved = conversations.map((conversation) => ({
      ...conversation,
      turns: conversation.turns.map(({ filesBefore: _filesBefore, ...turn }) => turn),
    }));
    storage.setItem(CONVERSATION_STORAGE_KEY, JSON.stringify({ version: 1, conversations: saved }));
    return true;
  } catch { return false; }
}

export const SPACE_STORAGE_KEY = "orcheflow.projects.v1";
export const spaceLimits = { name: 80, description: 300, instructions: 8_000, memory: 12_000, files: 20, fileChars: 100_000, totalChars: 400_000 };
export const memoryTemplate = ["Objectifs", "Décisions fonctionnelles", "Décisions techniques", "Contraintes", "État d’avancement", "Fonctionnalités réalisées", "Problèmes connus", "Prochaines étapes"]
  .map((title) => `## ${title}\n`).join("\n");
export const referenceExtensions = ("md markdown txt json ts tsx js jsx mjs cjs css scss html vue svelte py java kt cs c h cpp hpp " +
  "go rs rb php swift dart lua r sql sh ps1 bat yml yaml toml xml graphql").split(" ");

export function loadSpaces(storage) {
  try {
    const data = JSON.parse(storage.getItem(SPACE_STORAGE_KEY) ?? "null");
    if (data?.version !== 1 || !Array.isArray(data.projects)) return [];
    return data.projects.filter((item) => item && typeof item.id === "string" && typeof item.name === "string" &&
      typeof item.instructions === "string" && typeof item.memory === "string" &&
      Array.isArray(item.references) && item.folder && typeof item.folder.root === "string");
  } catch { return []; }
}

export function saveSpaces(storage, spaces) {
  try {
    storage.setItem(SPACE_STORAGE_KEY, JSON.stringify({ version: 1, projects: spaces }));
    return true;
  } catch { return false; }
}

/** Les tours réalisés dans un autre projet restent visibles, mais ne sont jamais transmis. */
export function transmittedTurns(thread, max = 3) {
  return thread.turns.filter((turn) => turn.spaceId === undefined || turn.spaceId === thread.spaceId).slice(-max);
}

/** Seul le contexte du projet de la conversation part avec la demande. */
export function spacePayload({ name, instructions, memory, references }) {
  return { name, instructions, memory, references: references.map((file) => ({ name: file.name, text: file.text })) };
}

/** Motif de refus d'un fichier de référence, ou undefined s'il convient. Un fichier de même nom est remplacé. */
export function referenceProblem(space, { name, text }, sensitiveNames) {
  const others = space.references.filter((file) => file.name !== name);
  if (name.startsWith(".") || !name.includes(".") || !referenceExtensions.includes(name.split(".").at(-1).toLowerCase())) return "format non pris en charge";
  if (name.length > 120) return "nom trop long";
  if (new RegExp(sensitiveNames, "i").test(name)) return "nom évoquant un secret";
  if (text.includes("\0")) return "fichier binaire";
  if (text.length > spaceLimits.fileChars) return "plus de 100 000 caractères";
  if (others.length >= spaceLimits.files) return `déjà ${spaceLimits.files} fichiers dans le projet`;
  if (others.reduce((total, file) => total + file.text.length, text.length) > spaceLimits.totalChars) return "plus de 400 000 caractères au total dans le projet";
  return undefined;
}

const progressHeading = "## État d’avancement";
const progressEntry = /^- \d{4}-\d{2}-\d{2} · /;

/** Ajoute le résultat d'une exécution à la mémoire, sans appel de modèle. Les 10 dernières lignes datées sont gardées. */
export function rememberRun(memory, { date, title, status, summary }) {
  const clean = plainTitle(summary);
  const line = `- ${date} · ${plainTitle(title)} (${status}) : ${clean.length > 300 ? `${clean.slice(0, 299).trimEnd()}…` : clean}`;
  const lines = (memory.split("\n").includes(progressHeading) ? memory : `${memory.trimEnd()}\n\n${progressHeading}\n`.trimStart()).split("\n");
  lines.splice(lines.indexOf(progressHeading) + 1, 0, line);
  let entries = 0;
  const next = lines.filter((item) => !progressEntry.test(item) || ++entries <= 10).join("\n");
  // Le texte de l'utilisateur n'est jamais coupé pour faire de la place.
  return next.length > spaceLimits.memory ? memory : next;
}

export const CONFIG_STORAGE_KEY = "orcheflow.config.v1";
export const providers = ["Codex", "Claude"];
export const roleLimits = { name: 80, category: 60, description: 300, instructions: 8_000 };

/** Rôles fournis avant que la bibliothèque retienne ceux qu'elle a déjà reçus. Leur absence signale une suppression. */
const firstPresetIds = ("product-owner product-manager business-analyst ux-designer ui-designer directeur-artistique tech-lead architecte-logiciel " +
  "developpeur-frontend developpeur-backend developpeur-full-stack code-reviewer ai-engineer prompt-engineer ai-evaluator qa-engineer " +
  "qa-automation-engineer security-engineer enseignant ingenieur-pedagogique technical-writer assistant-polyvalent").split(" ");

/** Première ouverture : ensuite, seule la copie enregistrée compte, un rôle supprimé ne revient donc pas. */
export function createConfig(defaultRoles, now) {
  return {
    roles: defaultRoles.map((role) => ({ ...role, createdAt: now, updatedAt: now })),
    presetIds: defaultRoles.map(({ id }) => id),
    models: {
      Codex: [{ id: "gpt-6.2-sol", label: "GPT-6.2-Sol" }],
      // Alias documentés par Claude Code, dont la CLI ne sait pas lister les modèles.
      Claude: [{ id: "opus", label: "Opus" }, { id: "sonnet", label: "Sonnet" }, { id: "haiku", label: "Haiku" }, { id: "fable", label: "Fable" }],
    },
    // Une chaîne vide laisse le fournisseur choisir. Codex garde le modèle qu'Orcheflow utilisait déjà.
    defaults: { roleIds: { Codex: "product-owner", Claude: "developpeur-full-stack" }, models: { Codex: "gpt-6.2-sol", Claude: "" } },
  };
}

export function loadConfig(storage) {
  try {
    const data = JSON.parse(storage.getItem(CONFIG_STORAGE_KEY) ?? "null");
    if (data?.version !== 1 || !Array.isArray(data.config?.roles) || !data.config.roles.length ||
        !providers.every((provider) => Array.isArray(data.config.models?.[provider])) ||
        !data.config.defaults?.roleIds || !data.config.defaults.models) return undefined;
    return data.config;
  } catch { return undefined; }
}

export function saveConfig(storage, config) {
  try {
    storage.setItem(CONFIG_STORAGE_KEY, JSON.stringify({ version: 1, config }));
    return true;
  } catch { return false; }
}

/** Un rôle fourni par Orcheflow que l'utilisateur n'a jamais enregistré garde ses deux dates identiques. */
const untouched = (role) => role.createdAt === role.updatedAt;

/** Ajoute les rôles prédéfinis jamais reçus et met à jour ceux qui n'ont pas été modifiés. Renvoie true si la bibliothèque a changé. */
export function refreshDefaultRoles(config, defaultRoles, now = new Date().toISOString()) {
  let changed = false;
  const known = new Set(config.presetIds ?? firstPresetIds);
  for (const preset of defaultRoles) {
    const role = config.roles.find((item) => item.id === preset.id);
    if (!known.has(preset.id)) {
      known.add(preset.id);
      config.presetIds = [...known];
      changed = true;
      // Deux rôles ne portent pas le même nom : celui de l'utilisateur reste seul.
      if (!role && !config.roles.some((item) => fold(item.name) === fold(preset.name))) config.roles.push({ ...preset, createdAt: now, updatedAt: now });
    }
    if (!role || !untouched(role) || Object.keys(preset).every((key) => role[key] === preset[key])) continue;
    Object.assign(role, preset);
    changed = true;
  }
  return changed;
}

/** Restaure les instructions prédéfinies. Le nom, la catégorie et la description choisis par l'utilisateur restent. */
export function restoreInstructions(role, preset, now) {
  role.instructions = preset.instructions;
  role.updatedAt = Object.keys(preset).every((key) => role[key] === preset[key]) ? role.createdAt : now;
}

/** Titres, listes et paragraphes : le Markdown des rôles. L'affichage ne passe jamais par du HTML. */
export function parseMarkdown(text) {
  const blocks = [];
  let previous; // Bloc que la ligne suivante peut prolonger.
  let code; // Bloc de code ouvert : son texte est gardé tel quel.
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (/^\s*```/.test(line)) { if (code) code = undefined; else blocks.push(code = { type: "pre", text: "" }); previous = undefined; continue; }
    if (code) { code.text += `${code.text ? "\n" : ""}${line}`; continue; }
    const heading = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    const item = /^\s*(?:[-*+]|(\d+)[.)])\s+(.+)$/.exec(line);
    if (heading) { blocks.push({ type: "heading", level: heading[1].length, text: heading[2] }); previous = undefined; }
    else if (item) {
      const type = item[1] ? "ol" : "ul";
      if (previous?.type !== type) blocks.push(previous = { type, items: [], ...(item[1] ? { start: Number(item[1]) } : {}) });
      previous.items.push(item[2].trim());
    } else if (!line.trim()) previous = undefined;
    else if (previous?.items) previous.items[previous.items.length - 1] += ` ${line.trim()}`;
    else if (previous) previous.text += `\n${line.trim()}`;
    else blocks.push(previous = { type: "p", text: line.trim() });
  }
  return blocks;
}

export const fold = (text) => String(text ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/** Recherche sans accents ni casse : chaque mot doit figurer dans le texte. */
export function matchesSearch(query, ...texts) {
  const text = fold(texts.join(" "));
  return fold(query).split(" ").every((word) => text.includes(word));
}

/** Options qui correspondent à la recherche : d'abord celles dont le nom commence ainsi, puis celles dont le nom correspond. */
export function searchOptions(options, query) {
  const rank = ({ label }) => fold(label).startsWith(fold(query)) ? 0 : matchesSearch(query, label) ? 1 : 2;
  return options.filter((option) => matchesSearch(query, option.label, option.search ?? "")).sort((a, b) => rank(a) - rank(b));
}

/** Motif de refus d'un rôle, ou undefined s'il convient. */
export function roleProblem(config, values, id) {
  for (const [field, label] of [["name", "un nom"], ["category", "une catégorie"], ["description", "une description"], ["instructions", "des instructions"]]) {
    if (!values[field]?.trim()) return `Indiquez ${label}.`;
    if (values[field].length > roleLimits[field]) return `Le champ dépasse ${roleLimits[field]} caractères : ${label}.`;
  }
  const twin = config.roles.find((role) => role.id !== id && fold(role.name) === fold(values.name));
  return twin && `Le rôle « ${twin.name} » existe déjà. Choisissez un autre nom.`;
}

/** Premier nom libre parmi `items`. `suffix` reçoit le numéro de l'essai. */
export function freeName(items, name, max, suffix) {
  const taken = new Set(items.map((item) => fold(item.name)));
  const base = name.slice(0, max - 14);
  for (let index = 1; ; index++) if (!taken.has(fold(base + suffix(index)))) return base + suffix(index);
}
const copySuffix = (index) => index === 1 ? " (copie)" : ` (copie ${index})`;
export const copyName = (config, name) => freeName(config.roles, name, roleLimits.name, copySuffix);

/** Motif de refus d'un modèle. `pattern` vient du serveur, qui refait ce contrôle avant tout appel. */
export function modelProblem(config, provider, id, pattern, previousId) {
  if (!new RegExp(pattern).test(id)) return "Identifiant invalide : lettres, chiffres et . _ : / @ [ ] - uniquement, sans espace, 100 caractères au plus.";
  if (id !== previousId && config.models[provider].some((model) => model.id === id)) return "Ce modèle est déjà dans la liste.";
  return undefined;
}

/** Ajoute les modèles annoncés par la CLI et renvoie leur nombre. Les modèles déjà configurés ne changent pas. */
export function mergeModels(config, provider, listed) {
  const known = new Set(config.models[provider].map((model) => model.id));
  const added = listed.filter((model) => !known.has(model.id));
  config.models[provider].push(...added);
  return added.length;
}

const layers = (config, spaceSettings, threadSettings) =>
  [["conversation", threadSettings], ["projet", spaceSettings], ["Orcheflow", config?.defaults]];

/** Conversation, puis projet, puis Orcheflow. Un champ absent hérite du niveau suivant. */
export function resolveSetting(config, spaceSettings, threadSettings, key) {
  return layers(config, spaceSettings, threadSettings).map(([, settings]) => settings?.[key]).find((value) => value !== undefined);
}

/** Rôle et modèle d'un agent, avec le niveau dont ils viennent. Un modèle vide est celui du fournisseur. */
export function resolveAgent(config, spaceSettings, threadSettings, provider) {
  const found = layers(config, spaceSettings, threadSettings);
  const roleById = (settings) => config.roles.find((role) => role.id === settings?.roleIds?.[provider]);
  const roleLayer = found.find(([, settings]) => roleById(settings));
  const modelLayer = found.find(([, settings]) => settings?.models?.[provider] !== undefined);
  return {
    role: roleLayer ? roleById(roleLayer[1]) : config.roles[0], roleSource: roleLayer?.[0] ?? "Orcheflow",
    model: modelLayer?.[1].models[provider] ?? "", modelSource: modelLayer?.[0] ?? "fournisseur",
  };
}

/** Écrit un choix propre à une conversation ou à un projet. `undefined` rétablit l'héritage. */
export function chooseAgentSetting(settings, field, provider, value) {
  const next = { ...settings?.[field] };
  if (value === undefined) delete next[provider]; else next[provider] = value;
  return { ...settings, [field]: next };
}

/** Les équipes forment une bibliothèque commune : un projet en garde seulement les identifiants. */
export const TEAM_STORAGE_KEY = "orcheflow.teams.v1";
/** Le serveur contrôle les mêmes limites. Le nombre d'agents, lui, n'est pas limité. */
export const teamLimits = { name: 60, localName: 80, category: 60, description: 300, mission: 600, instructions: 4_000, deliverables: 1_000, successCriteria: 1_000 };
export const agentLimits = { name: 60, description: 300, instructions: 4_000 };
export const agentColors = ["#93bc8f", "#dfab83", "#8fb4d9", "#d69ac3", "#d8c56f", "#7cc7bb", "#b5a3e0", "#e08c8c"];

export function loadLibrary(storage) {
  try {
    const data = JSON.parse(storage.getItem(TEAM_STORAGE_KEY) ?? "null");
    if (data?.version !== 1 || !Array.isArray(data.library?.teams) || !Array.isArray(data.library.presetIds)) return undefined;
    data.library.teams = data.library.teams.filter((team) => team && typeof team.id === "string" && typeof team.name === "string" && Array.isArray(team.agents));
    return data.library;
  } catch { return undefined; }
}

export function saveLibrary(storage, library) {
  try {
    storage.setItem(TEAM_STORAGE_KEY, JSON.stringify({ version: 1, library }));
    return true;
  } catch { return false; }
}

/** `newProjectTeamId` : équipe associée à un nouveau projet. */
export const createLibrary = () => ({ teams: [], presetIds: [], newProjectTeamId: "software-delivery" });

export function createTeam(values, now, id) {
  return { name: "", localName: "", description: "", mission: "", category: "", icon: "🤝", color: "#8fb4d9", instructions: "", deliverables: "", successCriteria: "", agents: [], ...values, id, createdAt: now, updatedAt: now };
}

export function createAgent(team, values, now, id) {
  return { name: "", description: "", provider: "Claude", model: "", instructions: "", active: true,
    color: agentColors[(team.agents?.length ?? 0) % agentColors.length], ...values, id, createdAt: now, updatedAt: now };
}

/** Ajoute les équipes prédéfinies jamais reçues. Une équipe supprimée ou modifiée n'est ni recréée ni écrasée.
 * Celle qui en remplace une ancienne (`replaces`) la met à jour sur place si elle est intacte, s'ajoute à côté si elle a été modifiée, et reste absente si elle a été supprimée.
 * Des agents ajoutés après coup (`added`) rejoignent une fois l'équipe déjà reçue, sauf ceux dont elle a déjà le nom ou le rôle. */
export function refreshDefaultTeams(library, defaultTeams, config, now, newId) {
  let changed = false;
  for (const { agents, replaces, added, ...preset } of defaultTeams) {
    const create = (team, { roleId, provider, name, instructions }, id) => createAgent(team, { name, provider, model: config.defaults.models[provider] ?? "", roleId, instructions }, now, id);
    const known = library.presetIds.includes(preset.id);
    if (added && !library.presetIds.includes(added.id)) {
      library.presetIds.push(added.id);
      changed = true;
      const team = known && (library.teams.find(({ id }) => id === preset.id) ?? library.teams.find(({ id }) => id === replaces?.id));
      if (team) for (const agent of agents) {
        if (added.names.includes(agent.name) && config.roles.some(({ id }) => id === agent.roleId) &&
          !team.agents.some((item) => item.roleId === agent.roleId || fold(item.name) === fold(agent.name))) team.agents.push(create(team, agent, newId()));
      }
    }
    if (known) continue;
    library.presetIds.push(preset.id);
    changed = true;
    if (library.teams.some((team) => team.id === preset.id || fold(team.name) === fold(preset.name))) continue;
    const old = replaces && library.teams.find(({ id }) => id === replaces.id);
    if (replaces && !old && library.presetIds.includes(replaces.id)) continue;
    // Un rôle remplacé dans toute la bibliothèque ne change pas la date de l'équipe : les rôles sont comparés aussi.
    const upgraded = old && untouched(old) && old.agents.map(({ roleId }) => roleId).join() === replaces.roleIds.join() ? old : undefined;
    // L'identifiant reste celui que connaissent les projets et les conversations.
    const team = createTeam(preset, now, upgraded?.id ?? preset.id);
    const previous = [...upgraded?.agents ?? []];
    for (const preset of agents) {
      const { roleId } = preset;
      // Un rôle que l'utilisateur a supprimé n'est pas remis dans sa bibliothèque.
      if (!config.roles.some(({ id }) => id === roleId)) continue;
      // L'agent de même rôle garde son identifiant : une conversation peut l'avoir choisi.
      const index = previous.findIndex((agent) => agent.roleId === roleId);
      const id = index < 0 ? newId() : previous.splice(index, 1)[0].id;
      team.agents.push(create(team, preset, id));
    }
    if (upgraded) library.teams[library.teams.indexOf(upgraded)] = team; else library.teams.push(team);
  }
  return changed;
}

/** Motif de refus d'une équipe, ou undefined si elle convient. */
export function teamProblem(library, values, id) {
  for (const [field, label] of [["name", "un nom"], ["category", "une catégorie"], ["mission", "une mission collective"]]) if (!values[field]?.trim()) return `Indiquez ${label}.`;
  for (const [field, label] of [["name", "Le nom"], ["category", "La catégorie"], ["description", "La description"], ["mission", "La mission"], ["instructions", "Les instructions collectives"], ["localName", "Le nom français"], ["deliverables", "Les livrables"], ["successCriteria", "Les critères de réussite"]]) {
    if ((values[field] ?? "").length > teamLimits[field]) return `${label} dépasse ${teamLimits[field]} caractères.`;
  }
  const twin = library.teams.find((team) => team.id !== id && fold(team.name) === fold(values.name));
  return twin && `L’équipe « ${twin.name} » existe déjà. Choisissez un autre nom.`;
}

/** Copie indépendante : ses agents ont leurs propres identifiants, pour participer à côté des originaux. */
export function copyTeam(library, team, newId) {
  return { ...structuredClone(team), name: freeName(library.teams, team.name, teamLimits.name, copySuffix), agents: team.agents.map((agent) => ({ ...agent, id: newId() })) };
}

/** Motif de refus d'un agent, ou undefined s'il convient. */
export function agentProblem(config, team, values, id) {
  if (!values.name?.trim()) return "Donnez un nom à l’agent.";
  for (const [field, label] of [["name", "Le nom"], ["description", "La description"], ["instructions", "Les instructions complémentaires"]]) {
    if ((values[field] ?? "").length > agentLimits[field]) return `${label} dépasse ${agentLimits[field]} caractères.`;
  }
  if (team.agents.some((agent) => agent.id !== id && fold(agent.name) === fold(values.name))) return `Un agent « ${values.name.trim()} » existe déjà dans cette équipe.`;
  if (!providers.includes(values.provider)) return "Choisissez un fournisseur.";
  if (!compatibleModel(config, values.provider, values.model)) return "Ce modèle n’est pas proposé par ce fournisseur. Choisissez-en un autre.";
  if (!config.roles.some((role) => role.id === values.roleId)) return "Choisissez un rôle.";
  return undefined;
}

/** Une chaîne vide désigne le modèle par défaut du fournisseur, toujours compatible. */
export const compatibleModel = (config, provider, model) => model === "" || Boolean(config.models[provider]?.some(({ id }) => id === model));

export const agentCopyName = (team, name) => freeName(team.agents, name, agentLimits.name, copySuffix);

/** Agents d'un projet antérieur aux équipes : un par fournisseur, avec les rôles et modèles du projet. */
function legacyAgents(config, space, now, newId) {
  return providers.map((provider, index) => {
    const { role, model } = resolveAgent(config, space.settings, undefined, provider);
    return createAgent({}, { name: provider, provider, roleId: role.id, model, color: agentColors[index] }, now, newId());
  });
}

/**
 * Range les agents de chaque ancien projet dans une équipe de la bibliothèque, associée à ce projet.
 * L'identifiant vient du projet : un démarrage interrompu puis repris ne crée pas de double.
 * `space.agents` reste en place, sans plus être lu.
 */
export function migrateTeams(config, library, spaces, conversations, now, newId) {
  let changed = false;
  for (const space of spaces) {
    if (Array.isArray(space.teamIds)) continue;
    const agents = Array.isArray(space.agents) ? space.agents : legacyAgents(config, space, now, newId);
    const id = `projet-${space.id}`;
    if (agents.length && !library.teams.some((team) => team.id === id)) {
      const taken = library.teams.some((team) => fold(team.name) === fold(space.name.slice(0, teamLimits.name)));
      library.teams.push(createTeam({
        name: taken ? freeName(library.teams, space.name, teamLimits.name, (index) => ` (${index + 1})`) : space.name.slice(0, teamLimits.name),
        description: "Équipe reprise d’un projet existant.", mission: "Traiter les demandes du projet et produire les livrables attendus.", category: "Projets",
        ...(space.icon ? { icon: space.icon } : {}), ...(space.color ? { color: space.color } : {}),
        agents: agents.map(({ projectId: _, ...agent }) => agent),
      }, now, id));
    }
    space.teamIds = agents.length ? [id] : [];
    if (agents.length) space.defaultTeamId = id;
    // Une conversation commencée garde son équipe si le projet en change ensuite.
    for (const thread of conversations) if (thread.spaceId === space.id && thread.turns.length) thread.teamIds ??= [...space.teamIds];
    changed = true;
  }
  return changed;
}

/** Équipes associées au projet. Une équipe supprimée de la bibliothèque disparaît d'elle-même. */
export const teamsOf = (library, space) => (space?.teamIds ?? []).flatMap((id) => library?.teams.find((team) => team.id === id) ?? []);
export function defaultTeamOf(library, space) {
  const teams = teamsOf(library, space);
  return teams.find(({ id }) => id === space.defaultTeamId) ?? teams[0];
}

/** L'association est une référence : l'équipe n'est pas copiée et n'apporte aucune permission. */
export function associateTeam(space, teamId) {
  space.teamIds = [...new Set([...space.teamIds ?? [], teamId])];
  space.defaultTeamId ??= teamId;
}
export function dissociateTeam(space, teamId) {
  space.teamIds = (space.teamIds ?? []).filter((id) => id !== teamId);
  if (space.defaultTeamId === teamId) space.defaultTeamId = space.teamIds[0];
}

/** Équipes de la conversation : celles qu'elle a choisies parmi les équipes du projet, sinon l'équipe par défaut. */
export function selectedTeams(library, space, thread) {
  if (thread?.teamIds) return teamsOf(library, space).filter(({ id }) => thread.teamIds.includes(id));
  const team = defaultTeamOf(library, space);
  return team ? [team] : [];
}

/** Agents actifs des équipes choisies, limités au choix de la conversation s'il existe. Chacun porte son équipe. */
export function participantsOf(library, space, thread) {
  return selectedTeams(library, space, thread).flatMap((team) => team.agents.filter((agent) => agent.active && (!thread?.agentIds || thread.agentIds.includes(agent.id)))
    .map((agent) => ({ ...agent, team })));
}

/** Revenir à tous les agents efface le choix : ceux qui seront ajoutés ensuite participeront aussi. */
function setParticipants(library, space, thread, chosen) {
  const active = participantsOf(library, space, { teamIds: thread.teamIds }).map(({ id }) => id);
  if (active.every((id) => chosen.has(id))) delete thread.agentIds; else thread.agentIds = active.filter((id) => chosen.has(id));
  if (!participantsOf(library, space, thread).some(({ id }) => id === thread.targetAgentId)) delete thread.targetAgentId;
}
export function chooseParticipant(library, space, thread, agentId, participates) {
  const chosen = new Set(participantsOf(library, space, thread).map(({ id }) => id));
  if (participates) chosen.add(agentId); else chosen.delete(agentId);
  setParticipants(library, space, thread, chosen);
}
/** Une équipe ajoutée participe tout entière ; le choix fait dans les autres ne change pas. */
export function chooseTeam(library, space, thread, teamId, participates) {
  const chosen = new Set(participantsOf(library, space, thread).map(({ id }) => id));
  const others = selectedTeams(library, space, thread).map(({ id }) => id).filter((id) => id !== teamId);
  thread.teamIds = participates ? [...others, teamId] : others;
  if (participates) for (const { id } of library.teams.find((team) => team.id === teamId)?.agents ?? []) chosen.add(id);
  setParticipants(library, space, thread, chosen);
}

/** Ce que la modification ou la suppression d'une équipe concerne. */
export function teamUsage(library, spaces, conversations, teamId) {
  const projects = spaces.filter((space) => space.teamIds?.includes(teamId));
  return {
    projects, defaults: projects.filter((space) => defaultTeamOf(library, space)?.id === teamId), newProjects: library.newProjectTeamId === teamId,
    conversations: conversations.filter((thread) => projects.some((space) => space.id === thread.spaceId && selectedTeams(library, space, thread).some(({ id }) => id === teamId))),
  };
}

/** Ce que les agents et l'historique reçoivent d'une équipe. Une équipe antérieure peut n'avoir ni livrables ni critères. */
const teamBrief = ({ id, name, mission, instructions, deliverables, successCriteria }) =>
  ({ id, name, mission, instructions, ...(deliverables ? { deliverables } : {}), ...(successCriteria ? { successCriteria } : {}) });

/** Copie figée des équipes et de leurs participants, gardée par le tour : l'historique ne suit pas les modifications. */
export function teamSnapshot(config, members) {
  return [...new Set(members.map(({ team }) => team))].map((team) => ({
    ...teamBrief(team),
    agents: members.filter((member) => member.team === team).map(({ id, name, provider, model, roleId }) => ({ id, name, provider, model, role: config.roles.find((role) => role.id === roleId)?.name ?? "" })),
  }));
}

export const permissionKeys = ["write", "install", "commands"];
export const sameFolder = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
/** Permissions accordées à l'équipe d'un projet. Elles valent pour un seul dossier : en changer les retire. */
export function permissionsFor(space, root) {
  const granted = space?.permissions;
  const valid = Boolean(granted?.root && root && sameFolder(granted.root, root)) && granted.write === true;
  // Installer ou lancer des scripts n'a de sens qu'après une écriture autorisée.
  return Object.fromEntries(permissionKeys.map((key) => [key, valid && granted[key] === true]));
}

/** Session Orcheflow d'un tour. Avant les sessions, seul l'identifiant de la proposition, qui est le même, était gardé. */
export const sessionIdOf = (turn) => turn?.sessionId ?? turn?.team?.proposalId;

/** Dernier tour de chaque session : une reprise ajoute un tour, et lui seul suit l'état enregistré. */
export function sessionTurns(thread) {
  const turns = new Map();
  for (const turn of thread?.turns ?? []) if (turn.mode === "team" && sessionIdOf(turn)) turns.set(sessionIdOf(turn), turn);
  return turns;
}

/** Recopie dans un tour l'état enregistré par Orcheflow. Ce que le navigateur est seul à connaître est gardé. */
export function applySession(turn, session) {
  const agents = { ...turn.team?.agents };
  for (const { agent } of session.missions) agents[agent.id] = agent.name;
  Object.assign(turn, {
    mode: "team", message: turn.message ?? session.message, exchanges: turn.exchanges ?? [], sessionId: session.id, sessionRevision: session.revision, origin: session.origin,
    startedAt: turn.startedAt ?? session.createdAt, maxCalls: session.maxCalls, maxCycles: session.maxCycles, state: session.state,
    team: { ...turn.team, canWrite: session.permissions.write, requestKind: session.requestKind, items: session.items, missions: session.missions, changedFiles: session.changedFiles, agents, colors: turn.team?.colors ?? {} },
  });
  if (session.teams?.length) turn.teams ??= session.teams;
  if (session.state === "running") delete turn.completedAt; else turn.completedAt = session.updatedAt;
  if (session.result) turn.result = session.result; else delete turn.result;
  const error = session.error ?? (session.state === "interrupted" ? "Ce travail a été interrompu. Ce qui était terminé est conservé." : undefined);
  if (error) turn.error = error; else delete turn.error;
  return turn;
}

const finishedItem = ({ status }) => ["answered", "met", "not-applicable"].includes(status);
/** Où en est une demande : ce qui est fait, ce qui reste, ce que l'utilisateur doit contrôler et pourquoi l'exécution s'est arrêtée. */
export function runStatus(turn) {
  const items = turn.result?.items ?? turn.team?.items ?? [];
  const open = items.filter((item) => !finishedItem(item));
  const status = { total: items.length, done: items.length - open.length, remaining: open.filter(({ manualCheck }) => !manualCheck), manual: open.filter(({ manualCheck }) => manualCheck) };
  if (turn.state === "running") return status;
  const { result, error } = turn;
  const kind = error ? "stopped" : result?.stop ? ["done", "manual-checks"].includes(result.stop.reason) ? result.stop.reason : "stopped" : result?.status === "succeeded" ? "done" : "stopped";
  const reason = error || result?.stop?.text
    // Les exécutions antérieures n'enregistraient pas la raison : leurs limites sont ce qui s'en approche le plus.
    || (kind === "done" ? "Tous les éléments demandés sont traités." : result?.limitations?.length ? result.limitations.join(" ") : "La raison de cet arrêt n’a pas été enregistrée.");
  return { ...status, kind, reason };
}

/** Réglages que le serveur en cours accepte. Un serveur démarré avant une mise à jour garde les anciennes limites. */
export const boundedRun = (calls, cycles, limits) => ({ maxCalls: Math.min(calls, limits?.maxCalls ?? 12), maxCycles: Math.min(cycles, limits?.untilDone ?? 3) });

/** Ce que fait un agent, d'après le nom d'un événement de sa CLI. Rien si le nom n'apprend rien. */
export function cliAction(name) {
  if (/reasoning/.test(name)) return "Réflexion";
  if (/^item\.started:command_execution$/.test(name)) return "Commande lancée";
  if (/command_execution/.test(name)) return "Résultat de commande reçu";
  if (/file_change/.test(name)) return "Modification de fichiers";
  if (/web_search/.test(name)) return "Recherche sur le web";
  if (/mcp_tool_call/.test(name)) return "Outil utilisé";
  if (/todo_list/.test(name)) return "Plan mis à jour";
  if (/agent_message/.test(name) || name === "assistant") return "Message du modèle reçu";
  if (name === "user") return "Résultat d’outil transmis au modèle";
  if (name === "system:init" || name === "thread.started") return "Session ouverte, attente du modèle";
  return undefined;
}

/** Ajoute une ligne de console. Une ligne identique à la dernière du même fournisseur est comptée, pas répétée. */
export function addConsoleEntry(entries, entry, limit = 160) {
  const last = entries.findLast(({ provider }) => provider === entry.provider);
  if (last && last.text === entry.text && last.kind === entry.kind) Object.assign(last, { time: entry.time, count: (last.count ?? 1) + 1 });
  else entries.push(entry);
  if (entries.length > limit) entries.splice(0, entries.length - limit);
}
export const consoleLine = ({ time, text, count }) => `${time} · ${text}${count > 1 ? ` ×${count}` : ""}`;

export function elapsedText(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  return total < 60 ? `${total} s` : `${Math.floor(total / 60)} min ${total % 60} s`;
}

/** Une réalisation inachevée se reprend à partir de ses éléments, sans nouvelle analyse. */
export function canResume(turn) {
  // Ce qui reste revient à l'utilisateur : aucun agent ne peut avancer.
  if (turn?.result?.stop?.reason === "manual-checks") return false;
  // Une session enregistrée se reprend même si l'arrêt a précédé la fin de l'analyse.
  if (turn?.mode === "team" && turn.sessionId && ["interrupted", "failed"].includes(turn.state) && !turn.projectLockRetained && !turn.result?.proposal?.refused) return true;
  return turn?.mode === "team" && turn.state !== "running" && !turn.projectLockRetained && ["build", "mixed", "bugfix"].includes(turn.team?.requestKind) &&
    turn.team.items?.length > 0 && turn.result?.status !== "succeeded" && !turn.result?.proposal?.refused;
}
export function resumePayload({ team, result }) {
  return { requestKind: team.requestKind, items: result?.items ?? team.items, changedFiles: result?.changedFiles ?? team.changedFiles ?? [], decisions: result?.decisions ?? [],
    ...(team.proposalId ? { proposalId: team.proposalId } : {}) };
}

/** Fournisseur qui répondra vraiment : avec un seul disponible, le serveur lui confie aussi les agents de l'autre. */
export const actualProvider = ({ provider }, available) => !available?.length || available.includes(provider) ? provider : available[0];

/** Configuration envoyée au serveur, qui la valide à nouveau. Chaque équipe n'est transmise qu'une fois. */
export function teamPayload(config, members) {
  return {
    teams: [...new Set(members.map(({ team }) => team))].map(teamBrief),
    agents: members.map(({ id, name, description, provider, model, roleId, instructions, team }) => {
      const { name: roleName, description: roleDescription, instructions: roleInstructions } = config.roles.find((role) => role.id === roleId) ?? {};
      return { id, name, description, provider, model, instructions, teamId: team.id, role: { name: roleName, description: roleDescription, instructions: roleInstructions } };
    }),
  };
}

const agentField = { roleIds: "roleId", models: "model" };
const agentUses = (agent, field, value, provider) => agent[agentField[field]] === value && (!provider || agent.provider === provider);
const uses = (settings, field, value, only) => providers.some((provider) => (!only || provider === only) && settings?.[field]?.[provider] === value);

/** Où un rôle (`roleIds`) ou un modèle (`models`) est explicitement choisi. Les rôles par défaut ne servent plus qu'à la migration. */
export function usageOf(config, library, field, value, provider) {
  return {
    defaults: field === "models" && uses(config.defaults, field, value, provider),
    agents: library.teams.flatMap((team) => team.agents.filter((agent) => agentUses(agent, field, value, provider)).map((agent) => ({ team, agent }))),
  };
}

/** Remplace partout un rôle ou un modèle choisi. L'historique des exécutions garde sa propre copie. */
export function replaceUsage(config, library, field, value, next, provider) {
  // Un nouveau tableau, pour pouvoir revenir à l'ancien si l'enregistrement échoue.
  library.teams = library.teams.map((team) => team.agents.some((agent) => agentUses(agent, field, value, provider))
    ? { ...team, agents: team.agents.map((agent) => agentUses(agent, field, value, provider) ? { ...agent, [agentField[field]]: next ?? "" } : agent) } : team);
  for (const name of provider ? [provider] : providers) {
    if (uses(config.defaults, field, value, name)) config.defaults = chooseAgentSetting(config.defaults, field, name, next ?? "");
  }
}

/** Les rôles étaient de simples textes. Un texte inconnu devient un rôle personnalisé, pour ne rien perdre. */
export function migrateRoleNames(config, owners, now, newId) {
  for (const owner of owners) {
    const { roles, ...settings } = owner.settings ?? {};
    if (!roles) continue;
    const roleIds = {};
    for (const provider of providers) {
      const name = String(roles[provider] ?? "").trim();
      if (!name) continue;
      const wanted = fold(name) === "ingenieur developpeur" ? "developpeur full stack" : fold(name.slice(0, roleLimits.name));
      let role = config.roles.find((item) => fold(item.name) === wanted);
      if (!role) {
        role = {
          id: newId(), name: name.slice(0, roleLimits.name), category: "Général", description: "Rôle repris d’une conversation ou d’un projet existant.",
          instructions: `Tu interviens dans le rôle suivant : ${name}. Apporte les analyses, décisions et questions qui relèvent de ce rôle.`, createdAt: now, updatedAt: now,
        };
        config.roles.push(role);
      }
      roleIds[provider] = role.id;
    }
    owner.settings = { ...settings, roleIds };
  }
}
