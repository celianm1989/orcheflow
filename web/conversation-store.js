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

const fold = (text) => String(text ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

/** Recherche sans accents ni casse : chaque mot doit figurer dans le texte. */
export function matchesSearch(query, ...texts) {
  const text = fold(texts.join(" "));
  return fold(query).split(" ").every((word) => text.includes(word));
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

export function copyName(config, name) {
  const taken = new Set(config.roles.map((role) => fold(role.name)));
  const base = name.slice(0, roleLimits.name - 14);
  let copy = `${base} (copie)`;
  for (let index = 2; taken.has(fold(copy)); index++) copy = `${base} (copie ${index})`;
  return copy;
}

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

/** Une équipe appartient à un projet. Les limites sont celles que le serveur contrôle. */
export const agentLimits = { count: 20, name: 60, description: 300, instructions: 4_000 };
export const agentColors = ["#93bc8f", "#dfab83", "#8fb4d9", "#d69ac3", "#d8c56f", "#7cc7bb", "#b5a3e0", "#e08c8c"];

export function createAgent(space, values, now, id) {
  return { id, projectId: space.id, name: "", description: "", provider: "Claude", model: "", instructions: "", active: true,
    color: agentColors[(space.agents?.length ?? 0) % agentColors.length], ...values, createdAt: now, updatedAt: now };
}

/** Motif de refus d'un agent, ou undefined s'il convient. */
export function agentProblem(config, space, values, id) {
  const agents = space.agents ?? [];
  if (!id && agents.length >= agentLimits.count) return `Un projet accepte ${agentLimits.count} agents au plus.`;
  if (!values.name?.trim()) return "Donnez un nom à l’agent.";
  for (const [field, label] of [["name", "Le nom"], ["description", "La description"], ["instructions", "Les instructions complémentaires"]]) {
    if ((values[field] ?? "").length > agentLimits[field]) return `${label} dépasse ${agentLimits[field]} caractères.`;
  }
  if (agents.some((agent) => agent.id !== id && fold(agent.name) === fold(values.name))) return `Un agent « ${values.name.trim()} » existe déjà dans ce projet.`;
  if (!providers.includes(values.provider)) return "Choisissez un fournisseur.";
  if (!compatibleModel(config, values.provider, values.model)) return "Ce modèle n’est pas proposé par ce fournisseur. Choisissez-en un autre.";
  if (!config.roles.some((role) => role.id === values.roleId)) return "Choisissez un rôle.";
  return undefined;
}

/** Une chaîne vide désigne le modèle par défaut du fournisseur, toujours compatible. */
export const compatibleModel = (config, provider, model) => model === "" || Boolean(config.models[provider]?.some(({ id }) => id === model));

export function agentCopyName(space, name) {
  const taken = new Set(space.agents.map((agent) => fold(agent.name)));
  const base = name.slice(0, agentLimits.name - 14);
  let copy = `${base} (copie)`;
  for (let index = 2; taken.has(fold(copy)); index++) copy = `${base} (copie ${index})`;
  return copy;
}

/** Les deux agents que toute exécution utilisait jusqu'ici, avec les rôles et modèles du projet. */
export function defaultTeam(config, space, now, newId) {
  return providers.map((provider, index) => {
    const { role, model } = resolveAgent(config, space.settings, undefined, provider);
    return createAgent(space, { name: provider, provider, roleId: role.id, model, color: agentColors[index] }, now, newId());
  });
}

/** Donne une équipe aux projets qui n'en ont pas encore. Un mode enregistré par une ancienne version est ignoré. */
export function migrateTeams(config, spaces, now, newId) {
  let changed = false;
  for (const space of spaces) {
    if (Array.isArray(space.agents)) continue;
    space.agents = defaultTeam(config, space, now, newId);
    changed = true;
  }
  return changed;
}

/** Agents actifs du projet, limités au choix de la conversation s'il existe. */
export function participantsOf(space, thread) {
  return (space?.agents ?? []).filter((agent) => agent.active && (!thread?.agentIds || thread.agentIds.includes(agent.id)));
}

/** Revenir à toute l'équipe efface le choix : les agents ajoutés ensuite participeront aussi. */
export function chooseParticipant(space, thread, agentId, participates) {
  const active = space.agents.filter((agent) => agent.active).map(({ id }) => id);
  const chosen = new Set(thread.agentIds ?? active);
  if (participates) chosen.add(agentId); else chosen.delete(agentId);
  if (active.every((id) => chosen.has(id))) delete thread.agentIds; else thread.agentIds = [...chosen];
  if (!participantsOf(space, thread).some(({ id }) => id === thread.targetAgentId)) delete thread.targetAgentId;
}

/** Les tours passés gardent leur propre copie de l'agent. */
export function removeAgent(space, conversations, agentId) {
  space.agents = space.agents.filter(({ id }) => id !== agentId);
  for (const thread of conversations) {
    if (thread.spaceId !== space.id) continue;
    // Une liste vide reste vide : retirer un agent n'en fait pas participer d'autres.
    if (thread.agentIds) thread.agentIds = thread.agentIds.filter((id) => id !== agentId);
    if (thread.targetAgentId === agentId) delete thread.targetAgentId;
  }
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
  if (session.state === "running") delete turn.completedAt; else turn.completedAt = session.updatedAt;
  if (session.result) turn.result = session.result; else delete turn.result;
  const error = session.error ?? (session.state === "interrupted" ? "Ce travail a été interrompu. Ce qui était terminé est conservé." : undefined);
  if (error) turn.error = error; else delete turn.error;
  return turn;
}

/** Une réalisation inachevée se reprend à partir de ses éléments, sans nouvelle analyse. */
export function canResume(turn) {
  // Une session enregistrée se reprend même si l'arrêt a précédé la fin de l'analyse.
  if (turn?.mode === "team" && turn.sessionId && ["interrupted", "failed"].includes(turn.state) && !turn.projectLockRetained && !turn.result?.proposal?.refused) return true;
  return turn?.mode === "team" && turn.state !== "running" && !turn.projectLockRetained && ["build", "mixed", "bugfix"].includes(turn.team?.requestKind) &&
    turn.team.items?.length > 0 && turn.result?.status !== "succeeded" && !turn.result?.proposal?.refused;
}
export function resumePayload({ team, result }) {
  return { requestKind: team.requestKind, items: result?.items ?? team.items, changedFiles: result?.changedFiles ?? team.changedFiles ?? [], decisions: result?.decisions ?? [],
    ...(team.proposalId ? { proposalId: team.proposalId } : {}) };
}

/** Configuration envoyée au serveur, qui la valide à nouveau. */
export function teamPayload(config, agents) {
  return agents.map(({ id, name, description, provider, model, roleId, instructions }) => {
    const { name: roleName, description: roleDescription, instructions: roleInstructions } = config.roles.find((role) => role.id === roleId) ?? {};
    return { id, name, description, provider, model, instructions, role: { name: roleName, description: roleDescription, instructions: roleInstructions } };
  });
}

const agentField = { roleIds: "roleId", models: "model" };
const agentUses = (agent, field, value, provider) => agent[agentField[field]] === value && (!provider || agent.provider === provider);
const uses = (settings, field, value, only) => providers.some((provider) => (!only || provider === only) && settings?.[field]?.[provider] === value);

/** Où un rôle (`roleIds`) ou un modèle (`models`) est explicitement choisi. */
export function usageOf(config, spaces, field, value, provider) {
  return {
    defaults: uses(config.defaults, field, value, provider),
    agents: spaces.flatMap((space) => (space.agents ?? []).filter((agent) => agentUses(agent, field, value, provider)).map((agent) => ({ space, agent }))),
  };
}

/** Remplace partout un rôle ou un modèle choisi. L'historique des exécutions garde sa propre copie. */
export function replaceUsage(config, spaces, field, value, next, provider) {
  for (const space of spaces) {
    // Un nouveau tableau, pour pouvoir revenir à l'ancien si l'enregistrement échoue.
    space.agents = space.agents?.map((agent) => agentUses(agent, field, value, provider) ? { ...agent, [agentField[field]]: next ?? "" } : agent);
  }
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
