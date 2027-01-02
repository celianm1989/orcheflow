import {
  actualProvider, agentColors, agentCopyName, agentProblem, associateTeam, chooseParticipant, chooseTeam, compatibleModel, copyTeam, createAgent, createLibrary, createTeam, defaultTeamOf, dissociateTeam, loadLibrary, migrateTeams, participantsOf,
  refreshDefaultTeams, saveLibrary, searchOptions, selectedTeams, teamLimits, teamPayload, teamProblem, teamSnapshot, teamsOf, teamUsage, applySession, boundedRun, canResume, runStatus, sessionIdOf, sessionTurns, permissionKeys, permissionsFor, resumePayload,
  addConsoleEntry, cliAction, consoleLine, elapsedText,
  chooseAgentSetting, copyName, createConfig, loadConfig, loadConversations, loadSpaces, matchesSearch, memoryTemplate, mergeModels, parseMarkdown, refreshDefaultRoles, restoreInstructions, sameFolder,
  migrateRoleNames, modelProblem, plainTitle, providers, referenceExtensions, referenceProblem, rememberRun, replaceUsage,
  resolveSetting, roleLimits, roleProblem, saveConfig, saveConversations, saveSpaces, spaceLimits, spacePayload, titleFromMessage, transmittedTurns, usageOf,
} from "/conversation-store.js";

const byId = (id) => document.getElementById(id);
const projectSelect = byId("project");
const pickProject = byId("pick-project");
const input = byId("message");
const searchInput = byId("conversation-search");
const maxCalls = byId("max-calls");
const maxCycles = byId("max-cycles");
const addressee = byId("addressee");
const settingControls = { maxCalls, maxCycles };
/** Un bug passe par l'analyse, la reproduction, la correction et la revue, avec quelques recherches : 6 appels n'y suffisent pas. */
const builtinSettings = { maxCalls: "10", maxCycles: "30" };
let storage;
try { storage = window.localStorage; } catch { storage = undefined; }
let conversations = storage ? loadConversations(storage) : [];
let config; // Absent si le serveur en cours d'exécution ne connaît pas encore la configuration des agents.
let library; // Équipes communes à tous les projets. Absente dans les mêmes cas.
let defaultRoles = [];
let modelPattern;
let canListModels = false;
let supportsPermissions = false; // Faux si le serveur en cours d'exécution ne connaît pas encore les permissions de projet.
let supportsTeams = false; // Faux si le serveur en cours d'exécution ne connaît pas encore les équipes.
const restartNotice = "Redémarrez le serveur Orcheflow, puis rechargez cette page : la version en cours d’exécution est plus ancienne que l’interface.";
let activeThread;
// Un « space » est un projet Orcheflow; `thread.project` désigne le dossier de travail d'une conversation.
let spaces = storage ? loadSpaces(storage) : [];
let activeSpace; // Projet dont l'accueil est affiché, sans conversation active.
let homeChoice = {}; // Équipes et participants choisis sur cet accueil, pour la conversation que l'envoi créera.
let sensitiveNames; // Absent si le serveur en cours d'exécution ne connaît pas encore les projets.
let activeRequest;
let runLimits; // Absent si le serveur en cours d'exécution date d'avant ces limites.
let supportsSessions = false; // Faux si le serveur en cours d'exécution ne conserve pas encore les sessions.
let storedSessions = []; // Sessions enregistrées par Orcheflow, commencées ici ou dans un terminal.
let availableProviders; // Absent si le serveur en cours d'exécution ne l'indique pas.
let providerSkills = []; // Compétences dont le fournisseur préféré est réglable.
let pickingProject = false;
let demoMode = false;
let builder; // Assistant de prompt. Absent si le serveur en cours d'exécution ne fournit pas encore ses fichiers.
let advisor; // Recommandation d'équipe. Absente dans le même cas.
let guided = false; // Mode de saisie affiché. Le brouillon de chaque mode est conservé.
let persistWarningShown = false;

function saveConversationsNow() {
  if (!storage || !saveConversations(storage, conversations)) {
    if (!persistWarningShown) setNotice("Le stockage local est indisponible ou plein. Exportez vos échanges importants avant de fermer l’onglet.");
    persistWarningShown = true;
    return;
  }
  persistWarningShown = false;
}

function saveSpacesNow() {
  if (storage && saveSpaces(storage, spaces)) return true;
  setNotice("Le projet n’a pas pu être enregistré : le stockage local est indisponible ou plein.");
  return false;
}

function saveLibraryNow() {
  if (storage && saveLibrary(storage, library)) return true;
  configMessage("Enregistrement impossible : le stockage local est indisponible ou plein.");
  return false;
}

const spaceOf = (thread) => spaces.find((space) => space.id === thread?.spaceId);
const currentSpace = () => activeThread ? spaceOf(activeThread) : activeSpace;
/** Les équipes se choisissent dans un projet : une conversation indépendante rejoint celui de son dossier lors de l'envoi. */
const folderSpace = (root) => spaces.find((space) => !space.archived && sameFolder(space.folder.root, root));
const choice = () => activeThread ?? homeChoice;
const teamById = (id) => library?.teams.find((team) => team.id === id);
const teamSpace = () => currentSpace() ?? (activeThread?.project ? folderSpace(activeThread.project.root) : undefined);
/** Équipe choisie avant que la conversation rejoigne un projet : elle y sera associée lors de l'envoi. */
const plannedTeam = () => currentSpace() ? undefined : teamById(activeThread?.plannedTeam?.teamId);
function chosenTeams() { const team = plannedTeam(); return team ? [team] : selectedTeams(library, teamSpace(), choice()); }
function chosenMembers() {
  const team = plannedTeam();
  if (!team) return participantsOf(library, teamSpace(), choice());
  const { agentIds } = activeThread.plannedTeam;
  return team.agents.filter((agent) => agent.active && (!agentIds || agentIds.includes(agent.id))).map((agent) => ({ ...agent, team }));
}
const currentFolder = () => activeThread?.project ?? activeSpace?.folder;
const byActivity = (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
const threadsOf = (space) => conversations.filter((thread) => thread.spaceId === space.id).sort(byActivity);

function selectedProject() {
  const option = projectSelect.selectedOptions[0];
  return option?.value ? { id: option.value, name: option.textContent ?? "Projet", root: option.dataset.root ?? "", path: "" } : undefined;
}

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

/** Seuls les réglages modifiés sont enregistrés; les autres restent hérités du projet ou d'Orcheflow. */
function saveSettings(values) {
  const owner = activeThread ?? activeSpace;
  if (!owner) return;
  owner.settings = { ...owner.settings, ...values };
  if (activeThread) touchConversation(activeThread); else saveSpacesNow();
}

/** Équipes et participants de la conversation, et destinataire de la prochaine demande. */
function showTeam() {
  const space = teamSpace();
  const joined = currentSpace();
  byId("manage-agents").hidden = !joined;
  byId("addressee-field").hidden = !joined || !supportsTeams;
  byId("team-permissions").hidden = !supportsTeams || demoMode || !currentFolder();
  byId("team-picker").hidden = true;
  byId("provider-notice").hidden = true;
  if (!supportsTeams) { byId("team-summary").textContent = restartNotice; byId("participants").replaceChildren(); return; }
  const granted = permissionsFor(space, (activeThread?.project ?? space?.folder)?.root);
  byId("edit-permissions").hidden = !supportsPermissions || !joined;
  byId("team-permissions").firstElementChild.textContent = !supportsPermissions
    ? "Ancien serveur Orcheflow encore en marche : l’écriture n’est pas réglable. Dans son terminal, faites Ctrl + C, relancez « npm.cmd run ui », puis rechargez cette page."
    : granted.write
    ? `Permissions du projet : ${permissionKeys.filter((key) => granted[key]).map((key) => permissionTexts[key][0].toLowerCase()).join(", ")}.`
    : "Permissions du projet : lecture seule. Si votre demande exige des fichiers, Orcheflow demandera votre accord.";
  const selected = chosenTeams();
  const members = chosenMembers();
  const planned = plannedTeam();
  const active = selected.flatMap((team) => team.agents.filter((agent) => agent.active));
  const wanted = choice().targetAgentId;
  addressee.replaceChildren(new Option(`${selected.length > 1 ? "Toutes les équipes choisies" : "Toute l’équipe"} · Orcheflow choisit les agents utiles`, ""),
    ...members.map((agent) => new Option([agent.name, ...(selected.length > 1 ? [agent.team.name] : []), roleName(agent)].join(" · "), agent.id)));
  addressee.value = members.some(({ id }) => id === wanted) ? wanted : "";
  const newTeam = teamById(library.newProjectTeamId);
  byId("team-summary").textContent = planned ? `Équipe « ${planned.name} » choisie, ${members.length} agent(s) sur ${active.length}. À l’envoi, la conversation rejoindra ${space ? `le projet « ${space.name} »` : "un nouveau projet créé pour ce dossier"}, et l’équipe y sera associée.`
    : !space ? `Conversation indépendante. À l’envoi, Orcheflow créera un projet pour ce dossier, ${newTeam ? `avec l’équipe « ${newTeam.name} »` : "sans équipe"}, et y rattachera la conversation.`
    : !joined ? `Conversation indépendante. À l’envoi, elle rejoindra le projet « ${space.name} », qui utilise ce dossier, avec son équipe par défaut et ses permissions.`
    : !teamsOf(library, space).length ? "Aucune équipe dans ce projet. Assignez-en une pour lancer une demande."
    : !selected.length ? "Aucune équipe choisie. Ajoutez-en une ci-dessous."
    : !active.length ? "Aucun agent actif dans cette sélection. Activez un agent ou ajoutez une équipe."
    : !members.length ? "Aucun participant. Cochez au moins un agent."
    : choice().agentIds ? `${members.length} participant(s) sur ${active.length} agent(s) actif(s).` : "Tous les agents actifs participent.";
  byId("team-picker").hidden = !joined || teamsOf(library, space).length === selected.length;
  const replaced = members.find((agent) => actualProvider(agent, availableProviders) !== agent.provider);
  byId("provider-notice").hidden = !replaced;
  if (replaced) {
    const missing = replaced.provider;
    byId("provider-notice").textContent = `${availableProviders[0]} répond à la place de ${missing} : ce serveur Orcheflow a démarré sans ${missing}. Si ${missing} est installé, la variable ORCHEFLOW_PROVIDERS l’écarte. Dans le terminal d’Orcheflow, faites Ctrl + C, lancez « Remove-Item Env:ORCHEFLOW_PROVIDERS », puis « npm.cmd run ui », et rechargez cette page.`;
  }
  const change = (action) => { action(); if (activeThread) touchConversation(); showTeam(); syncControls(); };
  byId("participants").replaceChildren(...selected.map((team) => {
    const group = node("div", undefined, "team-group"); group.setAttribute("role", "group"); group.setAttribute("aria-label", `Équipe ${team.name}`);
    const heading = node("div", undefined, "team-heading"); heading.title = team.mission;
    heading.append(spaceIcon(team), node("strong", team.name));
    if (joined) heading.append(named(textButton("✕", () => change(() => chooseTeam(library, space, choice(), team.id, false)), "thread-action"), `Retirer l’équipe ${team.name} de la conversation`));
    // Avant l'envoi, les cases ne sont pas affichées : seuls les agents retenus le sont.
    group.append(heading, ...team.agents.filter((agent) => agent.active && (!planned || members.some(({ id }) => id === agent.id))).map((agent) => {
      const label = node("label", undefined, "participant");
      const box = node("input"); box.type = "checkbox"; box.checked = members.some(({ id }) => id === agent.id); box.hidden = !joined;
      box.onchange = () => change(() => chooseParticipant(library, space, choice(), agent.id, box.checked));
      const words = node("span"); const provider = actualProvider(agent, availableProviders);
      words.append(node("strong", agent.name), node("small", `${provider === agent.provider ? provider : `${provider} (remplace ${agent.provider})`} · ${roleName(agent)}`));
      label.append(box, agentDot(agent), words);
      return label;
    }));
    return group;
  }));
  advisor?.refresh();
}

/** Choisit une équipe pour la conversation et l'associe à son projet. Aucune permission n'est ajoutée. */
function adoptTeam(teamId, agentIds, makeDefault = false) {
  const space = currentSpace();
  const owner = choice();
  if (!space) owner.plannedTeam = { teamId, ...(agentIds ? { agentIds } : {}) };
  else {
    if ((!space.teamIds?.includes(teamId) || makeDefault) && !changeSpaces(() => { associateTeam(space, teamId); if (makeDefault) space.defaultTeamId = teamId; })) return false;
    owner.teamIds = [teamId];
    if (agentIds) owner.agentIds = agentIds; else delete owner.agentIds;
  }
  delete owner.targetAgentId;
  if (activeThread) touchConversation();
  refreshAgents();
  return true;
}

const permissionTexts = {
  write: ["Créer et modifier les fichiers", "Les agents chargés d’une réalisation lisent, créent et modifient les fichiers du dossier de travail, et de lui seul. Dans un dépôt Git, ils travaillent dans une copie : vous choisissez ensuite les changements à appliquer."],
  install: ["Installer les dépendances", "Orcheflow lance npm install. C’est la seule opération qui utilise le réseau : npm télécharge les paquets choisis par les agents et exécute leurs scripts d’installation."],
  commands: ["Lancer les scripts et vérifier le démarrage", "Orcheflow lance les scripts test, typecheck et build du projet, puis le démarre quelques instants. Ce code, écrit en partie par les agents, s’exécute avec votre compte Windows. Dans un dépôt Git, il s’exécute dans la copie."],
};
function permissionsSection(space) {
  const { root } = space.folder;
  const rows = permissionKeys.map((key) => {
    const [title, help] = permissionTexts[key];
    const label = node("label", undefined, "write-consent");
    const box = node("input"); box.type = "checkbox";
    const granted = permissionsFor(space, root);
    box.checked = granted[key];
    box.disabled = space.archived || Boolean(activeRequest) || (key !== "write" && !granted.write);
    box.onchange = async () => {
      if (box.checked && !window.confirm(`${title}, dans « ${root} », pour toutes les prochaines demandes de ce projet, quelles que soient ses équipes ?\n\n${help}`)) { box.checked = false; return; }
      const previous = space.permissions;
      space.permissions = { ...granted, root, [key]: box.checked };
      try {
        // Le terminal utilise les mêmes permissions : elles ne changent ici que si le serveur les a enregistrées.
        if (supportsSessions) Object.assign(space.permissions, (await apiPost("/api/permissions", { projectId: space.folder.id, permissions: permissionsFor(space, root) })).permissions);
        if (!saveSpacesNow()) space.permissions = previous;
      } catch (error) { space.permissions = previous; setNotice(error.message); }
      refreshAgents();
    };
    const words = node("span"); words.append(node("strong", title), node("small", help));
    label.append(box, words);
    return label;
  });
  const section = homeSection("Permissions", undefined, node("p", `Dossier concerné : ${root}`, "home-text"), ...rows,
    node("p", "Sans permission, Orcheflow pose la question pendant l’exécution et votre réponse ne vaut que pour la demande en cours. Ni une équipe, ni le rôle d’un agent n’accordent de permission. Les agents n’ont jamais accès aux commandes, au réseau, à Git, ni aux fichiers situés hors du dossier. Ces permissions valent pour ce dossier, dans cette page et dans le terminal.", "muted"));
  section.classList.add("permissions-section");
  return section;
}

const roleName = (agent) => config?.roles.find((role) => role.id === agent.roleId)?.name ?? "Rôle introuvable";
function agentDot(agent) {
  const dot = node("span", undefined, "agent-dot");
  dot.setAttribute("aria-hidden", "true");
  dot.style.setProperty("--agent-color", agent.color);
  return dot;
}

function setNotice(message = "") {
  byId("notice").textContent = message;
  byId("notice").hidden = !message;
}

function syncControls() {
  const running = Boolean(activeRequest);
  const locked = running || pickingProject;
  const available = Boolean(activeThread || activeSpace);
  const space = currentSpace();
  byId("send").disabled = locked || !available || (!guided && !input.value.trim());
  for (const id of ["prompt-builder", "mode-free", "mode-guided"]) byId(id).disabled = locked;
  if (activeThread?.workspaceMissing || space?.archived || (activeSpace && !activeThread && activeSpace.folderMissing)) byId("send").disabled = true;
  const team = teamSpace();
  if (supportsTeams && team && !chosenMembers().length) byId("send").disabled = true;
  byId("team-advice").inert = locked;
  addressee.disabled = locked;
  for (const control of document.querySelectorAll("#participants input, #participants button, #team-picker input, #space-home button, #space-home .picker input")) control.disabled = locked;
  byId("manage-agents").disabled = locked;
  byId("edit-permissions").disabled = locked;
  byId("stop").hidden = !running;
  byId("new").disabled = locked || !available;
  byId("new-space").disabled = locked || !available;
  projectSelect.disabled = locked || !activeThread;
  pickProject.disabled = locked;
  byId("change-workspace").disabled = locked;
  byId("open-workspace").disabled = locked || !currentFolder()?.id || activeThread?.workspaceMissing;
  for (const id of ["up-folder", "create-folder", "refresh-files"]) byId(id).disabled = locked || !activeThread?.project?.id || activeThread?.workspaceMissing;
  input.disabled = locked;
  for (const control of Object.values(settingControls)) control.disabled = locked;
  for (const button of document.querySelectorAll("#spaces button, #threads button, #stored-sessions button, #context-bar button")) button.disabled = locked;
}

/** Une demande guidée appartient à la conversation ou, avant elle, à l'accueil du projet. */
const draftOwner = () => activeThread ?? activeSpace;
let draftTimer;
function saveDraft() {
  clearTimeout(draftTimer);
  draftTimer = undefined;
  // Un brouillon ne change pas l'ordre des conversations.
  saveConversationsNow();
  if (storage) saveSpaces(storage, spaces);
}
function draftChanged() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraft, 400);
  showDraftMark();
  adviseLater();
}
let adviceTimer;
/** La recommandation suit la saisie, sans la ralentir. */
function adviseLater() { clearTimeout(adviceTimer); adviceTimer = setTimeout(() => advisor?.refresh(), 250); }
window.addEventListener("pagehide", () => { if (draftTimer) saveDraft(); });
function showDraftMark() { byId("mode-guided").textContent = !guided && builder?.hasAnswers(draftOwner()?.promptDraft) ? "Guidé · brouillon" : "Guidé"; }

/** Affiche la saisie libre ou le formulaire. Aucun des deux brouillons n'est effacé. */
function showInputMode(next) {
  guided = Boolean(next && builder && draftOwner());
  const owner = draftOwner();
  if (guided) { owner.promptDraft ??= { answers: {} }; owner.promptDraft.open = true; builder.show(); }
  else { delete owner?.promptDraft?.open; byId("prompt-builder").replaceChildren(); }
  byId("prompt-builder").hidden = !guided;
  input.hidden = guided;
  document.querySelector(".conversation").toggleAttribute("data-guided", guided);
  byId("mode-free").setAttribute("aria-pressed", String(!guided));
  byId("mode-guided").setAttribute("aria-pressed", String(guided));
  showDraftMark();
  syncControls();
  advisor?.refresh();
}
function switchInputMode(next, templateId) {
  const owner = draftOwner();
  if (!owner || activeRequest) return;
  if (templateId) { owner.promptDraft ??= { answers: {} }; owner.promptDraft.templateId = templateId; delete owner.promptDraft.mission; }
  showInputMode(next);
  draftChanged();
  (guided ? byId("prompt-template") : input).focus();
}

/** Demande envoyée depuis le formulaire : son titre, son texte et de quoi le rouvrir. */
function guidedMessage(turn) {
  const detail = node("details");
  detail.append(node("summary", `Prompt envoyé${turn.guided.edited ? ", modifié à la main" : ""}`), markdownView(turn.message));
  return [node("p", turn.title ?? turn.guided.templateName), detail, ...(builder ? [textButton("Réutiliser ce formulaire", () => reuseForm(turn), "link-button")] : [])];
}
function reuseForm({ guided: { templateId, templateName, answers, choice: mission } }) {
  const owner = draftOwner();
  if (!owner || activeRequest) return;
  if (builder.hasAnswers(owner.promptDraft) && !window.confirm("Remplacer les réponses du formulaire en cours par celles de cette demande ?")) return;
  owner.promptDraft = { templateId, ...mission, answers: structuredClone(answers) };
  switchInputMode(true);
  if (!builder.hasTemplate(templateId)) setNotice(`Le modèle « ${templateName} » n’existe plus. Choisissez une autre mission : les réponses communes seront reprises.`);
}

function historyList() {
  const query = searchInput.value.trim().toLocaleLowerCase("fr");
  const matches = (thread) => !query || `${thread.title} ${thread.project?.name ?? ""} ${spaceOf(thread)?.name ?? ""} ${thread.turns.map((turn) => turn.message).join(" ")}`.toLocaleLowerCase("fr").includes(query);
  byId("threads").replaceChildren(...conversations.filter((thread) => !spaceOf(thread) && matches(thread)).sort(byActivity).map(threadRow));
  const groups = spaces.map((space) => ({ space, threads: threadsOf(space).filter(matches) }))
    .filter(({ space, threads }) => !query || threads.length || space.name.toLocaleLowerCase("fr").includes(query));
  const group = ({ space, threads }) => spaceGroup(space, threads, Boolean(query));
  const list = byId("spaces");
  const archivesOpen = list.querySelector(".archives")?.open;
  list.replaceChildren(...groups.filter(({ space }) => !space.archived).map(group));
  if (!spaces.length) list.append(node("p", "Aucun projet pour l’instant.", "muted"));
  const archived = groups.filter(({ space }) => space.archived);
  if (archived.length) {
    const block = node("details", undefined, "archives");
    block.open = Boolean(query) || Boolean(archivesOpen) || archived.some(({ space }) => space === currentSpace());
    block.append(node("summary", `Archivés · ${archived.length}`), ...archived.map(group));
    list.append(block);
  }
  showStoredSessions(query);
}

const sessionStates = { running: "en cours", interrupted: "interrompue", completed: "terminée", partial: "inachevée", failed: "en échec" };
/** Sessions qu'aucune conversation de ce navigateur ne montre : commencées dans un terminal ou dans un autre navigateur. */
function showStoredSessions(query) {
  const shown = new Set(conversations.flatMap((thread) => [...sessionTurns(thread).keys()]));
  const others = storedSessions.filter(({ id, message, project }) => !shown.has(id) && (!query || `${message} ${project.name}`.toLocaleLowerCase("fr").includes(query)));
  byId("stored-sessions").hidden = !others.length;
  byId("stored-sessions").querySelector("summary").textContent = `Autres sessions de ce poste · ${others.length}`;
  byId("stored-sessions-list").replaceChildren(...others.map((session) => {
    const button = textButton("", () => openSession(session), "thread");
    button.append(node("span", titleFromMessage(session.message), "thread-title"),
      node("small", `${session.project.name} · ${session.origin === "web" ? "web" : "terminal"} · ${sessionStates[session.state]}${session.files ? ` · ${session.applied}/${session.files} appliqué(s)` : ""}`));
    return button;
  }));
}

function spaceIcon(space) {
  const icon = node("span", space.icon, "space-icon");
  icon.setAttribute("aria-hidden", "true");
  icon.style.setProperty("--space-color", space.color);
  return icon;
}

function spaceGroup(space, threads, searching) {
  const open = searching || !space.collapsed;
  const group = node("div", undefined, "space-group");
  const row = node("div", undefined, "space-row");
  const toggle = node("button", open ? "▾" : "▸", "thread-action"); toggle.type = "button";
  toggle.setAttribute("aria-expanded", String(open));
  toggle.setAttribute("aria-label", `${open ? "Replier" : "Déplier"} le projet « ${space.name} »`);
  toggle.onclick = () => { space.collapsed = open; saveSpacesNow(); historyList(); syncControls(); };
  const title = node("button", undefined, "thread space-title"); title.type = "button"; title.title = space.name;
  title.append(spaceIcon(space), node("span", space.name, "thread-title"));
  if (space === activeSpace && !activeThread) title.setAttribute("aria-current", "true");
  title.onclick = () => openSpace(space);
  row.append(toggle, title);
  if (!space.archived) {
    const add = node("button", "＋", "thread-action"); add.type = "button"; add.title = "Nouvelle conversation dans ce projet";
    add.setAttribute("aria-label", `Nouvelle conversation dans « ${space.name} »`);
    add.onclick = () => { space.collapsed = false; saveSpacesNow(); startConversation(space.folder, space); input.focus(); };
    row.append(add);
  }
  group.append(row);
  if (open) {
    const list = node("div", undefined, "space-threads");
    list.append(...(threads.length ? threads.map(threadRow) : [node("p", "Aucune conversation", "muted")]));
    group.append(list);
  }
  return group;
}

function threadRow(thread) {
  const row = node("div", undefined, "thread-row");
  const label = plainTitle(thread.title) || "Nouvelle conversation";
  const button = node("button", undefined, "thread");
  button.append(node("span", label, "thread-title"));
  button.type = "button";
  button.title = `${label} · ${thread.project?.name ?? "Projet"}`;
  if (thread === activeThread) button.setAttribute("aria-current", "true");
  button.onclick = () => activateConversation(thread);
  const rename = node("button", "✎", "thread-action"); rename.type = "button"; rename.title = "Renommer";
  rename.setAttribute("aria-label", `Renommer la conversation « ${label} »`);
  rename.onclick = () => {
    const title = window.prompt("Nom de la conversation", label);
    if (title?.trim()) { thread.title = title.trim().slice(0, 100); touchConversation(thread); render(); }
  };
  const remove = node("button", "✕", "thread-action"); remove.type = "button"; remove.title = "Supprimer";
  remove.setAttribute("aria-label", `Supprimer la conversation « ${label} »`);
  remove.onclick = () => {
    if (!window.confirm(`Supprimer la conversation « ${label} » ? Les fichiers du projet ne seront pas supprimés.`)) return;
    conversations = conversations.filter((item) => item !== thread);
    const space = spaceOf(thread);
    if (thread === activeThread) activeThread = undefined;
    if (activeThread || activeSpace) { /* L'affichage courant reste valable. */ }
    else if (space) openSpace(space);
    else if (conversations.length) activateConversation([...conversations].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0]);
    else startConversation(selectedProject());
    saveConversationsNow(); render();
  };
  const actions = node("div", undefined, "thread-actions");
  const move = node("button", "Déplacer", "thread-action thread-move"); move.type = "button"; move.title = "Déplacer vers un projet";
  move.setAttribute("aria-label", `Déplacer la conversation « ${label} » vers un projet`);
  move.onclick = () => openMove(thread);
  actions.append(move, rename, remove);
  row.append(button, actions);
  return row;
}

function touchConversation(thread = activeThread) {
  if (!thread) return;
  thread.updatedAt = new Date().toISOString();
  saveConversationsNow();
}

/** Les modes autres que l'équipe n'existent plus : leurs anciennes exécutions restent lisibles. */
const modeLabels = { workflow: "Proposition, critique et révision", dialogue: "Dialogue", "autonomous-dialogue": "Dialogue autonome", autonomous: "Produit autonome", team: "Équipes du projet" };
const connectionCauses = {
  "idle-timeout": "aucune donnée reçue du service", "connect-failed": "connexion au service impossible",
  "stream-closed": "réponse coupée par le service ou le réseau", "rate-limited": "trop de requêtes", quota: "crédits ou quota épuisés",
  authentication: "authentification refusée", overloaded: "service surchargé", "service-error": "erreur du service", unknown: "cause non reconnue",
};
const stopReasons = { timeout: "délai dépassé", "connection-lost": "connexion perdue", cancelled: "annulation", "process-error": "erreur du processus" };
const seconds = (ms) => `${Math.round(ms / 1000)} s`;

/** Traduit une étape technique. Le serveur n'envoie que des mesures et des libellés connus. */
function debugText(event) {
  switch (event.step) {
    case "process-started": return `Processus ${event.pid ?? "sans identifiant"} démarré · ${event.write ? "écriture" : "lecture seule"} · délai ${seconds(event.timeoutMs)} · prompt ${event.promptBytes} octets`;
    case "first-output": return "Première sortie de la CLI";
    case "cli-event": return `Événement ${event.name}`;
    case "connection": return `Connexion${event.attempt ? `, nouvelle tentative ${event.attempt}` : ""} : ${connectionCauses[event.cause] ?? connectionCauses.unknown}${event.status ? ` (HTTP ${event.status})` : ""}`;
    case "silence": return `Aucune sortie depuis ${seconds(event.silentMs)}`;
    case "stop-requested": return `Arrêt demandé : ${stopReasons[event.reason]} · dernière sortie il y a ${seconds(event.silentMs)}`;
    case "process-closed": return `Processus fermé · code ${event.exitCode ?? "aucun"} · sortie ${event.stdoutBytes} octets · erreurs ${event.stderrBytes} octets`;
    default: return "Étape inconnue";
  }
}

function runLabel(turn) {
  return `Exécution du ${new Date(turn.startedAt).toLocaleString()} · ${modeLabels[turn.mode] ?? turn.mode} · ${turn.state === "running" ? "en cours" : "terminée"}`;
}

function logDebug({ provider, at, event }, turn) {
  if (!["Codex", "Claude"].includes(provider)) return;
  turn.debugEntries ??= [];
  const failed = event.step === "connection" || event.step === "stop-requested";
  const time = new Date(at).toLocaleTimeString();
  turn.debugEntries.push({ provider, time, text: debugText(event), kind: failed ? "error" : "info" });
  if (turn.debugEntries.length > 200) turn.debugEntries.splice(0, turn.debugEntries.length - 200);
  const action = event.step === "cli-event" ? cliAction(event.name) : undefined;
  const text = event.step === "cli-event" ? action : debugText(event);
  // « warning » et non « error » : le code d'erreur de l'appel reste à consigner par logAgent.
  if (text) addConsoleEntry(turn.consoleEntries ??= [], { provider, time, text, kind: failed ? "warning" : "info" });
  if (event.step === "process-started") setLive(turn, { provider, lastAt: undefined, startedAt: Date.now(), action: undefined });
  else if (event.step === "process-closed") setLive(turn, { provider: undefined, action: undefined });
  else if (event.step === "first-output" || event.step === "cli-event") setLive(turn, { provider, lastAt: Date.now(), ...(action ? { action } : {}) });
  updateProgress(turn);
}

function diagnosticText(turn) {
  const lines = (entries, provider) => (entries ?? []).filter((entry) => entry.provider === provider).map(consoleLine);
  return [runLabel(turn), ...["Codex", "Claude"].flatMap((provider) => [
    "", provider, ...lines(turn.consoleEntries, provider), `${provider} · debug`, ...lines(turn.debugEntries, provider),
  ])].join("\n");
}

function logAgent(provider, text, kind = "info", turn = activeThread?.turns.at(-1)) {
  if (!turn || !["Codex", "Claude"].includes(provider)) return;
  addConsoleEntry(turn.consoleEntries ??= [], { provider, time: new Date().toLocaleTimeString(), text, kind });
  updateProgress(turn);
  touchConversation(turn === activeThread?.turns.at(-1) ? activeThread : undefined);
}

const progressLimit = 300;
/** Ce qui se passe à l'instant, par demande. Jamais enregistré : ces données n'ont de sens que pendant l'exécution. */
const liveStates = new WeakMap();
function setLive(turn, change) {
  // Tout nouvel événement met fin à une attente de réponse ou de relance.
  liveStates.set(turn, { ...liveStates.get(turn), waiting: undefined, ...change });
}
const startTask = (turn, task) => setLive(turn, { task, since: Date.now(), action: undefined });
const agentLabel = ({ name, provider }) => `${name} (${provider})`;

function progressTitle(turn) {
  const time = elapsedText((turn.completedAt ? Date.parse(turn.completedAt) : Date.now()) - Date.parse(turn.startedAt));
  if (turn.state === "running") {
    if (liveStates.get(turn)?.waiting === "answer") return `Votre réponse est attendue · ${time}`;
    // Une commande longue, comme l'installation, est nommée dans le titre tant qu'elle dure.
    const { kind, text } = turn.progress?.at(-1) ?? {};
    const missions = turn.team?.missions ?? [];
    const begun = missions.filter(({ status }) => status !== "pending").length;
    return [kind === "step" ? text.split(/\.(?:\s|$)/)[0] : "Travail en cours", begun ? `mission ${begun} sur ${missions.length}` : "", time].filter(Boolean).join(" · ");
  }
  const count = turn.progress?.length ?? 0;
  return `Déroulé de l’exécution · ${count} étape${count > 1 ? "s" : ""} · ${time}`;
}

/** Tâche en cours et dernier signe reçu de la CLI : un long silence se distingue ainsi d'un travail actif. */
function liveLines(turn) {
  if (turn.remote) return ["Travail en cours dans une autre fenêtre."];
  const { task, since, provider, action, lastAt, startedAt, waiting } = liveStates.get(turn) ?? {};
  if (waiting === "answer") return ["Le travail reprendra dès que vous aurez répondu à la question posée dans ce fil."];
  if (waiting) return [waiting];
  const lines = [task ? `${task} · depuis ${elapsedText(Date.now() - since)}` : "Préparation de la demande…"];
  if (provider) {
    const silent = Date.now() - (lastAt ?? startedAt ?? Date.now());
    lines.push(!lastAt ? `${provider} est lancé, aucune réponse reçue depuis ${elapsedText(silent)}.`
      : silent >= 30_000 ? `Rien reçu de ${provider} depuis ${elapsedText(silent)}. Un modèle peut réfléchir longtemps sans rien envoyer.`
        : `${action ? `${action} · ` : ""}dernier signe de ${provider} il y a ${elapsedText(silent)}`);
  }
  return lines;
}

function progressLine({ kind, text, time }) {
  const line = node("li");
  if (time) line.append(node("time", time));
  line.append(node("span", text));
  line.dataset.kind = kind;
  return line;
}

/** Liste défilante qui suit les nouvelles lignes, sauf si l'on est remonté pour lire. */
function scrollingLog(label) {
  const list = node("ol", undefined, "console-output");
  list.setAttribute("aria-label", label);
  list.tabIndex = 0;
  let top = 0;
  let pinned = true;
  list.onscroll = () => {
    top = list.scrollTop;
    pinned = list.scrollHeight - top - list.clientHeight < 30;
  };
  const restore = () => { list.scrollTop = pinned ? list.scrollHeight : top; };
  return { list, restore, fill(entries) {
    list.replaceChildren(...entries.map((entry) => {
      const line = node("li", consoleLine(entry));
      line.dataset.kind = entry.kind;
      return line;
    }));
    restore();
  } };
}

function agentConsole(turn, provider) {
  const box = node("details", undefined, "agent-console");
  box.open = true;
  box.dataset.provider = provider;
  const state = node("small");
  const title = node("summary", provider);
  title.append(state);
  const output = scrollingLog(`Console ${provider}`);
  output.list.dataset.empty = `Aucun appel à ${provider} pour cette demande.`;
  const debugBox = node("details", undefined, "agent-debug");
  const debug = scrollingLog(`Debug ${provider}`);
  debug.list.dataset.empty = "Aucun événement technique.";
  debugBox.append(node("summary", "Debug"), debug.list);
  box.append(title, output.list, debugBox);
  const own = (entries) => (entries ?? []).filter((entry) => entry.provider === provider);
  const update = () => {
    output.fill(own(turn.consoleEntries).slice(-80));
    if (debugBox.open) debug.fill(own(turn.debugEntries));
    const active = turn.state === "running" && liveStates.get(turn)?.provider === provider;
    state.textContent = active ? " · en activité" : "";
    box.toggleAttribute("data-active", active);
  };
  debugBox.ontoggle = update;
  return { box, update, restore() { output.restore(); debug.restore(); } };
}

const progressViews = new WeakMap();
/** Suivi de l'exécution : étapes, activité du moment et consoles des agents. Le bloc est réutilisé : sa lecture n'est pas interrompue. */
function createProgressView(turn) {
  const block = node("details", undefined, "progress");
  const summary = node("summary");
  summary.onclick = () => { turn.progressOpen = !block.open; };
  const spinner = node("span", undefined, "spinner");
  spinner.setAttribute("aria-hidden", "true");
  const title = node("span");
  summary.append(spinner, title);
  const steps = node("ol", undefined, "progress-steps");
  steps.setAttribute("role", "log");
  const now = node("div", undefined, "progress-now");
  const consoles = ["Codex", "Claude"].map((provider) => agentConsole(turn, provider));
  const group = node("section", undefined, "agent-consoles");
  group.setAttribute("aria-label", "Consoles des agents");
  group.append(...consoles.map(({ box }) => box));
  block.append(summary, steps, now, group, textButton("Copier le diagnostic", () => copyDiagnostic(turn), "link-button"));
  const tick = () => {
    const running = turn.state === "running";
    title.textContent = progressTitle(turn);
    spinner.hidden = !running || liveStates.get(turn)?.waiting === "answer";
    now.hidden = !running;
    if (running) now.replaceChildren(...liveLines(turn).map((text) => node("p", text)));
  };
  return { block, tick, restore() { for (const item of consoles) item.restore(); }, update() {
    const running = turn.state === "running";
    block.open = turn.progressOpen ?? (running || !turn.result);
    block.toggleAttribute("data-live", running);
    steps.append(...(turn.progress ?? []).slice(steps.children.length).map(progressLine));
    for (const item of consoles) item.update();
    tick();
  } };
}

const statusViews = new WeakMap();
/** Point d'étape toujours visible : tâche en cours, avancement, reste à faire et, à la fin, raison de l'arrêt. */
function createStatusView(turn) {
  const block = node("section", undefined, "run-status");
  block.setAttribute("aria-label", "Avancement de la demande");
  const title = node("h3");
  const now = node("div", undefined, "run-status-now");
  const reason = node("p", undefined, "run-status-reason");
  const count = node("p", undefined, "run-status-count");
  const bar = node("progress");
  bar.setAttribute("aria-label", "Éléments terminés");
  const lists = node("div", undefined, "run-status-lists");
  block.append(title, reason, now, count, bar, lists);
  const tick = () => {
    now.hidden = turn.state !== "running";
    if (!now.hidden) now.replaceChildren(...liveLines(turn).map((text) => node("p", text)));
  };
  return { block, tick, update() {
    const status = runStatus(turn);
    const running = turn.state === "running";
    const waiting = running && liveStates.get(turn)?.waiting === "answer";
    block.dataset.kind = running ? waiting ? "waiting" : "running" : status.kind;
    title.textContent = running ? waiting ? "Votre réponse est attendue" : "L’équipe travaille"
      : { done: "Terminé", "manual-checks": "Travail terminé, à vous de contrôler", stopped: "Arrêté avant la fin" }[status.kind];
    reason.hidden = running;
    reason.textContent = running ? "" : status.reason;
    const { calls, maxCalls, correctionCycles } = (running && turn.team?.budget) || {};
    count.textContent = [
      status.total ? `${status.done} élément${status.done > 1 ? "s" : ""} terminé${status.done > 1 ? "s" : ""} sur ${status.total}` : running ? "La liste des éléments à faire s’affichera après l’analyse." : "",
      calls ? `appel ${calls} sur ${maxCalls} au plus` : "", correctionCycles ? `correction n° ${correctionCycles}` : "",
    ].filter(Boolean).join(" · ");
    bar.hidden = !status.total;
    bar.max = status.total || 1;
    bar.value = status.done;
    const section = (name, items, detail) => items.length ? [node("h4", `${name} (${items.length})`), (() => {
      const list = node("ul");
      list.append(...items.map((item) => {
        const line = node("li");
        line.dataset.status = item.status;
        line.append(node("strong", item.manualCheck ? "À contrôler" : itemStatuses[item.status]), ` · ${item.text}`);
        const text = detail(item);
        if (text) line.append(node("small", text));
        return line;
      }));
      return list;
    })()] : [];
    const next = running ? (turn.team?.missions ?? []).filter(({ status }) => status === "pending") : [];
    lists.replaceChildren(
      ...section("Reste à faire", status.remaining, ({ note, evidence }) => note || evidence),
      ...section("À contrôler par vous", status.manual, ({ manualCheck }) => manualCheck),
      ...(next.length ? [node("p", `Étapes suivantes : ${next.map(({ title, agent }) => `${title} (${agent.name})`).join(", puis ")}.`, "muted")] : []));
    tick();
  } };
}
function statusBlock(turn) {
  if (!statusViews.has(turn)) statusViews.set(turn, createStatusView(turn));
  const view = statusViews.get(turn);
  view.update();
  return view.block;
}

const hasProgress = (turn) => Boolean(turn.state === "running" || turn.progress?.length || turn.consoleEntries?.length || turn.debugEntries?.length);

function progressBlock(turn) {
  if (!progressViews.has(turn)) progressViews.set(turn, createProgressView(turn));
  const view = progressViews.get(turn);
  view.update();
  return view.block;
}

function updateProgress(turn) {
  const view = progressViews.get(turn);
  if (!view?.block.isConnected) return;
  const follow = nearBottom();
  view.update();
  if (follow) scrollToBottom();
}

setInterval(() => {
  const turn = activeThread?.turns.at(-1);
  if (turn?.state === "running") { progressViews.get(turn)?.tick(); statusViews.get(turn)?.tick(); }
}, 1000);

function nearBottom() {
  const scroll = byId("chat-scroll");
  return scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 120;
}

function scrollToBottom() { byId("chat-scroll").scrollTop = byId("chat-scroll").scrollHeight; }

/** Amène à l'écran la raison de l'arrêt, suivie de la réponse finale : sa fin seule ne dirait pas que le travail est terminé. */
function showFinal() {
  const answer = [...byId("messages").querySelectorAll(".run-status, .message.final")].findLast((block) => block.matches(".run-status") || !byId("messages").querySelector(".run-status"));
  answer?.scrollIntoView({ block: "start" });
}

function addProgress(turn, { kind, text, provider }) {
  turn.progress ??= [];
  if (turn.progress.length >= progressLimit) return;
  turn.progress.push({ kind, text, provider, time: new Date().toLocaleTimeString() });
  if (kind === "step") startTask(turn, text.split(/\.(?:\s|$)/)[0]);
  // Un ajout ciblé préserve la lecture en cours et une réponse en cours de saisie.
  updateProgress(turn);
}

function render() {
  const messages = byId("messages");
  const follow = nearBottom();
  const focused = document.activeElement;
  messages.replaceChildren();
  const turns = activeThread?.turns ?? [];
  const home = !activeThread && activeSpace;
  byId("welcome").hidden = turns.length > 0 || Boolean(home);
  byId("space-home").hidden = !home;
  byId("space-defaults").hidden = !home;
  if (home) renderSpaceHome(home);
  for (const turn of turns) {
    const user = node("article", undefined, "message user");
    user.append(node("span", turn.target ? `Vous → ${turn.target}` : "Vous", "message-label"), ...(turn.guided ? guidedMessage(turn) : [node("p", turn.message)]));
    messages.append(user, ...(turn.mode === "team" ? teamTurn(turn) : pastTurn(turn)));
  }
  historyList();
  syncControls();
  saveConversationsNow();
  for (const turn of turns) progressViews.get(turn)?.restore();
  if (follow) scrollToBottom();
  // Une réponse en cours de saisie garde le curseur quand le fil est mis à jour.
  if (focused !== document.activeElement && messages.contains(focused)) focused.focus({ preventScroll: true });
}

/** Un tour d'un ancien mode : dialogue, critique et révision ou Produit autonome. */
function pastTurn(turn) {
  const parts = [];
  if (hasProgress(turn)) parts.push(progressBlock(turn));
  if (turn.agents) parts.push(agentsBlock(turn));
  for (const exchange of turn.exchanges ?? []) {
    const bubble = node("article", undefined, `message agent ${exchange.provider === "Claude" ? "claude" : "codex"}`);
    bubble.append(node("span", `${exchange.provider} · ${exchange.role} · ${exchange.isFinal ? "Synthèse" : `Tour ${exchange.round}`}`, "message-label"), node("p", exchange.text));
    parts.push(bubble);
  }
  parts.push(...clarificationCards(turn));
  const { result } = turn;
  if (result) {
    const status = { complete: "Critères satisfaits", "no-progress": "Arrêt faute de progrès", "limit-reached": "Plafond atteint" }[result.status];
    const answer = node("article", undefined, "message assistant final");
    answer.append(node("span", status ? `Orcheflow · ${status}` : "Orcheflow", "message-label"), node("p", result.final ?? result.summary));
    const details = turn.mode === "autonomous"
      ? [["Cadrage, critères et hypothèses", result.brief], ["Revue du produit", result.review], ["Vérifications", result.checks]]
      : [["Proposition initiale", result.initial], ["Évaluation critique", result.review], ["Critères", result.criteria]];
    for (const [label, value] of details) {
      if (!value || value.length === 0) continue;
      const detail = node("details");
      detail.append(node("summary", label), typeof value === "string" ? node("div", value) : node("pre", JSON.stringify(value, null, 2)));
      answer.append(detail);
    }
    if (turn.fileReferences?.length) answer.append(node("p", `Fichiers créés ou modifiés : ${turn.fileReferences.join(", ")}`, "muted"));
    for (const limitation of result.limitations ?? []) answer.append(node("p", limitation, "muted"));
    const calls = result.totalCalls ?? result.calls ?? turn.report?.totalAttempts;
    if (calls) answer.append(node("p", `${calls} appel(s)`, "muted"));
    parts.push(answer);
  }
  if (turn.error) parts.push(node("p", turn.error, "notice failure"));
  return parts;
}

function clarificationCards(turn) {
  return (turn.clarifications ?? []).map((clarification) => {
    const card = node("section", undefined, "clarification-history");
    // Le formulaire rappelle déjà l'agent et la question.
    if (!clarification.answerText && turn.question?.id === clarification.id && !turn.questionAnswered && !turn.error && !turn.result) card.append(questionForm(turn));
    else {
      card.append(node("strong", `Question posée par ${clarification.agentName ?? clarification.provider} · ${clarification.role}`), node("p", clarification.text));
      if (clarification.answerText) card.append(node("p", clarification.answerText, "muted"));
    }
    return card;
  });
}

const itemTypes = {
  objective: "Objectif", question: "Question", feature: "Exigence", quality: "Qualité", constraint: "Contrainte", prohibition: "Interdiction", condition: "Condition",
  expectation: "Attente", preference: "Préférence", deliverable: "Livrable", acceptance: "Critère d’acceptation", explanation: "Explication", decision: "Validation",
};
const itemStatuses = {
  todo: "À traiter", "in-progress": "En cours", answered: "Répondu", met: "Satisfait", partial: "Partiellement satisfait", unmet: "Non satisfait", blocked: "Bloqué", "not-applicable": "Non applicable",
};
const missionStatuses = { pending: "En attente", started: "En cours", done: "Terminée", failed: "Échec", skipped: "Non réalisée", "not-applicable": "Sans objet", interrupted: "Interrompue" };

const stageLabels = { proposed: "Proposé", implemented: "Implémenté", verified: "Vérifié", blocked: "Bloqué" };
const deliveryLabels = { none: "Aucun fichier créé", incomplete: "Réalisation inachevée", implemented: "Produit créé, non vérifié par une exécution", verified: "Produit livré, vérifications réussies" };
const proposalLabels = { incomplete: "Proposition inachevée", implemented: "Proposition prête, non vérifiée par une exécution", verified: "Proposition prête, vérifications réussies" };
const checkNames = { install: "npm install", start: "Démarrage", reproduction: "Test de reproduction" };
const checkName = (script) => checkNames[script] ?? `npm run ${script}`;
const checkLabels = { passed: "réussite", failed: "échec", "timed-out": "délai dépassé", cancelled: "annulé", inconclusive: "non concluant" };

function coverageBlock(turn) {
  const { items, agents } = turn.team;
  const block = node("details", undefined, "coverage");
  const handled = items.filter(({ status }) => ["answered", "met", "not-applicable"].includes(status)).length;
  const list = node("ul");
  list.append(...items.map((item) => {
    const line = node("li");
    line.dataset.status = item.status;
    line.append(node("strong", item.manualCheck ? "À contrôler par vous" : item.stage && item.status !== "partial" ? stageLabels[item.stage] : itemStatuses[item.status]), ` · ${itemTypes[item.type]}${item.required ? "" : " facultative"} · ${item.text}`);
    const who = agents[item.agentId];
    const detail = [item.evidence, item.manualCheck, item.note, who && (item.verified ? `Contrôlé par ${who}.` : `Selon ${who}.`)].filter(Boolean).join(" ");
    if (detail) line.append(node("small", detail));
    return line;
  }));
  block.append(node("summary", `Détail des éléments · ${handled} terminé(s) sur ${items.length}`), list);
  return block;
}

/** Contenu des diffs, relu auprès du serveur : l'historique n'en garde que le résumé et les décisions. */
const proposalViews = new Map();
const proposalNotices = new Map();
const closedFiles = new Set();
const fileStates = { added: "ajouté", modified: "modifié", deleted: "supprimé" };
const decisionLabels = { pending: "à décider", applied: "appliqué", conflict: "conflit, votre version est conservée", refused: "refusé" };
function keepDecisions(turn, proposal) {
  proposalViews.set(proposal.id, { files: proposal.files });
  Object.assign(turn.result.proposal, { refused: proposal.refused, files: proposal.files.map(({ diff: _, ...file }) => file) });
}
async function loadProposal(turn) {
  const { id } = turn.result.proposal;
  if (proposalViews.has(id)) return;
  proposalViews.set(id, { loading: true });
  try {
    const response = await fetch(`/api/proposal?id=${encodeURIComponent(id)}`);
    const data = await response.json();
    if (!response.ok) proposalViews.set(id, { missing: data.message });
    else { keepDecisions(turn, data); saveConversationsNow(); }
  } catch { proposalViews.set(id, { missing: "Le serveur Orcheflow ne répond pas. Rechargez la page pour relire le diff." }); }
  render();
}
/** Applique les fichiers un à un. Un conflit n'empêche pas les suivants : chacun est vérifié séparément. */
async function decide(turn, action, paths = []) {
  const { id } = turn.result.proposal;
  const view = proposalViews.get(id);
  if (view.busy) return;
  view.busy = true;
  proposalNotices.delete(id);
  render();
  const notices = [];
  for (const body of action === "apply" ? paths.map((path) => ({ id, path })) : [{ id }]) {
    try {
      const response = await fetch(`/api/proposal/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json();
      if (data.proposal) keepDecisions(turn, data.proposal);
      if (!response.ok) notices.push(data.message);
    } catch { notices.push("Le serveur Orcheflow ne répond pas : rien ne confirme cette action. Vérifiez votre dossier avant de recommencer."); break; }
  }
  const latest = proposalViews.get(id);
  delete latest.busy;
  if (notices.length) proposalNotices.set(id, notices);
  saveConversationsNow();
  render();
  refreshFiles();
}
function diffLines(diff) {
  const pre = node("pre", undefined, "diff");
  for (const line of diff.replace(/\n$/, "").split("\n")) {
    const row = node("span", line || " ");
    const kind = { "+": "add", "-": "remove", "@": "hunk", "\\": "hunk" }[line[0]];
    if (kind) row.dataset.kind = kind;
    pre.append(row);
  }
  return pre;
}
function checkLine(label, { status, output }, expected) {
  const row = node("details");
  row.dataset.status = expected ? "expected" : status;
  row.append(node("summary", `${label} · ${expected ? "échec attendu" : checkLabels[status]}`), node("pre", output || "Aucune sortie."));
  return row;
}
/** Résultats d'exécution, dont le même test avant et après la correction. */
function checkList({ checks, reproduction }) {
  const list = node("div", undefined, "check-list");
  if (reproduction) {
    list.append(checkLine("Avant la correction", reproduction.before, reproduction.reproduced));
    if (reproduction.problem) list.append(node("p", reproduction.problem, "muted"));
    if (reproduction.after) list.append(checkLine("Après la correction", reproduction.after));
    if (reproduction.command) list.append(node("p", `Même commande : ${reproduction.command}`, "muted"));
  }
  list.append(...checks.filter(({ script }) => !(script === "reproduction" && reproduction)).map((check) => checkLine(checkName(check.script), check)));
  if (!list.childElementCount) list.append(node("p", "Aucune vérification n’a été exécutée.", "muted"));
  return list;
}
function proposalBlock(turn) {
  const { proposal } = turn.result;
  const view = proposalViews.get(proposal.id);
  // Une reprise remplace la proposition : seule la plus récente se décide.
  const replaced = (activeThread?.turns ?? []).slice(activeThread?.turns.indexOf(turn) + 1).some((next) => next.team?.proposalId === proposal.id);
  if (!view && !replaced) void loadProposal(turn);
  const open = Boolean(view?.files) && !replaced && !proposal.refused;
  const locked = Boolean(activeRequest) || Boolean(view?.busy) || turn.state === "running";
  const undecided = proposal.files.filter(({ decision }) => decision !== "applied" && decision !== "refused");
  const block = node("section", undefined, "proposal");
  const sum = (key) => proposal.files.reduce((total, file) => total + file[key], 0);
  block.append(node("h3", `Changements proposés · ${proposal.files.length} fichier(s) · +${sum("additions")} −${sum("deletions")}`));
  const checks = node("aside");
  checks.append(node("h4", "Vérifications"), checkList(turn.result));
  const files = node("div", undefined, "proposal-files");
  files.append(...proposal.files.map((file) => {
    const full = replaced ? undefined : view?.files?.find(({ path }) => path === file.path);
    const row = node("article", undefined, "proposal-file");
    row.dataset.decision = file.decision;
    const detail = node("details");
    const key = `${proposal.id}:${file.path}`;
    detail.open = !closedFiles.has(key);
    detail.ontoggle = () => { if (detail.open) closedFiles.delete(key); else closedFiles.add(key); };
    const title = node("summary");
    title.append(node("strong", file.path), node("small", `${fileStates[file.status]} · +${file.additions} −${file.deletions} · ${decisionLabels[file.decision]}`));
    detail.append(title, file.binary ? node("p", "Fichier binaire : son contenu ne peut pas être affiché.", "muted") : full?.diff ? diffLines(full.diff) : node("p", view?.loading || !view ? "Chargement du diff…" : full ? "Aucune ligne à afficher." : "Diff non disponible.", "muted"));
    if (file.truncated) detail.append(node("p", "Diff tronqué : le fichier contient d’autres changements.", "muted"));
    row.append(detail);
    if (open && file.decision !== "applied") {
      const apply = textButton(file.decision === "conflict" ? "Vérifier à nouveau" : "Appliquer ce fichier", () => decide(turn, "apply", [file.path]));
      apply.setAttribute("aria-label", `${apply.textContent} : ${file.path}`);
      apply.disabled = locked;
      row.append(apply);
    }
    return row;
  }));
  const columns = node("div", undefined, "proposal-columns");
  columns.append(files, checks);
  block.append(columns);
  const notices = [...(proposalNotices.get(proposal.id) ?? []), ...(view?.missing && undecided.length && !proposal.refused ? [view.missing] : [])];
  if (notices.length) { const area = node("div"); area.setAttribute("role", "alert"); area.append(...notices.map((text) => node("p", text, "notice"))); block.append(area); }
  const applied = proposal.files.filter(({ decision }) => decision === "applied").length;
  if (replaced) block.append(node("p", "Cette proposition a été remplacée par la reprise du travail.", "muted"));
  else if (proposal.refused) block.append(node("p", applied ? "Le reste de la proposition est refusé : ces fichiers n’ont pas été modifiés dans votre dossier." : "Proposition refusée. Votre dossier n’a pas été modifié.", "muted"));
  else if (!undecided.length) block.append(node("p", "Tous les changements sont appliqués dans votre dossier.", "muted"));
  else if (open) {
    const actions = node("div", undefined, "proposal-actions");
    const all = textButton(applied ? "Appliquer le reste" : "Tout appliquer", () => decide(turn, "apply", undecided.map(({ path }) => path)), "primary");
    const refuse = textButton(applied ? "Refuser le reste" : "Refuser la proposition", () => decide(turn, "refuse"));
    all.disabled = refuse.disabled = locked;
    actions.append(all, refuse);
    block.append(actions, node("p", "Les vérifications portent sur l’ensemble des changements. Si vous n’en appliquez qu’une partie, relancez vos tests.", "muted"));
  }
  return block;
}

/** Une demande confiée à l'équipe : avancement, questions, réponse consolidée, puis le détail replié. */
function teamTurn(turn) {
  const running = turn.state === "running";
  const parts = [];
  if (hasProgress(turn)) parts.push(progressBlock(turn));
  if (!running && turn.agents) parts.push(agentsBlock(turn));
  parts.push(...clarificationCards(turn));
  const produced = (turn.team?.missions ?? []).filter(({ text }) => text);
  if (produced.length) {
    const block = node("details", undefined, "productions");
    block.open = !turn.result && !running;
    block.append(node("summary", `Productions des agents · ${produced.length}`), ...produced.map(({ agent, title, text }) => {
      const bubble = node("article", undefined, "message agent");
      bubble.style.setProperty("border-left-color", turn.team.colors?.[agent.id] ?? "");
      bubble.append(node("span", [agent.name, agent.team, agent.role, agent.provider, title].filter(Boolean).join(" · "), "message-label"), markdownView(text));
      return bubble;
    }));
    parts.push(block);
  }
  // L'état et la raison d'un arrêt précèdent la réponse. Pendant le travail, ils restent en bas du fil.
  parts.push(statusBlock(turn));
  if (turn.team?.items.length) parts.push(coverageBlock(turn));
  if (turn.result) {
    const answer = node("article", undefined, "message assistant final");
    answer.append(node("span", `Orcheflow · ${(turn.result.proposal && proposalLabels[turn.result.delivery]) ?? deliveryLabels[turn.result.delivery] ?? (turn.result.status === "partial" ? "Demande partiellement satisfaite" : "Demande traitée")}`, "message-label"), markdownView(turn.result.final));
    const { proposal } = turn.result;
    if (!proposal && turn.result.reproduction) {
      const proof = node("details");
      proof.append(node("summary", "Vérifications"), checkList(turn.result));
      answer.append(proof);
    } else if (!proposal && turn.result.checks.length) {
      const checks = node("details");
      checks.append(node("summary", `Vérifications du projet · ${turn.result.checks.length}`), ...turn.result.checks.map(({ script, status, output }) => {
        const line = node("div"); line.append(node("strong", `${checkName(script)} · ${checkLabels[status]}`), node("pre", output)); return line;
      }));
      answer.append(checks);
    }
    const files = turn.result.changedFiles.length ? turn.result.changedFiles : turn.fileReferences ?? [];
    if (files.length && !proposal) answer.append(node("p", `Fichiers créés ou modifiés : ${files.join(", ")}`, "muted"));
    if (turn.team?.canWrite === false) answer.append(node("p", "Lecture seule : l’équipe n’était pas autorisée à modifier les fichiers.", "muted"));
    answer.append(node("p", `${turn.result.calls} appel(s)${turn.result.correctionCycles ? ` · ${turn.result.correctionCycles} reprise(s)` : ""}`, "muted"));
    parts.push(answer);
    if (proposal) parts.push(proposalBlock(turn));
  }
  if (turn.remote) parts.push(node("p", "Cette session est en cours dans une autre fenêtre. Son état se met à jour ici, et le projet est réservé jusqu’à la fin.", "muted"));
  if (turn === activeThread?.turns.at(-1) && canResume(turn) && supportsPermissions) {
    const again = textButton("Reprendre le travail", (event) => submit(event, turn), "resume");
    const team = teamSpace();
    again.disabled = Boolean(activeRequest) || Boolean(team && !participantsOf(library, team, activeThread).length);
    parts.push(again);
  }
  return parts;
}

function showMissions(turn) {
  byId("activity").replaceChildren(...(turn?.team?.missions ?? []).map(({ agent, title, status }) => {
    const row = node("li", [agent.name, agent.team, title, missionStatuses[status]].filter(Boolean).join(" · "));
    const mark = { started: "active", done: "done", failed: "failed" }[status];
    if (mark) row.dataset.status = mark;
    return row;
  }));
}

function receiveTeam(record, turn) {
  turn.team ??= { items: [], missions: [], agents: {}, colors: {} };
  const { team } = turn;
  if (record.agent) team.agents[record.agent.id] = record.agent.name;
  if (record.items) team.items = record.items;
  if (record.requestKind) team.requestKind = record.requestKind;
  if (record.type === "team.budget") team.budget = { calls: record.calls, maxCalls: record.maxCalls, correctionCycles: record.correctionCycles };
  if (record.changedFiles) team.changedFiles = record.changedFiles;
  if (record.type === "team.workspace") team.proposalId = record.proposalId;
  if (record.type === "team.explore") startTask(turn, `${agentLabel(record.agent)} cherche dans le projet`);
  if (record.type === "team.analysis") startTask(turn, `${agentLabel(record.agent)} analyse la demande`);
  if (record.type === "team.synthesis") startTask(turn, `${agentLabel(record.agent)} rédige la réponse finale`);
  if (record.type === "team.mission") startTask(turn, record.status === "started" ? `${agentLabel(record.agent)} · ${record.title}` : "Orcheflow prépare l’étape suivante");
  if (record.type === "team.explore") byId("activity-summary").textContent = `${record.agent.name} cherche dans le projet…`;
  if (record.permissions) team.canWrite = record.permissions.write;
  if (record.type === "team.analysis") byId("activity-summary").textContent = `${record.agent.name} analyse la demande…`;
  if (record.type === "team.plan") {
    team.missions = record.missions.map((mission) => ({ ...mission, status: "pending" }));
    for (const { agent } of record.missions) team.agents[agent.id] = agent.name;
  }
  if (record.type === "team.mission") {
    const { type: _type, ...values } = record;
    const mission = team.missions.find(({ id }) => id === record.id);
    if (mission) Object.assign(mission, values); else team.missions.push(values);
    const { agent, title, status } = record;
    logAgent(agent.provider, `${agent.name} · ${title} · ${missionStatuses[status]}${record.errorCode ? ` (${record.errorCode})` : ""}`, status === "failed" ? "error" : "info", turn);
    byId("activity-summary").textContent = `${agent.name} · ${missionStatuses[status]}`;
  }
  if (record.type === "team.synthesis") byId("activity-summary").textContent = `${record.agent.name} rédige la réponse finale…`;
  if (record.type === "team.agent-failed") logAgent(record.agent.provider, `${record.agent.name} · ${record.errorCode}`, "error", turn);
  showMissions(turn);
  render();
}

const questionForms = new Map();
/** Le même formulaire est réutilisé à chaque affichage : la saisie n'est pas perdue quand une autre mission avance. */
function questionForm(turn) {
  const { id } = turn.question;
  if (!questionForms.has(id)) questionForms.set(id, createQuestionForm(turn));
  return questionForms.get(id);
}

function createQuestionForm(turn) {
  const form = node("form", undefined, "clarification");
  form.append(node("strong", `Question posée par ${turn.question.agentName ?? turn.question.provider} · ${turn.question.role}`));
  if (turn.question.context) form.append(node("p", turn.question.context, "muted"));
  form.append(node("p", turn.question.text));
  if (turn.question.kind === "free") {
    const field = node("textarea"); field.name = "free"; field.maxLength = 1200; field.required = true;
    form.append(field);
  } else {
    for (const [index, option] of turn.question.options.entries()) {
      const label = node("label");
      const field = node("input"); field.type = turn.question.kind === "single" ? "radio" : "checkbox";
      field.name = "choice"; field.value = option; field.required = turn.question.kind === "single" && index === 0;
      const words = node("span", option);
      if (turn.question.consequences?.[index]) words.append(node("small", turn.question.consequences[index]));
      label.append(field, words); form.append(label);
    }
    if (turn.question.allowOther) {
      const label = node("label");
      if (turn.question.kind === "single") {
        const choice = node("input"); choice.type = "radio"; choice.name = "choice"; choice.value = "__other__";
        label.append(choice);
      }
      label.append(document.createTextNode("Autre "));
      const field = node("input"); field.type = "text"; field.name = "other"; field.maxLength = 1200;
      label.append(field); form.append(label);
    }
  }
  const submit = node("button", "Répondre"); submit.type = "submit"; form.append(submit);
  form.onsubmit = async (event) => {
    event.preventDefault();
    const values = turn.question.kind === "free"
      ? [String(new FormData(form).get("free") ?? "")]
      : [...form.querySelectorAll('input[name="choice"]:checked')].map((field) => field.value);
    const other = String(new FormData(form).get("other") ?? "").trim();
    submit.disabled = true;
    try {
      const response = await fetch("/api/answer", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ questionId: turn.question.id, answer: { values, ...(other ? { other } : {}) } }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message);
      turn.questionAnswered = true;
      turn.questionAnswerText = `Votre réponse : ${[...values.filter((value) => value !== "__other__"), ...(other ? [other] : [])].join(", ")}`;
      const clarification = turn.clarifications?.find((item) => item.id === turn.question.id);
      if (clarification) clarification.answerText = turn.questionAnswerText;
      render();
    } catch (error) { setNotice(error.message); submit.disabled = false; }
  };
  return form;
}

function selectProject() {
  if (!activeThread) { startConversation(selectedProject()); return; }
  const project = selectedProject();
  if (project?.root) {
    activeThread.project = project;
    activeThread.workspaceMissing = false;
    touchConversation(activeThread);
  }
  activateConversation(activeThread);
}

function newId() { return crypto.randomUUID(); }

function startConversation(project = selectedProject(), space) {
  if (!project?.root) { setNotice("Choisissez un dossier avant de créer une conversation."); return; }
  const now = new Date().toISOString();
  const thread = { id: newId(), title: "Nouvelle conversation", createdAt: now, updatedAt: now, project: { ...project, path: "" }, settings: {}, turns: [], state: "idle", ...(space ? { spaceId: space.id, workspaceMissing: space.folderMissing } : {}) };
  conversations.unshift(thread);
  activateConversation(thread);
  saveConversationsNow();
}

async function getJson(path) {
  const response = await fetch(path);
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.message), { status: response.status });
  return data;
}

/** Sessions dont l'arrêt vient d'être demandé ici : le serveur l'enregistre un instant plus tard. */
const stoppingSessions = new Set();
let sessionTimer;
/** Relit l'état enregistré par Orcheflow : un terminal a pu reprendre le travail ou appliquer un fichier. Aucun modèle n'est appelé. */
async function syncSessions(thread = activeThread) {
  clearTimeout(sessionTimer);
  if (!supportsSessions || activeRequest) return;
  let changed = false;
  let waiting = false;
  for (const [id, turn] of sessionTurns(thread)) {
    let session;
    // Une proposition antérieure aux sessions n'est pas enregistrée : son tour reste tel quel.
    try { session = await getJson(`/api/session?id=${encodeURIComponent(id)}`); } catch { continue; }
    if (activeRequest) return;
    const running = session.state === "running";
    waiting ||= running;
    if (running && stoppingSessions.has(id)) continue;
    stoppingSessions.delete(id);
    const before = JSON.stringify(turn);
    applySession(turn, session);
    if (running) turn.remote = true; else delete turn.remote;
    if (JSON.stringify(turn) === before) continue;
    if (!proposalViews.get(id)?.busy) proposalViews.delete(id);
    changed = true;
  }
  try { storedSessions = (await getJson("/api/sessions")).sessions; } catch { /* La liste précédente reste affichée. */ }
  if (changed) saveConversationsNow();
  if (changed && thread === activeThread) { render(); showMissions(thread.turns.at(-1)); } else { historyList(); syncControls(); }
  if (waiting && thread === activeThread) sessionTimer = setTimeout(() => syncSessions(), 2000);
}

/** Les permissions enregistrées par Orcheflow l'emportent. Celles d'un navigateur plus ancien y sont copiées une fois. */
async function syncPermissions(space) {
  if (!supportsSessions || !space?.folder?.id || space.folderMissing || activeRequest) return;
  const { id, root } = space.folder;
  try {
    let { permissions } = await getJson(`/api/permissions?projectId=${encodeURIComponent(id)}`);
    const local = permissionsFor(space, root);
    if (!permissions && local.write) ({ permissions } = await apiPost("/api/permissions", { projectId: id, permissions: local }));
    if (!permissions || space.folder.root !== root || permissionKeys.every((key) => permissions[key] === local[key])) return;
    space.permissions = { root, ...permissions };
    saveSpacesNow();
    if (space === currentSpace()) refreshAgents();
  } catch { /* Le serveur refait ce contrôle avant toute écriture. */ }
}

/** Associe à un nouveau projet l'équipe choisie dans la configuration. */
function giveFirstTeam(space, teamId = library?.newProjectTeamId) {
  space.teamIds = [];
  if (teamById(teamId)) associateTeam(space, teamId);
}

/** Crée le projet d'un dossier. Renvoie undefined si l'enregistrement échoue. */
function addSpace(folder, teamId) {
  const now = new Date().toISOString();
  const space = { id: newId(), createdAt: now, updatedAt: now, name: folder.name, description: "", icon: "📁", color: "#7fb069", instructions: "", memory: memoryTemplate, references: [], archived: false, folder, folderMissing: false, settings: {} };
  giveFirstTeam(space, teamId);
  spaces.push(space);
  if (saveSpacesNow()) return space;
  spaces.pop();
  return undefined;
}

/** Ouvre une session enregistrée comme une conversation de ce navigateur. */
async function openSession({ id }) {
  if (activeRequest) return;
  try {
    const session = await getJson(`/api/session?id=${encodeURIComponent(id)}`);
    const { root } = session.project;
    const folder = await restoreFolder(root);
    const now = new Date().toISOString();
    let space = folderSpace(root);
    let created = false;
    if (!space && supportsTeams) {
      // Sans projet, il n'y aurait pas d'équipe pour reprendre le travail.
      space = addSpace(folder);
      if (!space) return;
      created = true;
    }
    const turn = applySession({ spaceId: space?.id }, session);
    if (session.state === "running") turn.remote = true;
    const thread = { id: newId(), title: titleFromMessage(session.message), createdAt: session.createdAt, updatedAt: now, state: "idle", settings: {}, turns: [turn],
      project: { ...folder, path: session.folder.slice(root.length).replace(/^[\\/]+/, "") }, ...(space ? { spaceId: space.id } : {}) };
    conversations.unshift(thread);
    activateConversation(thread);
    if (space) void syncPermissions(space);
    if (created) setNotice(`Projet « ${space.name} » créé pour le dossier de cette session.`);
  } catch (error) { setNotice(error.message || "Cette session n’a pas pu être ouverte."); }
}

function refreshFromServer() {
  if (document.visibilityState === "hidden") return;
  void syncSessions();
  void syncPermissions(currentSpace());
}
window.addEventListener("focus", refreshFromServer);
document.addEventListener("visibilitychange", refreshFromServer);

function activateConversation(thread) {
  activeThread = thread;
  activeSpace = undefined;
  if (!spaceOf(thread) && thread.project?.id && [...projectSelect.options].some((option) => option.value === thread.project.id)) projectSelect.value = thread.project.id;
  applySettings();
  input.value = "";
  // Une conversation commencée s'ouvre sur ses échanges ; son brouillon reste dans le mode guidé.
  showInputMode(!thread.turns.length && thread.promptDraft?.open);
  setNotice(!thread.workspaceMissing ? "" : `Le dossier sauvegardé n’est plus disponible : ${thread.project.root}. Choisissez-en un autre avec « Changer de dossier… ».`);
  refreshView();
  void syncSessions();
}

function refreshView() {
  renderWorkspace();
  render();
  scrollToBottom();
  resetActivity();
  refreshFiles();
}

function applySettings() {
  for (const [key, control] of Object.entries(settingControls)) control.value = resolveSetting(config, teamSpace()?.settings, activeThread?.settings, key) ?? builtinSettings[key];
  showTeam();
}

const joinPath = (folder) => [folder.root, folder.path].filter(Boolean).join(folder.root.includes("\\") ? "\\" : "/");

let spaceTab = "conversations";

function openSpace(space, tab = "conversations") {
  if (space !== activeSpace) homeChoice = {};
  activeThread = undefined;
  activeSpace = space;
  spaceTab = tab;
  applySettings();
  input.value = "";
  showInputMode(false);
  setNotice(space.archived ? "Ce projet est archivé. Restaurez-le pour lancer une exécution."
    : space.folderMissing ? `Le dossier du projet n’est plus disponible : ${space.folder.root}. Choisissez-en un autre avec « Changer de dossier… ».` : "");
  refreshView();
  byId("chat-scroll").scrollTop = 0;
}

function textButton(label, action, className) {
  const button = node("button", label, className); button.type = "button"; button.onclick = action;
  return button;
}

function homeSection(title, action, ...content) {
  const section = node("section", undefined, "home-section");
  const heading = node("div", undefined, "home-heading");
  heading.append(node("h2", title), ...(action ? [action] : []));
  section.append(heading, ...content);
  return section;
}

function renderSpaceHome(space) {
  const title = node("div", undefined, "home-title");
  const words = node("div");
  words.append(node("h1", space.name), ...(space.description ? [node("p", space.description, "muted")] : []));
  title.append(spaceIcon(space), words, ...(space.archived ? [textButton("Restaurer", () => archiveSpace(space, false))] : []));
  const threads = threadsOf(space).map((thread) => {
    const item = textButton(plainTitle(thread.title) || "Nouvelle conversation", () => activateConversation(thread), "home-item");
    item.append(node("small", new Date(thread.updatedAt).toLocaleString()));
    return item;
  });
  const picker = node("input"); picker.type = "file"; picker.multiple = true; picker.hidden = true;
  picker.accept = referenceExtensions.map((extension) => `.${extension}`).join(",");
  picker.onchange = () => addReferences(space, [...picker.files]);
  const files = space.references.map((file) => {
    const row = node("div", undefined, "home-file");
    const view = textButton(file.name, () => {
      byId("file-title").textContent = file.name;
      byId("file-content").textContent = file.text;
      byId("file-dialog").showModal();
    }, "home-item");
    view.append(node("small", `${file.text.length.toLocaleString("fr")} caractères`));
    const remove = textButton("✕", () => {
      if (!window.confirm(`Retirer « ${file.name} » du projet ? Le fichier d’origine n’est pas supprimé.`)) return;
      space.references = space.references.filter((item) => item !== file);
      saveSpacesNow(); render();
    }, "thread-action");
    remove.setAttribute("aria-label", `Retirer « ${file.name} »`);
    row.append(view, remove);
    return row;
  });
  const edit = (field) => textButton("Modifier", () => editSpace(space, field));
  const tabs = node("nav", undefined, "config-tabs space-tabs"); tabs.setAttribute("aria-label", "Rubriques du projet");
  const sections = {
    conversations: ["Conversations", () => [homeSection("Conversations", undefined, ...(threads.length ? threads : [node("p", "Écrivez votre demande ci-dessous pour démarrer la première conversation.", "muted")]))]],
    ...(supportsTeams ? { teams: ["Équipes", () => [teamsSection(space)]] } : {}),
    ...(supportsPermissions ? { permissions: ["Permissions", () => [permissionsSection(space)]] } : {}),
    instructions: ["Instructions", () => [homeSection("Instructions", edit("instructions"), node("p", space.instructions || "Aucune instruction pour l’instant.", space.instructions ? "home-text" : "muted"),
      node("p", "Transmises à tous les agents du projet, à chaque exécution.", "muted"))]],
    files: ["Fichiers", () => [homeSection("Fichiers de référence", space.archived ? undefined : textButton("Ajouter", () => picker.click()), picker,
      ...(files.length ? files : [node("p", "Aucun fichier. Ajoutez du Markdown, du texte, du JSON ou du code source.", "muted")]),
      node("p", "Une copie est conservée dans ce navigateur. Les agents voient tous les noms, mais reçoivent seulement le contenu des fichiers nommés ou proches de votre demande.", "muted"))]],
    memory: ["Mémoire", () => [homeSection("Mémoire partagée", edit("memory"), node("p", space.memory || "Mémoire vide.", "home-text"))]],
    settings: ["Paramètres", () => [homeSection("Paramètres", edit("name"), node("p", `Dossier de travail : ${space.folder.root}`, "home-text"),
      node("p", "Les limites par défaut du projet se règlent dans le panneau de droite. Le nom, le dossier, l’archivage et la suppression se trouvent dans Modifier.", "muted"))]],
  };
  if (!sections[spaceTab]) spaceTab = "conversations";
  tabs.append(...Object.entries(sections).map(([key, [label]]) => {
    const tab = textButton(label, () => { spaceTab = key; renderSpaceHome(space); syncControls(); byId("space-home").querySelector('[aria-current="true"]')?.focus(); });
    if (key === spaceTab) tab.setAttribute("aria-current", "true");
    return tab;
  }));
  const folder = node("div", undefined, "home-folder");
  folder.append(node("span", `Dossier de travail : ${space.folder.root}`), textButton("Changer de dossier…", changeFolder));
  byId("space-home").replaceChildren(title, folder, tabs, ...sections[spaceTab][1]());
}

/** Change les équipes associées aux projets. Rien ne change si l'enregistrement échoue. */
function changeSpaces(change) {
  const previous = spaces.map((space) => [space, space.teamIds, space.defaultTeamId]);
  change();
  if (saveSpacesNow()) return true;
  for (const [space, teamIds, defaultTeamId] of previous) Object.assign(space, { teamIds, defaultTeamId });
  configMessage("Enregistrement impossible : le stockage local est indisponible ou plein.");
  return false;
}

/** Modifie la bibliothèque d'équipes. L'ancienne revient si l'enregistrement échoue ; une exécution en cours garde sa propre copie. */
function changeLibrary(change) {
  const previous = library;
  library = structuredClone(library);
  change(library);
  if (saveLibraryNow()) { refreshAgents(); return true; }
  library = previous;
  return false;
}

function refreshAgents() { render(); showTeam(); syncControls(); }

const agentCount = (team) => { const active = team.agents.filter((agent) => agent.active).length; return `${active} agent(s) actif(s)${active < team.agents.length ? ` sur ${team.agents.length}` : ""}`; };
const spaceNames = (items) => items.map((space) => `« ${space.name} »`).join(", ");

/** Retire une équipe d'un projet, après confirmation des conséquences. */
function removeTeam(space, team) {
  const next = teamsOf(library, space).find((item) => item !== team);
  const effect = team !== defaultTeamOf(library, space) ? "" : next ? ` L’équipe par défaut deviendra « ${next.name} ».` : " Le projet n’aura plus d’équipe.";
  if (!window.confirm(`Retirer l’équipe « ${team.name} » du projet « ${space.name} » ?${effect} Elle reste dans la bibliothèque et dans ses autres projets. Les conversations et l’historique sont conservés ; une conversation qui n’utilisait qu’elle devra en choisir une autre.`)) return;
  if (changeSpaces(() => dissociateTeam(space, team.id))) refreshAgents();
}

/** Équipes associées à un projet. Elles restent dans la bibliothèque commune. */
function teamsSection(space) {
  const teams = teamsOf(library, space);
  const first = defaultTeamOf(library, space);
  const update = (change) => { if (changeSpaces(change)) refreshAgents(); };
  const rows = teams.map((team) => {
    const row = configRow(team.name, team === first ? "Par défaut" : team.category, team.mission,
      named(textButton("Ouvrir l’équipe", () => openTeam(team.id)), `Ouvrir l’équipe ${team.name}`),
      ...(space.archived ? [] : [
        ...(team === first ? [] : [named(textButton("Utiliser par défaut", () => update(() => { space.defaultTeamId = team.id; })), `Utiliser l’équipe ${team.name} par défaut`)]),
        named(textButton("Retirer du projet", () => removeTeam(space, team), "danger"), `Retirer l’équipe ${team.name} du projet`)]));
    row.firstElementChild.firstElementChild.prepend(spaceIcon(team));
    const agents = node("ul", undefined, "team-agents");
    agents.append(...team.agents.filter((agent) => agent.active).map((agent) => { const item = node("li"); item.append(agentDot(agent), `${agent.name} · ${agent.provider} · ${roleName(agent)}`); return item; }));
    row.firstElementChild.append(agents.childElementCount ? agents : node("p", "Aucun agent actif.", "muted"));
    return row;
  });
  const list = node("div", undefined, "config-list"); list.append(...rows);
  const others = () => library.teams.filter((team) => !space.teamIds.includes(team.id));
  const { host } = configPicker("space-team-picker", "Assigner une équipe à ce projet", () => teamOptions(others()), undefined, (id) => update(() => associateTeam(space, id)));
  return homeSection("Équipes", space.archived ? undefined : textButton("＋ Nouvelle équipe", () => { openConfig("teams"); editTeam(undefined, undefined, [space.id]); }),
    ...(space.archived || !others().length ? [] : [host]),
    rows.length ? list : node("p", "Aucune équipe. Assignez-en une pour confier du travail aux agents.", "muted"),
    node("p", "Une équipe peut servir dans plusieurs projets : la modifier vaut pour tous. Elle n’apporte aucune permission et ne transporte ni la mémoire, ni les fichiers d’un projet.", "muted"));
}

const agentForm = byId("agent-form");
let editedAgent; // { teamId, agentId } : `agentId` est absent pour une création.
const agentModel = createPicker(byId("agent-model"), "Modèle", () => modelOptions(agentForm.provider.value), () => agentModelNotice());
const agentRole = createPicker(byId("agent-role"), "Rôle", () => roleOptions(), () => showAgentRole());

function agentModelNotice(message = "") { byId("agent-model-notice").textContent = message; byId("agent-model-notice").hidden = !message; }
function agentError(message = "") { byId("agent-error").textContent = message; byId("agent-error").hidden = !message; }
function showAgentRole() {
  const role = config.roles.find(({ id }) => id === agentRole.value);
  byId("agent-role-details").hidden = !role;
  byId("agent-role-view").replaceChildren(...(role ? [markdownView(role.instructions)] : []));
}

function editAgent(team, agent, draft = agent) {
  editedAgent = { teamId: team.id, agentId: agent?.id };
  const values = draft ?? createAgent(team, {}, "", "");
  byId("agent-dialog-title").textContent = `${agent ? "Modifier l’agent" : "Nouvel agent"} · ${team.name}`;
  for (const field of ["name", "description", "provider", "instructions"]) agentForm[field].value = values[field];
  agentForm.color.value = agent ? values.color : createAgent(team, {}, "", "").color;
  agentForm.active.checked = values.active;
  agentModel.set(values.model);
  agentRole.set(values.roleId);
  showAgentRole(); agentModelNotice(); agentError();
  byId("agent-role-details").open = byId("agent-preview").open = false;
  byId("agent-dialog").showModal();
  agentForm.name.focus();
}

agentForm.provider.onchange = () => {
  const provider = agentForm.provider.value;
  const previous = agentModel.value;
  const compatible = compatibleModel(config, provider, previous);
  agentModel.set(compatible ? previous : "");
  agentModelNotice(compatible ? "" : `Le modèle « ${previous} » n’est pas proposé par ${provider}. Le modèle par défaut du fournisseur est sélectionné ; choisissez-en un autre si besoin.`);
};
byId("agent-preview").ontoggle = () => { byId("agent-preview-view").replaceChildren(markdownView(agentForm.instructions.value)); };
agentForm.instructions.oninput = () => { if (byId("agent-preview").open) byId("agent-preview").ontoggle(); };
byId("agent-manage-roles").onclick = () => {
  // Rouverte, la configuration passe devant la fiche de l'agent.
  byId("config-dialog").close();
  openConfig("roles");
};
byId("agent-cancel").onclick = () => byId("agent-dialog").close();
agentForm.onsubmit = (event) => {
  event.preventDefault();
  const { teamId, agentId } = editedAgent;
  const values = {
    name: agentForm.name.value.trim(), description: agentForm.description.value.trim(), provider: agentForm.provider.value, model: agentModel.value ?? "", roleId: agentRole.value,
    instructions: agentForm.instructions.value.trim(), color: agentForm.color.value, active: agentForm.active.checked,
  };
  const team = teamById(teamId);
  const problem = team ? agentProblem(config, team, values, agentId) : "Cette équipe n’existe plus.";
  if (problem) { agentError(problem); return; }
  const now = new Date().toISOString();
  const saved = changeTeam(teamId, now, (next) => {
    if (agentId) Object.assign(next.agents.find(({ id }) => id === agentId), values, { updatedAt: now });
    else next.agents.push(createAgent(next, values, now, newId()));
  });
  if (!saved) { agentError("Enregistrement impossible : le stockage local est indisponible ou plein."); return; }
  byId("agent-dialog").close();
  openTeam(teamId);
};
byId("config-dialog").addEventListener("close", () => {
  if (byId("agent-dialog").open) { agentRole.set(config?.roles.some(({ id }) => id === agentRole.value) ? agentRole.value : undefined); agentModel.set(agentModel.value); showAgentRole(); }
  else refreshAgents();
  // Un modèle a pu être modifié ou supprimé.
  if (guided) showInputMode(true);
});
byId("edit-permissions").onclick = () => { const space = currentSpace(); if (!space) return; openSpace(space, "permissions"); document.querySelector(".permissions-section")?.scrollIntoView({ block: "start" }); };
byId("manage-agents").onclick = () => { const space = currentSpace(); if (space) openSpace(space, "teams"); };
addressee.onchange = () => {
  if (addressee.value) choice().targetAgentId = addressee.value; else delete choice().targetAgentId;
  if (activeThread) touchConversation();
};
/** Ajoute une équipe du projet à la conversation. Les participants déjà choisis ne changent pas. */
const teamPicker = createPicker(byId("team-picker"), "Ajouter une équipe", () => {
  const selected = selectedTeams(library, currentSpace(), choice());
  return teamOptions(teamsOf(library, currentSpace()).filter((team) => !selected.includes(team)));
}, (id) => {
  chooseTeam(library, currentSpace(), choice(), id, true);
  if (activeThread) touchConversation();
  teamPicker.set(undefined);
  showTeam(); syncControls();
});
teamPicker.set(undefined);

async function addReferences(space, files) {
  const refused = [];
  let added = 0;
  for (const file of files) {
    const previous = space.references;
    let problem;
    try {
      // Quatre octets au plus par caractère UTF-8 : inutile de lire un fichier plus gros.
      const text = file.size > spaceLimits.fileChars * 4 ? undefined : new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      problem = text === undefined ? "fichier trop volumineux" : referenceProblem(space, { name: file.name, text }, sensitiveNames);
      if (!problem) {
        space.references = [...previous.filter((item) => item.name !== file.name), { name: file.name, text, addedAt: new Date().toISOString() }];
        if (!saveSpacesNow()) { space.references = previous; problem = "stockage local plein"; }
      }
    } catch { problem = "texte UTF-8 illisible"; }
    if (problem) refused.push(`${file.name} (${problem})`); else added++;
  }
  render();
  setNotice([added && `${added} fichier(s) ajouté(s) ou mis à jour.`, refused.length && `Refusé : ${refused.join(", ")}.`].filter(Boolean).join(" "));
}

/** Liste déroulante avec recherche. `getOptions` renvoie { value, label, detail, search } ; `undefined` est une valeur permise. */
function createPicker(host, label, getOptions, onChange) {
  const field = node("input");
  field.id = `${host.id}-input`; field.type = "text"; field.autocomplete = "off"; field.spellcheck = false;
  const title = node("label", label); title.htmlFor = field.id;
  const list = node("div", undefined, "picker-list"); list.id = `${host.id}-list`; list.hidden = true;
  list.setAttribute("role", "listbox"); list.setAttribute("aria-label", label);
  const detail = node("p", undefined, "role-brief"); detail.id = `${host.id}-detail`;
  for (const [name, value] of [["role", "combobox"], ["aria-autocomplete", "list"], ["aria-expanded", "false"], ["aria-controls", list.id], ["aria-describedby", detail.id]]) field.setAttribute(name, value);
  let value;
  let shown = [];
  let active = -1;

  function show() {
    const option = getOptions().find((item) => item.value === value);
    field.value = option?.label ?? "";
    field.placeholder = option ? "" : "Choisir…";
    detail.textContent = option?.detail ?? "";
  }
  function close() {
    list.hidden = true; active = -1;
    field.setAttribute("aria-expanded", "false"); field.removeAttribute("aria-activedescendant");
    show();
  }
  function highlight(index) {
    active = index;
    [...list.children].forEach((item, position) => item.toggleAttribute("data-active", position === index));
    const item = shown.length ? list.children[index] : undefined;
    if (item) { field.setAttribute("aria-activedescendant", item.id); item.scrollIntoView({ block: "nearest" }); }
    else field.removeAttribute("aria-activedescendant");
  }
  function choose(option) { value = option.value; close(); onChange(value); }
  function open(query = "") {
    shown = searchOptions(getOptions(), query);
    list.replaceChildren(...(shown.length ? shown.map((option, index) => {
      const item = node("div", undefined, "picker-option"); item.id = `${list.id}-${index}`;
      item.setAttribute("role", "option"); item.setAttribute("aria-selected", String(option.value === value));
      item.append(node("span", option.label), ...(option.hint ? [node("small", option.hint)] : []));
      // Le champ garde le focus jusqu'au choix.
      item.onmousedown = (event) => event.preventDefault();
      item.onclick = () => choose(option);
      return item;
    }) : [node("p", "Aucun résultat", "muted")]));
    list.hidden = false;
    field.setAttribute("aria-expanded", "true");
    highlight(query ? 0 : shown.findIndex((option) => option.value === value));
  }
  field.onclick = () => { if (list.hidden) { field.select(); open(); } };
  field.oninput = () => open(field.value);
  field.onblur = close;
  field.onkeydown = (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (list.hidden) open();
      else if (shown.length) highlight((active + (event.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length);
    } else if (event.key === "Enter" && !list.hidden) {
      event.preventDefault();
      if (shown[active]) choose(shown[active]);
    } else if (event.key === "Escape" && !list.hidden) { event.preventDefault(); event.stopPropagation(); close(); }
  };
  const box = node("div", undefined, "picker"); box.append(field, list);
  host.replaceChildren(title, box, detail);
  return {
    set(next) { value = next; close(); },
    get value() { return value; },
    set disabled(disabled) { field.disabled = disabled; },
  };
}

function teamOptions(teams) {
  return [...teams].sort((a, b) => a.name.localeCompare(b.name, "fr"))
    .map((team) => ({ value: team.id, label: team.name, hint: `${team.category} · ${agentCount(team)}`, detail: team.description || team.mission, search: `${team.localName ?? ""} ${team.category} ${team.description} ${team.mission} ${team.agents.map((agent) => `${agent.name} ${roleName(agent)}`).join(" ")}` }));
}
const roleOption = (role) => ({ value: role.id, label: role.name, hint: role.category, detail: role.description, search: `${role.category} ${role.description}` });
const roleOptions = () => [...config?.roles ?? []].sort((a, b) => a.name.localeCompare(b.name, "fr")).map(roleOption);
const providerDefault = "Modèle par défaut du fournisseur";
const modelLabel = (provider, id) => id ? config.models[provider].find((model) => model.id === id)?.label ?? id : providerDefault;
const accessNotice = "Accès avec votre abonnement non vérifié.";
function modelOptions(provider) {
  if (!config) return [];
  return [
    { value: "", label: providerDefault, detail: "Aucun modèle n’est imposé à la CLI." },
    ...config.models[provider].map(({ id, label }) => ({ value: id, label, hint: id, detail: `${id}. ${accessNotice}`, search: id })),
  ];
}

/** Modifie la configuration globale. Rien ne change si l'enregistrement échoue. */
function changeConfig(change) {
  const previous = structuredClone(config);
  const teams = library?.teams;
  change(config);
  // Un rôle ou un modèle remplacé change aussi les équipes.
  if (storage && (library?.teams === teams || saveLibrary(storage, library))) {
    if (saveConfig(storage, config)) { applySettings(); syncControls(); return true; }
  }
  config = previous;
  if (library?.teams !== teams) { library.teams = teams; saveLibrary(storage, library); }
  configMessage("Enregistrement impossible : le stockage local est indisponible ou plein.");
  return false;
}

const configContent = byId("config-content");
let configTab = "general";
const roleFilter = { query: "", category: "" };

function configMessage(message = "") { byId("config-message").textContent = message; byId("config-message").hidden = !message; }

function openConfig(tab = configTab) {
  document.querySelector(".config-tabs").hidden = !config;
  if (config) showConfigTab(tab);
  else configContent.replaceChildren(node("h3", "Redémarrage nécessaire"), node("p", restartNotice), node("p", "Vos conversations et vos projets sont conservés."));
  if (!byId("config-dialog").open) byId("config-dialog").showModal();
}

function showConfigTab(tab) {
  configTab = tab;
  configMessage();
  for (const button of document.querySelectorAll("[data-config-tab]")) {
    if (button.dataset.configTab === tab) button.setAttribute("aria-current", "true"); else button.removeAttribute("aria-current");
  }
  ({ general: showGeneral, roles: showRoles, models: showModels, teams: showTeams, templates: () => builder ? builder.showLibrary(configContent) : configContent.replaceChildren(node("p", restartNotice)) })[tab]();
}

function configPicker(id, label, getOptions, value, onChange) {
  const host = node("div", undefined, "role"); host.id = id;
  const picker = createPicker(host, label, getOptions, onChange);
  picker.set(value);
  return { host, picker };
}

const formActions = (...buttons) => { const row = node("div", undefined, "dialog-actions"); row.append(...buttons); return row; };
const submitButton = (label) => { const button = node("button", label, "send"); button.type = "submit"; return button; };

function showGeneral() {
  const setDefault = (values) => changeConfig((next) => { Object.assign(next.defaults, values); });
  const selects = Object.entries(settingControls).map(([key, control]) => {
    const select = control.cloneNode(true); select.id = `config-${key}`; select.disabled = false;
    select.value = config.defaults[key] ?? builtinSettings[key];
    select.onchange = () => setDefault({ [key]: select.value });
    const label = node("label", { maxCalls: "Plafond d’appels", maxCycles: "Cycles de correction maximum" }[key]);
    label.append(select);
    return label;
  });
  const grid = node("div", undefined, "config-grid"); grid.append(...selects);
  const none = { value: "", label: "Aucune équipe", detail: "Le projet sera créé sans équipe." };
  const { host } = supportsTeams ? configPicker("config-new-project-team", "Équipe associée", () => [none, ...teamOptions(library.teams)], teamById(library.newProjectTeamId)?.id ?? "",
    (id) => changeLibrary((next) => { next.newProjectTeamId = id; })) : { host: node("p", restartNotice, "muted") };
  configContent.replaceChildren(
    node("h3", "Limites"), node("p", "Valeurs utilisées quand ni la conversation ni son projet ne les précisent.", "muted"), grid,
    node("h3", "Équipe d’un nouveau projet"), node("p", "Un nouveau projet est associé à cette équipe. Les projets existants ne changent pas.", "muted"), host,
    ...(providerSkills.length ? [providerPreferences()] : []));
}
/** Préférences de l'utilisateur, sans valeur imposée : elles ne servent qu'à recommander, et ne modifient aucun agent. */
function providerPreferences() {
  const block = node("details", undefined, "provider-preferences"); const summary = node("summary");
  const count = () => { const set = Object.keys(config.skillProviders ?? {}).length; summary.textContent = `Codex ou Claude selon la compétence · ${set ? `${set} préférence(s)` : "aucune préférence"}`; };
  const grid = node("div", undefined, "config-grid");
  grid.append(...providerSkills.map(([id, name]) => {
    const label = node("label", name); const select = node("select");
    select.append(new Option("Selon mes agents", ""), ...providers.map((provider) => new Option(provider, provider))); select.value = config.skillProviders?.[id] ?? "";
    select.onchange = () => { if (changeConfig((next) => { next.skillProviders = { ...next.skillProviders }; if (select.value) next.skillProviders[id] = select.value; else delete next.skillProviders[id]; })) count(); else select.value = config.skillProviders?.[id] ?? ""; };
    label.append(select);
    return label;
  }));
  count();
  block.append(summary, node("p", "Ces préférences guident la recommandation d’équipe. Le fournisseur de vos agents existants ne change pas.", "muted"), grid);
  return block;
}

const teamFilter = { query: "", category: "" };

function showTeams() {
  if (!supportsTeams) { configContent.replaceChildren(node("p", restartNotice)); return; }
  const search = node("input"); search.type = "search"; search.placeholder = "Rechercher une équipe, un agent, un rôle…"; search.value = teamFilter.query; search.setAttribute("aria-label", "Rechercher une équipe");
  const categories = [...new Set(library.teams.map((team) => team.category))].sort((a, b) => a.localeCompare(b, "fr"));
  if (!categories.includes(teamFilter.category)) teamFilter.category = "";
  const filter = node("select"); filter.setAttribute("aria-label", "Filtrer par catégorie");
  filter.append(new Option("Toutes les catégories", ""), ...categories.map((category) => new Option(category, category)));
  filter.value = teamFilter.category;
  const list = node("div", undefined, "config-list");
  const refresh = () => {
    const found = searchOptions(teamOptions(library.teams.filter((team) => !teamFilter.category || team.category === teamFilter.category)), teamFilter.query);
    list.replaceChildren(...(found.length ? found.map(({ value }) => teamRow(teamById(value))) : [node("p", "Aucune équipe ne correspond.", "muted")]));
  };
  search.oninput = () => { teamFilter.query = search.value; refresh(); };
  filter.onchange = () => { teamFilter.category = filter.value; refresh(); };
  const tools = node("div", undefined, "config-tools");
  tools.append(search, filter, textButton("＋ Nouvelle équipe", () => editTeam()));
  refresh();
  configContent.replaceChildren(tools, list);
}

function teamRow(team) {
  const { projects } = teamUsage(library, spaces, conversations, team.id);
  const row = configRow(team.name, team.category, team.description || team.mission,
    named(textButton("Ouvrir", () => teamSheet(team.id)), `Ouvrir l’équipe ${team.name}`),
    named(textButton("Assigner à un projet", () => { teamSheet(team.id); const block = configContent.querySelector(".team-projects"); block.scrollIntoView({ block: "center" }); (block.querySelector("input") ?? block).focus(); }), `Assigner l’équipe ${team.name} à un projet`),
    named(textButton("Dupliquer", () => duplicateTeam(team)), `Dupliquer l’équipe ${team.name}`),
    named(textButton("Supprimer", () => deleteTeam(team), "danger"), `Supprimer l’équipe ${team.name}`));
  row.firstElementChild.firstElementChild.prepend(spaceIcon(team));
  if (team.localName) row.firstElementChild.firstElementChild.after(node("p", team.localName));
  const roles = [...new Set(team.agents.map(roleName))];
  const providers = [...new Set(team.agents.map(({ provider }) => provider))];
  if (roles.length) row.firstElementChild.append(node("p", `Rôles : ${roles.join(", ")}`, "muted"), node("p", `Fournisseurs : ${providers.join(", ")}`, "muted"));
  row.firstElementChild.append(node("p", `${agentCount(team)} · ${projects.length ? `Projets : ${projects.map(({ name }) => name).join(", ")}` : "Aucun projet"}`, "muted"));
  return row;
}

function openTeam(id) { openConfig("teams"); teamSheet(id); }
const duplicateTeam = (team) => editTeam(undefined, copyTeam(library, team, newId));

/** Modifie une équipe de la bibliothèque, avec sa date. */
function changeTeam(id, now, change) {
  return changeLibrary((next) => { const team = next.teams.find((item) => item.id === id); change(team); team.updatedAt = now; });
}

/** Rappelle les projets concernés avant de modifier une équipe partagée. */
function sharedNotice(team) {
  const { projects } = teamUsage(library, spaces, conversations, team.id);
  return projects.length ? [node("p", `Équipe utilisée par ${projects.length} projet(s) : ${spaceNames(projects)}. Une modification vaut pour leurs prochaines exécutions ; l’exécution en cours et l’historique ne changent pas. Pour une variante, dupliquez l’équipe et associez la copie.`, "shared-notice")] : [];
}

/** Assigne l'équipe aux projets cochés, tout de suite. */
function teamProjects(team) {
  const block = node("fieldset", undefined, "team-projects"); block.tabIndex = -1;
  block.append(node("legend", "Assigner à des projets"));
  const choices = spaces.filter((space) => !space.archived);
  block.append(...choices.map((space) => {
    const box = node("input"); box.type = "checkbox"; box.checked = Boolean(space.teamIds?.includes(team.id));
    box.onchange = () => {
      configMessage();
      if (!box.checked) removeTeam(space, team);
      else if (changeSpaces(() => associateTeam(space, team.id))) refreshAgents();
      const message = byId("config-message").textContent;
      teamSheet(team.id); // Le rappel des projets concernés suit le choix.
      configMessage(message);
      configContent.querySelectorAll(".team-projects input")[choices.indexOf(space)]?.focus();
    };
    const label = node("label", undefined, "check"); label.append(box, `${space.icon ?? ""} ${space.name}`);
    return label;
  }));
  block.append(node("p", choices.length ? "Le choix est enregistré tout de suite. Il n’accorde aucune permission sur les fichiers du projet." : "Aucun projet pour l’instant. Créez-en un avec le ＋ à côté de « Projets ».", "muted"));
  return block;
}

function collectiveInstructions(team) {
  const block = node("details");
  block.append(node("summary", "Instructions collectives"), markdownView(team.instructions));
  return block;
}

/** Fiche d'une équipe : sa mission, ses projets et ses agents. */
function teamSheet(id) {
  const team = teamById(id);
  if (!team) { showConfigTab("teams"); return; }
  configMessage();
  const heading = node("div", undefined, "team-title");
  const words = node("div"); words.append(node("h3", team.name), ...(team.localName ? [node("p", team.localName)] : []), node("p", [team.category, team.description].filter(Boolean).join(" · "), "muted"));
  heading.append(spaceIcon(team), words);
  const actions = node("div", undefined, "config-actions");
  actions.append(textButton("← Toutes les équipes", () => showConfigTab("teams")), textButton("Modifier", () => editTeam(team)), textButton("Dupliquer", () => duplicateTeam(team)), textButton("Supprimer", () => deleteTeam(team), "danger"));
  const agents = node("div", undefined, "config-list");
  const edit = (change) => { if (changeTeam(id, new Date().toISOString(), change)) teamSheet(id); };
  agents.append(...team.agents.map((agent) => {
    const row = configRow(agent.name, agent.active ? "Actif" : "Inactif", `${agent.provider} · ${roleName(agent)} · ${modelLabel(agent.provider, agent.model)}`,
      named(textButton("Modifier", () => editAgent(team, agent)), `Modifier l’agent ${agent.name}`),
      named(textButton("Dupliquer", () => editAgent(team, undefined, { ...agent, name: agentCopyName(team, agent.name) })), `Dupliquer l’agent ${agent.name}`),
      named(textButton(agent.active ? "Désactiver" : "Activer", () => edit((next) => { const item = next.agents.find((other) => other.id === agent.id); item.active = !agent.active; item.updatedAt = new Date().toISOString(); })), `${agent.active ? "Désactiver" : "Activer"} l’agent ${agent.name}`),
      named(textButton("Supprimer", () => {
        const { projects } = teamUsage(library, spaces, conversations, id);
        if (!window.confirm(`Supprimer l’agent « ${agent.name} » de l’équipe « ${team.name} » ?${projects.length ? ` Projets concernés : ${spaceNames(projects)}.` : ""} Les conversations et ses productions passées sont conservées.`)) return;
        edit((next) => { next.agents = next.agents.filter((other) => other.id !== agent.id); });
      }, "danger"), `Supprimer l’agent ${agent.name}`));
    row.classList.toggle("inactive", !agent.active);
    row.firstElementChild.firstElementChild.prepend(agentDot(agent));
    if (agent.description) row.firstElementChild.append(node("p", agent.description, "muted"));
    return row;
  }));
  const agentHeading = node("div", undefined, "home-heading");
  agentHeading.append(node("h3", `Agents · ${team.agents.length}`), textButton("＋ Nouvel agent", () => editAgent(team)));
  configContent.replaceChildren(actions, heading, ...sharedNotice(team), teamProjects(team),
    node("h3", "Mission collective"), node("p", team.mission),
    ...(team.deliverables ? [node("h3", "Livrables attendus"), markdownView(team.deliverables)] : []),
    ...(team.successCriteria ? [node("h3", "Critères de réussite"), markdownView(team.successCriteria)] : []),
    ...(team.instructions ? [collectiveInstructions(team)] : []),
    agentHeading, team.agents.length ? agents : node("p", "Aucun agent. Ajoutez-en un pour confier du travail à cette équipe.", "muted"),
    node("p", `L’accès aux modèles avec votre abonnement n’est pas vérifié. Si un seul fournisseur est installé, il prend le travail de tous les agents. Créée le ${new Date(team.createdAt).toLocaleString()} · Modifiée le ${new Date(team.updatedAt).toLocaleString()} · Identifiant : ${team.id}`, "muted"));
}

const teamIcons = ["🤝", "💻", "🧠", "🎯", "✏️", "✅", "🛡️", "🎓", "🎨", "📖", "🤖", "🚀", "🔄", "🗂️", "🧭", "🔀", "💡", "📊", "🧪", "🔧", "📚", "🛒", "🏠", "📁"];
function editTeam(team, draft = team, projectIds = []) {
  if (!supportsTeams) return;
  configMessage();
  const values = draft ?? createTeam({}, "", "");
  const form = node("form"); form.noValidate = true; // teamProblem contrôle les champs.
  const icon = node("select"); icon.name = "icon"; icon.append(...[...new Set([values.icon, ...teamIcons])].map((item) => new Option(item, item))); icon.value = values.icon;
  const color = node("input"); color.type = "color"; color.name = "color"; color.value = values.color;
  const categories = node("datalist"); categories.id = "team-categories";
  categories.append(...[...new Set(library.teams.map((item) => item.category))].map((category) => new Option(category)));
  const labelled = (text, control) => { const label = node("label", text); label.append(control); return label; };
  const name = configField("Nom", "name", values.name, { max: teamLimits.name }); name.className = "grow";
  const first = node("div", undefined, "dialog-row"); first.append(labelled("Icône", icon), labelled("Couleur", color), name);
  const instructions = configField("Instructions collectives (Markdown, facultatives)", "instructions", values.instructions, { rows: 6, max: teamLimits.instructions });
  const preview = node("details"); const view = node("div"); preview.append(node("summary", "Aperçu"), view);
  const showPreview = () => { if (preview.open) view.replaceChildren(markdownView(instructions.lastElementChild.value)); };
  preview.ontoggle = showPreview; instructions.lastElementChild.oninput = showPreview;
  const projects = node("fieldset", undefined, "team-projects"); projects.append(node("legend", "Assigner à des projets"));
  const choices = spaces.filter((space) => !space.archived);
  projects.append(...choices.map((space) => {
    const box = node("input"); box.type = "checkbox"; box.value = space.id; box.checked = projectIds.includes(space.id);
    const label = node("label", undefined, "check"); label.append(box, `${space.icon ?? ""} ${space.name}`);
    return label;
  }));
  if (!choices.length) projects.append(node("p", "Aucun projet pour l’instant.", "muted"));
  form.append(node("h3", team ? "Modifier l’équipe" : "Nouvelle équipe"), ...(team ? sharedNotice(team) : []), first,
    configField("Nom français (facultatif)", "localName", values.localName ?? "", { max: teamLimits.localName }),
    configField("Catégorie", "category", values.category, { max: teamLimits.category, list: categories.id }), categories,
    configField("Description (facultative)", "description", values.description, { max: teamLimits.description }),
    configField("Mission collective", "mission", values.mission, { rows: 3, max: teamLimits.mission }),
    configField("Livrables attendus (Markdown, facultatifs)", "deliverables", values.deliverables ?? "", { rows: 4, max: teamLimits.deliverables }),
    configField("Critères de réussite (facultatifs)", "successCriteria", values.successCriteria ?? "", { rows: 3, max: teamLimits.successCriteria }), instructions, preview,
    node("small", "La mission, les livrables, les critères et les instructions sont transmis à tous les agents de l’équipe, dans chacun de ses projets : n’y mettez rien de propre ou de confidentiel à un projet. Ils ne donnent aucun droit."),
    ...(team ? [] : [projects, node("small", "L’association n’accorde aucune permission sur les fichiers du projet."), node("small", draft?.agents?.length ? `${draft.agents.length} agent(s) seront copiés.` : "Vous ajouterez les agents juste après l’enregistrement.")]),
    formActions(textButton("Annuler", () => team ? teamSheet(team.id) : showConfigTab("teams")), submitButton("Enregistrer")));
  form.onsubmit = (event) => {
    event.preventDefault();
    const next = Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, value.replace(/\r\n/g, "\n").trim()]));
    const problem = teamProblem(library, next, team?.id);
    if (problem) { configMessage(problem); byId("config-message").scrollIntoView({ block: "nearest" }); return; }
    const now = new Date().toISOString();
    const id = team?.id ?? newId();
    const saved = team ? changeTeam(id, now, (item) => Object.assign(item, next)) : changeLibrary((items) => items.teams.push(createTeam({ ...next, agents: draft?.agents ?? [] }, now, id)));
    if (!saved) return;
    const chosen = new Set([...projects.querySelectorAll("input:checked")].map((box) => box.value));
    const added = team ? [] : choices.filter((space) => chosen.has(space.id));
    const associated = !added.length || changeSpaces(() => { for (const space of added) associateTeam(space, id); });
    refreshAgents();
    teamSheet(id);
    if (!associated) configMessage("L’équipe est enregistrée, mais ses projets n’ont pas pu être modifiés : le stockage local est plein.");
  };
  configContent.replaceChildren(form);
  form.elements.name.focus();
}

/** La suppression ne retire que l'équipe : projets, conversations, fichiers et historique restent. */
function deleteTeam(team) {
  configMessage();
  const { projects, defaults, newProjects, conversations: threads } = teamUsage(library, spaces, conversations, team.id);
  const effects = [
    projects.length ? `Projets qui l’utilisent : ${spaceNames(projects)}.` : "Aucun projet ne l’utilise.",
    ...defaults.map((space) => { const next = teamsOf(library, space).find(({ id }) => id !== team.id); return `Équipe par défaut de « ${space.name} » : ${next ? `les nouvelles conversations utiliseront « ${next.name} »` : "ses nouvelles conversations n’auront plus d’équipe tant que vous n’en associez pas une autre"}.`; }),
    ...(newProjects ? ["Équipe des nouveaux projets : ils seront créés sans équipe tant que vous n’en choisissez pas une autre dans Général."] : []),
    ...(threads.length ? [`${threads.length} conversation(s) l’utilisent : elles continueront sans elle, et celles qui n’ont qu’elle devront en choisir une autre.`] : []),
    "Les projets, les conversations, les fichiers, les productions des agents et l’historique des exécutions sont conservés.",
  ];
  const list = node("ul"); list.append(...effects.map((text) => node("li", text)));
  const form = node("form");
  const confirm = node("button", "Supprimer définitivement", "danger"); confirm.type = "submit";
  form.append(node("h3", `Supprimer l’équipe « ${team.name} » ?`), list, formActions(confirm, textButton("Annuler", () => teamSheet(team.id))));
  form.onsubmit = (event) => {
    event.preventDefault();
    const removed = changeLibrary((next) => { next.teams = next.teams.filter(({ id }) => id !== team.id); if (newProjects) next.newProjectTeamId = ""; });
    if (!removed) return;
    if (projects.length) changeSpaces(() => { for (const space of projects) dissociateTeam(space, team.id); });
    refreshAgents();
    showConfigTab("teams");
  };
  configContent.replaceChildren(form);
}

function showRoles() {
  const search = node("input"); search.type = "search"; search.placeholder = "Rechercher un rôle…"; search.value = roleFilter.query; search.setAttribute("aria-label", "Rechercher un rôle");
  const categories = [...new Set(config.roles.map((role) => role.category))].sort((a, b) => a.localeCompare(b, "fr"));
  if (!categories.includes(roleFilter.category)) roleFilter.category = "";
  const filter = node("select"); filter.setAttribute("aria-label", "Filtrer par catégorie");
  filter.append(new Option("Toutes les catégories", ""), ...categories.map((category) => new Option(category, category)));
  filter.value = roleFilter.category;
  const list = node("div", undefined, "config-list");
  const refresh = () => {
    const roles = config.roles.filter((role) => (!roleFilter.category || role.category === roleFilter.category) && matchesSearch(roleFilter.query, role.name, role.category, role.description))
      .sort((a, b) => a.category.localeCompare(b.category, "fr") || a.name.localeCompare(b.name, "fr"));
    list.replaceChildren(...(roles.length ? roles.map(roleRow) : [node("p", "Aucun rôle ne correspond.", "muted")]));
  };
  search.oninput = () => { roleFilter.query = search.value; refresh(); };
  filter.onchange = () => { roleFilter.category = filter.value; refresh(); };
  const tools = node("div", undefined, "config-tools");
  tools.append(search, filter, textButton("＋ Nouveau rôle", () => editRole()));
  refresh();
  configContent.replaceChildren(tools, list);
}

function configRow(title, hint, detail, ...buttons) {
  const row = node("article", undefined, "config-row");
  const words = node("div");
  const heading = node("strong", title); heading.append(node("small", hint));
  words.append(heading, ...(detail ? [node("p", detail, "muted")] : []));
  const actions = node("div", undefined, "config-actions"); actions.append(...buttons);
  row.append(words, actions);
  return row;
}

function named(button, label) { button.setAttribute("aria-label", label); return button; }

function roleRow(role) {
  return configRow(role.name, role.category, role.description,
    named(textButton("Modifier", () => editRole(role)), `Modifier le rôle ${role.name}`),
    named(textButton("Dupliquer", () => editRole(undefined, { ...role, name: copyName(config, role.name) })), `Dupliquer le rôle ${role.name}`),
    named(textButton("Supprimer", () => deleteRole(role), "danger"), `Supprimer le rôle ${role.name}`));
}

function configField(label, name, value, { rows, max, list } = {}) {
  const field = node(rows ? "textarea" : "input");
  if (rows) field.rows = rows; else field.type = "text";
  field.name = name; field.value = value ?? ""; field.required = true;
  if (max) field.maxLength = max;
  if (list) field.setAttribute("list", list);
  const wrapper = node("label", label); wrapper.append(field);
  return wrapper;
}

/** Construit des éléments, jamais du HTML : le texte d'un rôle ne peut pas injecter de balise. */
function markdownView(text) {
  const inline = (element, value) => {
    for (const part of value.split(/(\*\*[^*]+\*\*|`[^`]+`)/)) {
      element.append(part.startsWith("**") && part.length > 4 ? node("strong", part.slice(2, -2))
        : part.startsWith("`") && part.length > 2 ? node("code", part.slice(1, -1)) : part);
    }
    return element;
  };
  const view = node("div", undefined, "markdown");
  view.append(...parseMarkdown(text).map((block) => {
    if (block.type === "heading") return inline(node(`h${Math.min(block.level + 2, 6)}`), block.text);
    if (block.type === "p") return inline(node("p"), block.text);
    if (block.type === "pre") return node("pre", block.text);
    const list = node(block.type);
    if (block.start) list.start = block.start;
    list.append(...block.items.map((item) => inline(node("li"), item)));
    return list;
  }));
  return view;
}

function editRole(role, draft = role) {
  configMessage();
  const form = node("form");
  const categories = node("datalist"); categories.id = "role-categories";
  categories.append(...[...new Set(config.roles.map((item) => item.category))].map((category) => new Option(category)));
  const instructions = configField("Instructions pour l’agent (Markdown)", "instructions", draft?.instructions, { rows: 14, max: roleLimits.instructions });
  const field = instructions.lastElementChild;
  const preview = node("div", undefined, "role-preview"); preview.hidden = true; preview.tabIndex = 0;
  preview.setAttribute("role", "region"); preview.setAttribute("aria-label", "Aperçu des instructions");
  const toggle = textButton("Aperçu", () => showPreview(preview.hidden));
  const showPreview = (shown) => {
    if (shown) preview.replaceChildren(field.value.trim() ? markdownView(field.value) : node("p", "Aucune instruction.", "muted"));
    preview.hidden = !shown; instructions.hidden = shown;
    toggle.textContent = shown ? "Modifier le texte" : "Aperçu";
  };
  const preset = role && defaultRoles.find((item) => item.id === role.id);
  const restore = textButton("Restaurer les instructions d’origine", () => {
    if (!window.confirm(`Remplacer les instructions du rôle « ${role.name} » par celles d’Orcheflow ? Votre version sera perdue. L’historique des exécutions ne change pas.`)) return;
    const now = new Date().toISOString();
    if (changeConfig((next) => restoreInstructions(next.roles.find((item) => item.id === role.id), preset, now))) {
      editRole(config.roles.find((item) => item.id === role.id));
    }
  });
  const tools = node("div", undefined, "config-actions role-tools");
  tools.append(...(preset && preset.instructions !== role.instructions ? [restore] : []), toggle);
  form.noValidate = true; // roleProblem contrôle les champs, même quand l'aperçu cache le texte.
  form.append(node("h3", role ? "Modifier le rôle" : "Nouveau rôle"),
    configField("Nom", "name", draft?.name, { max: roleLimits.name }),
    configField("Catégorie", "category", draft?.category, { max: roleLimits.category, list: categories.id }), categories,
    configField("Description courte", "description", draft?.description, { max: roleLimits.description }),
    tools, instructions, preview,
    node("small", "Orcheflow ajoute à chaque agent ses instructions communes et ses règles de sécurité : inutile de les répéter ici. Un rôle ne donne aucun droit d’écriture ou d’exécution."),
    ...(role ? [node("small", `Identifiant : ${role.id} · Créé le ${new Date(role.createdAt).toLocaleString()} · Modifié le ${new Date(role.updatedAt).toLocaleString()}`)] : []),
    formActions(textButton("Annuler", () => showConfigTab("roles")), submitButton("Enregistrer")));
  form.onsubmit = (event) => {
    event.preventDefault();
    // FormData convertit les fins de ligne en CRLF.
    const values = Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, value.replace(/\r\n/g, "\n").trim()]));
    const problem = roleProblem(config, values, role?.id);
    if (problem) { showPreview(false); configMessage(problem); return; }
    // Enregistrer sans rien changer ne fait pas du rôle un rôle personnalisé.
    if (role && Object.entries(values).every(([key, value]) => role[key] === value)) { showConfigTab("roles"); return; }
    const now = new Date().toISOString();
    const saved = changeConfig((next) => {
      if (role) Object.assign(next.roles.find((item) => item.id === role.id), values, { updatedAt: now });
      else next.roles.push({ id: newId(), ...values, createdAt: now, updatedAt: now });
    });
    if (saved) showConfigTab("roles");
  };
  configContent.replaceChildren(form);
  form.elements.name.focus();
}

function usageText({ defaults, agents }) {
  const names = (items, name) => items.slice(0, 5).map(name).join(", ") + (items.length > 5 ? "…" : "");
  return [
    defaults && "réglage par défaut d’Orcheflow",
    agents.length && `${agents.length} agent(s) : ${names(agents, ({ agent, team }) => `${agent.name} (${team.name})`)}`,
  ].filter(Boolean).join(" ; ");
}

function deleteRole(role) {
  configMessage();
  if (config.roles.length === 1) { configMessage("La bibliothèque doit garder au moins un rôle."); return; }
  const usage = usageText(usageOf(config, library ?? { teams: [] }, "roleIds", role.id));
  const remove = (replacement) => {
    const saved = changeConfig((next) => {
      if (replacement) replaceUsage(next, library ?? { teams: [] }, "roleIds", role.id, replacement);
      next.roles = next.roles.filter((item) => item.id !== role.id);
    });
    if (!saved) return;
    showConfigTab("roles");
  };
  if (!usage) {
    if (window.confirm(`Supprimer définitivement le rôle « ${role.name} » ? L’historique des exécutions garde ses instructions.`)) remove();
    return;
  }
  const form = node("form");
  const { host, picker } = configPicker("config-replacement", "Rôle de remplacement", () => roleOptions().filter((option) => option.value !== role.id), undefined, () => configMessage());
  form.append(node("h3", `Supprimer « ${role.name} »`), node("p", `Ce rôle est utilisé. ${usage}.`),
    node("p", "Choisissez le rôle qui le remplacera pour les prochaines exécutions. L’historique ne change pas.", "muted"), host,
    formActions(textButton("Annuler", () => showConfigTab("roles")), submitButton("Remplacer et supprimer")));
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!picker.value) { configMessage("Choisissez un rôle de remplacement."); return; }
    remove(picker.value);
  };
  configContent.replaceChildren(form);
}

function showModels() {
  configContent.replaceChildren(
    node("p", "Cette liste est locale. L’ajout ou le retrait d’un modèle ne modifie rien chez le fournisseur. L’accès avec votre abonnement n’est pas vérifié : un modèle refusé fait échouer l’exécution.", "muted"),
    ...providers.map((provider) => {
      const section = node("section", undefined, "config-section");
      const heading = node("div", undefined, "home-heading");
      const update = textButton("Actualiser depuis la CLI", async () => {
        update.disabled = true;
        try {
          const added = await importCodexModels();
          showConfigTab("models");
          configMessage(added ? `${added} modèle(s) ajouté(s), selon la CLI Codex.` : "La liste contient déjà tous les modèles annoncés par la CLI Codex.");
        } catch (error) { configMessage(error.message); update.disabled = false; }
      });
      heading.append(node("h3", provider === "Codex" ? "OpenAI — Codex" : "Anthropic — Claude"),
        ...(provider === "Codex" && canListModels ? [update] : []), textButton("＋ Ajouter", () => editModel(provider)));
      const current = config.defaults.models[provider] ?? "";
      const makeDefault = (id, label) => {
        const button = named(textButton(current === id ? "✓ Par défaut" : "Par défaut", () => {
          if (changeConfig((next) => { next.defaults.models[provider] = id; })) showConfigTab("models");
        }), `Utiliser ${label} par défaut pour ${provider}`);
        button.setAttribute("aria-pressed", String(current === id));
        return button;
      };
      const list = node("div", undefined, "config-list");
      list.append(configRow(providerDefault, "Choisi par la CLI", undefined, makeDefault("", providerDefault)),
        ...config.models[provider].map((model) => configRow(model.label, model.id, undefined, makeDefault(model.id, model.label),
          named(textButton("Modifier", () => editModel(provider, model)), `Modifier le modèle ${model.label}`),
          named(textButton("Retirer", () => removeModel(provider, model), "danger"), `Retirer le modèle ${model.label}`))));
      section.append(heading, list,
        node("p", provider === "Codex" ? "La CLI Codex fournit sa liste sans lancer de génération." : "La CLI Claude ne fournit pas de liste. Les alias proposés sont ceux de sa documentation ; ajoutez un identifiant complet pour fixer une version.", "muted"));
      return section;
    }));
}

function editModel(provider, model) {
  configMessage();
  const form = node("form");
  const label = configField("Nom affiché (facultatif)", "label", model?.label, { max: 80 });
  label.firstElementChild.required = false;
  form.append(node("h3", `${model ? "Modifier un" : "Ajouter un"} modèle ${provider}`),
    configField("Identifiant technique", "id", model?.id, { max: 100 }), label,
    node("small", `Transmis tel quel à la CLI avec ${provider === "Codex" ? "-m" : "--model"}.`),
    formActions(textButton("Annuler", () => showConfigTab("models")), submitButton("Enregistrer")));
  form.onsubmit = (event) => {
    event.preventDefault();
    const id = form.elements.id.value.trim();
    const problem = modelProblem(config, provider, id, modelPattern, model?.id);
    if (problem) { configMessage(problem); return; }
    const values = { id, label: form.elements.label.value.trim() || id };
    const previousId = model?.id; // L'objet model change pendant l'enregistrement.
    const saved = changeConfig((next) => {
      if (!model) { next.models[provider].push(values); return; }
      Object.assign(next.models[provider].find((item) => item.id === previousId), values);
      if (id !== previousId) replaceUsage(next, library ?? { teams: [] }, "models", previousId, id, provider);
    });
    if (!saved) return;
    showConfigTab("models");
  };
  configContent.replaceChildren(form);
  form.elements.id.focus();
}

function removeModel(provider, model) {
  const usage = usageText(usageOf(config, library ?? { teams: [] }, "models", model.id, provider));
  if (!window.confirm(`Retirer « ${model.label} » de la liste locale ? Rien ne change chez le fournisseur.${usage ? ` Ce modèle est utilisé (${usage}) : ces réglages reviendront au modèle hérité ou à celui du fournisseur.` : ""}`)) return;
  const saved = changeConfig((next) => {
    replaceUsage(next, library ?? { teams: [] }, "models", model.id, undefined, provider);
    next.models[provider] = next.models[provider].filter((item) => item.id !== model.id);
  });
  if (!saved) return;
  showConfigTab("models");
}

async function importCodexModels() {
  const { models } = await apiPost("/api/models/codex", {});
  let added = 0;
  if (!changeConfig((next) => { added = mergeModels(next, "Codex", models); next.codexImported = true; })) throw new Error("La liste n’a pas pu être enregistrée.");
  return added;
}

/** Équipes et configuration réellement utilisées pendant une exécution, figées à ce moment. */
function agentsBlock(turn) {
  const block = node("details", undefined, "agents-used");
  block.append(node("summary", `Agents : ${Object.entries(turn.agents).map(([provider, agent]) => [agent.name ?? provider, agent.team, agent.role, agent.usedModels[0] ?? agent.requestedModel].filter(Boolean).join(" · ")).join(" — ")}`));
  for (const team of turn.teams ?? []) {
    block.append(node("strong", `Équipe ${team.name}`), node("p", team.mission), node("p", `Participants : ${team.agents.map((agent) => `${agent.name} (${agent.role}, ${agent.provider})`).join(", ")}.`));
    if (team.deliverables) block.append(node("p", "Livrables attendus :"), node("pre", team.deliverables));
    if (team.successCriteria) block.append(node("p", `Critères de réussite : ${team.successCriteria}`));
    if (team.instructions) block.append(node("p", "Instructions de l’équipe :"), node("pre", team.instructions));
  }
  for (const [key, agent] of Object.entries(turn.agents)) {
    const provider = agent.provider ?? key;
    block.append(node("strong", `${agent.name ? `${agent.name} · ` : ""}${agent.team ? `${agent.team} · ` : ""}${provider === "Codex" ? "OpenAI — Codex" : "Anthropic — Claude"}${agent.role ? ` · ${agent.role}` : ""}`),
      node("p", `Modèle demandé : ${agent.requestedModel || providerDefault}. Modèle utilisé : ${agent.usedModels.join(", ") || "non communiqué par la CLI"}.`));
    if (agent.instructions) block.append(node("pre", agent.instructions));
    if (agent.extraInstructions) block.append(node("p", "Instructions complémentaires :"), node("pre", agent.extraInstructions));
  }
  return block;
}

for (const button of document.querySelectorAll("[data-config-tab]")) button.onclick = () => showConfigTab(button.dataset.configTab);
byId("open-config").onclick = () => openConfig();
byId("config-close").onclick = () => byId("config-dialog").close();

const spaceForm = byId("space-form");
let editedSpace;
let threadToAttach; // Conversation à déplacer dans le projet en cours de création.
spaceForm.icon.append(...["📁", "💡", "💻", "🚀", "🛒", "📚", "🎓", "🎨", "📊", "🧪", "🔧", "🏠"].map((icon) => new Option(icon, icon)));

function spaceError(message = "") { byId("space-error").textContent = message; byId("space-error").hidden = !message; }

function listFolders(select, value) {
  const options = [...projectSelect.options].map((option) => new Option(option.dataset.root, option.value));
  if (!value) options.unshift(new Option("Choisissez un dossier…", ""));
  select.replaceChildren(...options);
  select.value = value ?? "";
}

function chosenFolder(select) {
  const option = [...projectSelect.options].find((item) => item.value === select.value);
  return option && { id: option.value, name: option.textContent, root: option.dataset.root };
}

/** Les conversations d'un projet suivent son dossier principal. */
function applySpaceFolder(space) {
  for (const thread of threadsOf(space)) Object.assign(thread, { project: { ...space.folder, path: "" }, workspaceMissing: Boolean(space.folderMissing) });
  saveConversationsNow();
}

const folderForm = byId("folder-form");
function folderError(message = "") { byId("folder-error").textContent = message; byId("folder-error").hidden = !message; }

function changeFolder() {
  if (activeRequest || pickingProject) return;
  const space = currentSpace();
  const missing = activeThread ? activeThread.workspaceMissing : space?.folderMissing;
  listFolders(folderForm.folder, missing ? "" : currentFolder()?.id);
  byId("folder-browse").hidden = pickProject.hidden;
  byId("folder-effect").textContent = [
    space ? `Ce dossier deviendra le dossier principal du projet « ${space.name} » et de ses ${threadsOf(space).length} conversation(s). Pour travailler dans un sous-dossier avec une seule conversation, utilisez plutôt « Fichiers du dossier » dans la barre latérale.`
      : "Le changement s’applique à cette conversation seulement.",
    "Aucun fichier n’est déplacé et les agents ne reçoivent aucune permission supplémentaire.",
  ].join(" ");
  folderError();
  byId("folder-dialog").showModal();
}

folderForm.onsubmit = (event) => {
  event.preventDefault();
  const folder = chosenFolder(folderForm.folder);
  if (!folder) { folderError("Choisissez un dossier."); return; }
  const space = currentSpace();
  if (space) {
    const previous = { folder: space.folder, folderMissing: space.folderMissing };
    Object.assign(space, { folder, folderMissing: false });
    if (!saveSpacesNow()) { Object.assign(space, previous); folderError("Enregistrement impossible : le stockage local est indisponible ou plein."); return; }
    if (previous.folder.root !== folder.root || previous.folderMissing) applySpaceFolder(space);
    void syncPermissions(space);
  } else if (activeThread.project?.root !== folder.root || activeThread.workspaceMissing) {
    Object.assign(activeThread, { project: { ...folder, path: "" }, workspaceMissing: false });
    touchConversation();
  }
  byId("folder-dialog").close();
  // Le message en cours de saisie est conservé.
  const draft = input.value;
  if (activeThread) activateConversation(activeThread); else openSpace(space);
  input.value = draft; syncControls();
  setNotice(`Dossier de travail : ${folder.root}`);
};
byId("folder-browse").onclick = async () => {
  const browse = byId("folder-browse");
  browse.disabled = true;
  try {
    const folder = await pickFolder();
    if (folder) listFolders(folderForm.folder, folder.id);
    folderError();
  } catch (error) { folderError(error.message || "Impossible d’ouvrir le sélecteur de dossiers."); }
  finally { browse.disabled = false; }
};
byId("folder-cancel").onclick = () => byId("folder-dialog").close();

function editSpace(space, field) {
  if (activeRequest) return;
  editedSpace = space;
  byId("space-dialog-title").textContent = space ? "Paramètres du projet" : "Nouveau projet";
  for (const field of ["name", "description", "instructions"]) spaceForm[field].value = space?.[field] ?? "";
  spaceForm.icon.value = space?.icon ?? "📁";
  spaceForm.color.value = space?.color ?? "#7fb069";
  spaceForm.memory.value = space?.memory ?? memoryTemplate;
  listFolders(spaceForm.folder, space ? (space.folderMissing ? "" : space.folder.id) : (threadToAttach?.project ?? currentFolder())?.id);
  // À la création seulement : ensuite, la rubrique Équipes du projet en gère plusieurs.
  byId("space-team-field").hidden = Boolean(space) || !supportsTeams;
  if (!space && supportsTeams) {
    spaceForm.team.replaceChildren(new Option("Aucune équipe", ""), ...teamOptions(library.teams).map(({ value, label }) => new Option(label, value)));
    spaceForm.team.value = teamById(library.newProjectTeamId)?.id ?? "";
  }
  byId("space-pick-folder").hidden = pickProject.hidden;
  byId("space-delete").hidden = byId("space-archive").hidden = !space;
  byId("space-archive").textContent = space?.archived ? "Restaurer" : "Archiver";
  spaceError();
  byId("space-dialog").showModal();
  if (field) spaceForm[field].focus();
}

function archiveSpace(space, archived) {
  space.archived = archived;
  saveSpacesNow();
  openSpace(space);
}

function moveConversation(thread, space) {
  if (space) {
    thread.spaceId = space.id;
    thread.project = { ...space.folder, path: "" };
    thread.workspaceMissing = Boolean(space.folderMissing);
  } else delete thread.spaceId;
  // Les équipes et les participants étaient ceux de l'ancien projet.
  delete thread.teamIds; delete thread.agentIds; delete thread.targetAgentId;
  saveConversationsNow();
}

spaceForm.onsubmit = (event) => {
  event.preventDefault();
  const folder = chosenFolder(spaceForm.folder);
  const name = spaceForm.name.value.trim();
  if (!name || !folder) { spaceError("Indiquez un nom et un dossier de travail."); return; }
  const values = {
    name, description: spaceForm.description.value.trim(), icon: spaceForm.icon.value, color: spaceForm.color.value,
    instructions: spaceForm.instructions.value.trim(), memory: spaceForm.memory.value.trimEnd(),
    folder, folderMissing: false,
  };
  const now = new Date().toISOString();
  const space = editedSpace ?? { id: newId(), createdAt: now, settings: {}, references: [], archived: false };
  const previous = { ...space };
  Object.assign(space, values, { updatedAt: now });
  if (!editedSpace) {
    // Un nouveau projet est utilisable tout de suite. Sans bibliothèque, la migration lui donnera une équipe.
    if (supportsTeams) giveFirstTeam(space, spaceForm.team.value);
    spaces.push(space);
  }
  if (!saveSpacesNow()) {
    if (editedSpace) Object.assign(space, previous); else spaces.pop();
    spaceError("Enregistrement impossible : le stockage local est indisponible ou plein.");
    return;
  }
  if (previous.folder && (previous.folder.root !== space.folder.root || previous.folderMissing)) applySpaceFolder(space);
  void syncPermissions(space);
  const attached = threadToAttach;
  byId("space-dialog").close();
  if (attached) finishMove(attached, space); else openSpace(space);
};
byId("space-dialog").addEventListener("close", () => { threadToAttach = undefined; });
byId("space-pick-folder").onclick = async () => {
  try {
    const folder = await pickFolder();
    if (folder) listFolders(spaceForm.folder, folder.id);
    spaceError();
  } catch (error) { spaceError(error.message || "Impossible d’ouvrir le sélecteur de dossiers."); }
};
byId("space-cancel").onclick = () => byId("space-dialog").close();
byId("space-archive").onclick = () => { byId("space-dialog").close(); archiveSpace(editedSpace, !editedSpace.archived); };
byId("space-delete").onclick = () => {
  const space = editedSpace;
  const threads = threadsOf(space);
  if (!window.confirm(`Supprimer définitivement le projet « ${space.name} » ? Ses instructions, sa mémoire et ses copies de fichiers de référence seront effacées d’Orcheflow. Ses ${threads.length} conversation(s) deviendront indépendantes ; leurs échanges resteront visibles, sans être retransmis aux agents. Le dossier ${space.folder.root} et ses fichiers ne seront pas touchés.`)) return;
  spaces = spaces.filter((item) => item !== space);
  if (!saveSpacesNow()) { spaces.push(space); return; }
  for (const thread of threads) moveConversation(thread);
  byId("space-dialog").close();
  activeSpace = undefined;
  if (conversations.length) activateConversation([...conversations].sort(byActivity)[0]);
  else startConversation(selectedProject());
};

const moveForm = byId("move-form");
let movedThread;

function openMove(thread) {
  if (activeRequest) return;
  movedThread = thread;
  const source = spaceOf(thread);
  moveForm.target.replaceChildren(
    ...spaces.filter((item) => !item.archived && item !== source).map((item) => new Option(`${item.icon} ${item.name}`, item.id)),
    new Option("＋ Nouveau projet…", "new"),
    ...(source ? [new Option("Aucun projet (conversation indépendante)", "")] : []));
  showMoveEffect();
  byId("move-dialog").showModal();
}

function finishMove(thread, target) {
  moveConversation(thread, target);
  if (target?.collapsed) { target.collapsed = false; saveSpacesNow(); }
  if (thread === activeThread) {
    const draft = input.value;
    activateConversation(thread);
    input.value = draft; syncControls();
  } else render();
  if (thread !== activeThread || !thread.workspaceMissing) setNotice(target ? `Conversation déplacée. Le contexte de « ${target.name} » s’appliquera aux prochaines exécutions.` : "Conversation indépendante. Elle reste lisible et rejoindra le projet de son dossier à la prochaine demande.");
}

function showMoveEffect() {
  if (moveForm.target.value === "new") { byId("move-effect").textContent = "Vous allez créer le projet, puis la conversation y sera rattachée avec son contexte et son dossier."; return; }
  const target = spaces.find((space) => space.id === moveForm.target.value);
  const source = spaceOf(movedThread);
  byId("move-effect").textContent = [
    target ? `Les prochaines exécutions utiliseront les instructions, la mémoire, les fichiers de référence et le dossier de « ${target.name} » (${target.folder.root}).`
      : "La conversation quitte le projet et reste lisible. À la prochaine demande, elle rejoindra le projet qui utilise son dossier.",
    source && `Les échanges réalisés dans « ${source.name} » restent visibles ici, mais ne seront plus transmis aux agents.`,
    "Les réglages choisis dans la conversation et les permissions ne changent pas ; les réglages hérités suivent la destination.",
  ].filter(Boolean).join(" ");
}
moveForm.target.onchange = showMoveEffect;
byId("move-cancel").onclick = () => byId("move-dialog").close();
moveForm.onsubmit = (event) => {
  event.preventDefault();
  byId("move-dialog").close();
  if (moveForm.target.value === "new") { threadToAttach = movedThread; editSpace(); return; }
  finishMove(movedThread, spaces.find((space) => space.id === moveForm.target.value));
};

function renderContextBar() {
  const bar = byId("context-bar");
  bar.hidden = !activeThread;
  if (!activeThread) return;
  const space = spaceOf(activeThread);
  const folder = activeThread.project;
  const label = space ? textButton("", () => openSpace(space), "context-space") : node("strong", "Conversation indépendante");
  if (space) label.append(spaceIcon(space), node("span", space.name));
  bar.replaceChildren(label,
    ...(space ? [node("span", `Dossier principal : ${space.folder.root}`)] : []),
    node("span", `Dossier courant : ${space ? folder.path || "dossier principal" : joinPath(folder)}`));
  bar.append(textButton("Changer de dossier…", changeFolder), textButton("Déplacer…", () => openMove(activeThread)));
}

function renderWorkspace() {
  const project = currentFolder();
  const space = currentSpace();
  const display = project?.root ? joinPath(project) : "Dossier indisponible";
  byId("workspace-path").textContent = display;
  byId("workspace-path").title = display;
  byId("workspace-path").setAttribute("aria-label", `Dossier de travail : ${display}`);
  byId("open-workspace").disabled = !project?.id || activeThread?.workspaceMissing || Boolean(activeRequest);
  byId("change-workspace").hidden = !project;
  byId("folder-setting").hidden = Boolean(space);
  byId("file-explorer").hidden = !activeThread;
  renderContextBar();
  renderBreadcrumbs();
}

function renderBreadcrumbs() {
  const target = byId("breadcrumbs");
  target.replaceChildren();
  const project = activeThread?.project;
  if (!project?.root) return;
  const root = node("button", project.name || project.root.split(/[\\/]/).at(-1));
  root.type = "button"; root.onclick = () => selectWorkspacePath(""); target.append(root);
  const segments = (project.path ?? "").split(/[\\/]/).filter(Boolean);
  let accumulated = "";
  for (const segment of segments) {
    accumulated = accumulated ? `${accumulated}/${segment}` : segment;
    target.append(node("span", "›"));
    const path = accumulated;
    const button = node("button", segment); button.type = "button"; button.onclick = () => selectWorkspacePath(path); target.append(button);
  }
}

async function apiPost(path, body) {
  const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message ?? "La requête a échoué.");
  return data;
}

function projectQuery(path = "") {
  const project = activeThread?.project;
  return `/api/files?projectId=${encodeURIComponent(project?.id ?? "")}&path=${encodeURIComponent(path)}`;
}

async function renderDirectoryTree(path, target, depth = 0) {
  if (depth > 8 || !activeThread?.project?.id) return;
  const response = await fetch(projectQuery(path));
  const data = await response.json();
  if (!response.ok) throw new Error(data.message ?? "Impossible de lire ce dossier.");
  const list = node("div", undefined, "file-children");
  for (const entry of data.entries) {
    if (entry.kind === "directory") {
      const details = node("details", undefined, "file-directory");
      const summary = node("summary");
      summary.append(node("span", `📁 ${entry.name}`));
      const use = node("button", "Utiliser"); use.type = "button"; use.title = "Définir ce dossier comme dossier de travail";
      use.onclick = (event) => { event.preventDefault(); event.stopPropagation(); selectWorkspacePath(entry.path); };
      summary.append(use); details.append(summary);
      details.ontoggle = async () => {
        if (details.open && !details.dataset.loaded) {
          details.dataset.loaded = "true";
          try { await renderDirectoryTree(entry.path, details, depth + 1); }
          catch (error) { details.append(node("p", error.message, "muted")); }
        }
      };
      list.append(details);
    } else list.append(node("div", `📄 ${entry.name}`, "file-entry"));
  }
  if (!data.entries.length) list.append(node("p", "Dossier vide", "muted"));
  target.append(list);
}

async function refreshFiles() {
  const target = byId("file-tree");
  target.replaceChildren();
  if (!activeThread?.project?.id || activeThread.workspaceMissing) return;
  try { await renderDirectoryTree(activeThread.project.path ?? "", target); }
  catch (error) { target.append(node("p", error.message, "muted")); }
}

function selectWorkspacePath(path) {
  if (!activeThread || activeRequest) return;
  activeThread.project.path = path;
  activeThread.workspaceMissing = false;
  touchConversation();
  renderWorkspace();
  refreshFiles();
}

async function folderSnapshot() {
  if (!activeThread?.project?.id || activeThread.workspaceMissing) return [];
  const project = activeThread.project;
  const response = await fetch(`/api/files/snapshot?projectId=${encodeURIComponent(project.id)}&path=${encodeURIComponent(project.path ?? "")}`);
  if (!response.ok) return [];
  return (await response.json()).files ?? [];
}

function showContext(context) {
  const target = byId("shared-context");
  target.hidden = !context;
  if (!context) return;
  const names = context.documents.map(({ path, truncated }) => truncated ? `${path} (extrait)` : path).join(", ");
  target.textContent = `Transmis aux agents : ${context.fileCount}${context.filesTruncated ? "+" : ""} noms de fichiers. Contenu : ${names || "aucun"}.`;
  if (context.space) {
    const { name, instructions, memory, references } = context.space;
    const shared = [instructions && "instructions", memory && "mémoire",
      ...references.map((file) => file.truncated ? `${file.name} (extrait)` : file.name)].filter(Boolean);
    target.textContent += ` Projet « ${name} » : ${shared.join(", ") || "aucun contexte défini"}.`;
  }
}

function resetActivity(selectedTurn = activeThread?.turns.at(-1)) {
  showContext(selectedTurn?.context);
  if (!selectedTurn || selectedTurn.mode === "team") showMissions(selectedTurn);
  else byId("activity").replaceChildren(...[...(selectedTurn.exchanges ?? []), ...(selectedTurn.exchanges?.length ? [] : selectedTurn.report?.stages ?? [])].map((step) => {
    const failed = step.status !== undefined && step.status !== "succeeded";
    const row = node("li", `${step.round ? `Tour ${step.round}` : step.stage} · ${step.provider} · ${failed ? "Interrompu" : `${step.durationMs} ms`}`);
    row.dataset.status = failed ? "failed" : "done";
    return row;
  }));
  if (selectedTurn?.report) showReport(selectedTurn.report);
  else byId("activity-summary").textContent = selectedTurn?.error ?? "Aucune exécution en cours.";
}

function showReport(report) {
  const status = { succeeded: "Terminé", failed: "Échoué", cancelled: "Annulé" }[report.status];
  byId("activity-summary").textContent = `${status} · ${report.durationMs} ms · ${report.totalAttempts} appel(s)`;
}

/** `resumed` : tour inachevé à reprendre. La demande d'origine et son suivi repartent, pas la saisie en cours. */
async function submit(event, resumed) {
  event.preventDefault();
  if (activeRequest || pickingProject || !currentFolder()) return;
  const form = guided && !resumed ? builder.prepare() : undefined;
  if (guided && !resumed && !form) return;
  const request = resumed ? resumed.message : form?.text ?? input.value.trim();
  if (!request) return;
  if (!activeThread) {
    // Depuis l'accueil d'un projet, l'envoi crée la conversation.
    const draft = { text: input.value, choice: homeChoice, prompt: activeSpace.promptDraft };
    delete activeSpace.promptDraft;
    startConversation(activeSpace.folder, activeSpace);
    input.value = draft.text;
    if (draft.prompt) activeThread.promptDraft = draft.prompt;
    if (form) showInputMode(true);
    saveDraft();
    Object.assign(activeThread, draft.choice);
    homeChoice = {};
    showTeam();
    syncControls();
  }
  let space = spaceOf(activeThread);
  if (space?.archived) return;
  if (!supportsTeams || !supportsPermissions || !sensitiveNames) { setNotice(restartNotice); return; }
  if (!activeThread.project?.id || activeThread.workspaceMissing) { setNotice("Sélectionnez un dossier de travail accessible avant d’envoyer la demande."); return; }
  let joinedNotice;
  if (!space) {
    const { id, name, root } = activeThread.project;
    space = folderSpace(root);
    joinedNotice = space ? `Conversation rattachée au projet « ${space.name} », qui utilise ce dossier.` : `Projet « ${name} » créé pour ce dossier. La conversation y est rattachée.`;
    const planned = plannedTeam();
    space ??= addSpace({ id, name, root }, planned?.id);
    if (!space) return;
    const { agentIds } = activeThread.plannedTeam ?? {};
    activeThread.spaceId = space.id;
    if (planned && !adoptTeam(planned.id, agentIds)) { delete activeThread.spaceId; setNotice("Enregistrement impossible : le stockage local est indisponible ou plein."); return; }
    delete activeThread.plannedTeam;
    void syncPermissions(space);
    showTeam();
  }
  const members = participantsOf(library, space, activeThread);
  if (!members.length) { setNotice("Aucun agent ne participe à cette conversation. Choisissez une équipe, puis cochez au moins un agent actif."); return; }
  // Dès sa première demande, la conversation garde ses équipes, même si le projet en change par défaut.
  activeThread.teamIds ??= selectedTeams(library, space, activeThread).map(({ id }) => id);
  const target = members.find(({ id }) => id === activeThread.targetAgentId);
  const permissions = permissionsFor(space, activeThread.project.root);
  const history = transmittedTurns(activeThread).flatMap((item) => [
    { role: "user", text: item.message.slice(0, 2400) },
    { role: "assistant", text: [
      String(item.result?.final ?? item.result?.summary ?? item.exchanges?.at(-1)?.text ?? item.error ?? "Exécution interrompue, aucun résultat final disponible."),
      ...(item.clarifications ?? []).filter((clarification) => clarification.answerText).map((clarification) => `${clarification.text} — ${clarification.answerText}`),
    ].join("\n").slice(0, 2400) },
  ]);
  const turn = { message: request, mode: "team", ...boundedRun(Number(maxCalls.value), Number(maxCycles.value), runLimits) };
  turn.consoleEntries = [];
  turn.spaceId = space.id;
  turn.team = { canWrite: permissions.write, ...(resumed ? { requestKind: resumed.team.requestKind, changedFiles: resumePayload(resumed).changedFiles, ...(resumed.team.proposalId ? { proposalId: resumed.team.proposalId } : {}) } : {}), items: [], missions: [], agents: {}, colors: Object.fromEntries(members.map(({ id, color }) => [id, color])) };
  turn.teams = teamSnapshot(config, members);
  if (target) turn.target = [target.name, ...(turn.teams.length > 1 ? [target.team.name] : [])].join(" · ");
  if (resumed) turn.resumed = true;
  // Une reprise garde la présentation de la demande d'origine.
  if (form) Object.assign(turn, { title: form.title, guided: form.guided });
  else if (resumed?.guided) Object.assign(turn, { title: resumed.title, guided: resumed.guided });
  if (resumed?.sessionId) turn.sessionId = resumed.sessionId;
  turn.state = "running";
  turn.startedAt = new Date().toISOString();
  activeThread.turns.push(turn);
  if (activeThread.turns.length === 1) activeThread.title = titleFromMessage(turn.title ?? turn.message);
  const data = {
    projectId: activeThread.project.id, workspacePath: activeThread.project.path ?? "", message: turn.message, history, mode: turn.mode,
    maxCalls: turn.maxCalls, maxCycles: turn.maxCycles, permissions, ...teamPayload(config, members), ...(target ? { targetAgentId: target.id } : {}),
    ...(resumed?.team.items?.length ? { resume: resumePayload(resumed) } : {}), ...(supportsSessions && resumed && sessionIdOf(resumed) ? { sessionId: sessionIdOf(resumed) } : {}),
    space: spacePayload(space),
  };
  const controller = new AbortController();
  activeRequest = controller;
  if (form) {
    builder.rememberAnswers(space, form);
    saveSpacesNow();
    delete activeThread.promptDraft;
    showInputMode(false);
  } else if (!resumed) input.value = "";
  setNotice(joinedNotice);
  resetActivity();
  byId("activity-summary").textContent = "Démarrage…";
  renderWorkspace();
  render();
  scrollToBottom();
  function receive(record) {
    if (record.type === "debug") { logDebug(record, turn); return; }
    if (record.type === "session") turn.sessionId = record.id;
    if (record.type === "progress") addProgress(turn, record);
    if (record.type === "progress" && record.kind === "step") byId("activity-summary").textContent = record.text;
    if (record.type.startsWith("team.")) receiveTeam(record, turn);
    if (record.type === "agent.call") {
      turn.agents ??= {};
      turn.agents[record.agent?.id ?? record.provider] = { ...(record.agent ? { name: record.agent.name, team: record.agent.team, extraInstructions: record.agent.instructions } : {}), provider: record.provider, role: record.role?.name, instructions: record.role?.instructions, requestedModel: record.model, usedModels: [] };
      logAgent(record.provider, `${record.agent ? `${record.agent.name} · ` : ""}${record.role ? `Rôle : ${record.role.name} · ` : ""}Modèle demandé : ${record.model || providerDefault}`, "info", turn);
    }
    if (record.type === "agent.model") {
      turn.agents?.[record.agentId ?? record.provider]?.usedModels.push(record.model);
      logAgent(record.provider, `Modèle utilisé : ${record.model}`, "info", turn);
    }
    if (record.type === "agent.retry") {
      const wait = `${record.delayMs / 1000} s`;
      logAgent(record.provider, `${record.errorCode} · relance ${record.retry}/${record.maxRetries} dans ${wait}`, "error", turn);
      byId("activity-summary").textContent = `${record.provider} · relance ${record.retry}/${record.maxRetries} dans ${wait}`;
      setLive(turn, { waiting: `Connexion ou délai perdu : relance ${record.retry} sur ${record.maxRetries} de ${record.provider}, ${wait} après l’échec.` });
      updateProgress(turn);
    }
    if (record.type === "context") {
      turn.context = record;
      showContext(record);
    }
    if (record.type === "question") {
      turn.question = { ...record.question, provider: record.provider, role: record.role, agentName: record.agentName };
      turn.questionAnswered = false;
      setLive(turn, { waiting: "answer" });
      turn.clarifications ??= [];
      turn.clarifications.push({ ...turn.question });
      byId("activity-summary").textContent = `Question posée par ${record.agentName ?? record.provider} · réponse requise · ${record.calls} appel(s)`;
      render();
    }
    if (record.type === "question.answered") {
      turn.questionAnswered = true;
      startTask(turn, "Votre réponse est prise en compte");
      turn.questionAnswerText = `Votre réponse : ${[...record.answer.values.filter((value) => value !== "__other__"), ...(record.answer.other ? [record.answer.other] : [])].join(", ")}`;
      const clarification = turn.clarifications?.find((item) => item.id === record.questionId);
      if (clarification) clarification.answerText = turn.questionAnswerText;
      render();
    }
    if (record.type === "result") {
      turn.result = record.result;
      if (turn.result.proposal) proposalViews.delete(turn.result.proposal.id);
    }
    if (record.type === "error") {
      turn.error = record.message;
      turn.projectLockRetained = record.projectLockRetained === true;
      if (record.diagnostic) {
        const diagnostic = record.diagnostic;
        const who = diagnostic.provider === "Codex" || diagnostic.provider === "Claude" ? diagnostic.provider : undefined;
        const where = diagnostic.stage ? `${diagnostic.stage} · ` : "";
        const duration = typeof diagnostic.timeoutMs === "number" ? ` · délai ${diagnostic.timeoutMs} ms` : "";
        const exit = typeof diagnostic.exitCode === "number" ? ` · code processus ${diagnostic.exitCode}` : "";
        const termination = diagnostic.launcherTermination === "confirmed" ? " · arrêt confirmé"
          : diagnostic.launcherTermination === "unconfirmed" ? " · arrêt non confirmé" : "";
        const alreadyLogged = turn.consoleEntries?.some((entry) => entry.kind === "error");
        if (who && alreadyLogged && termination) logAgent(who, `Processus lanceur${termination}`, "error", turn);
        else if (who && !alreadyLogged) logAgent(who, `${where}${diagnostic.code ?? "Échec"}${duration}${exit}${termination}`, "error", turn);
      }
    }
    if (record.report) {
      turn.report = record.report;
      turn.state = record.report.status !== "succeeded" ? record.report.status : turn.result?.status === "partial" ? "partial" : "completed";
      turn.completedAt = new Date().toISOString();
      showReport(record.report);
      if (turn.projectLockRetained) byId("activity-summary").textContent = "Projet verrouillé après arrêt non confirmé · redémarrez Orcheflow.";
    }
    touchConversation();
    if (record.type === "result") { render(); showFinal(); }
  }

  try {
    turn.filesBefore = await folderSnapshot();
    touchConversation();
    const response = await fetch("/api/run", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(data), signal: controller.signal,
    });
    if (!response.ok) throw new Error((await response.json()).message);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      pending += value;
      const lines = pending.split("\n");
      pending = lines.pop();
      for (const line of lines) if (line) receive(JSON.parse(line));
    }
    if (!turn.result && !turn.error) throw new Error("La connexion s’est fermée avant la réponse finale.");
  } catch (error) {
    turn.error = controller.signal.aborted ? "Interruption demandée." : error.message;
    turn.state = controller.signal.aborted ? "interrupted" : "failed";
  } finally {
    if (!turn.report && !turn.result) {
      byId("activity-summary").textContent = turn.error || (controller.signal.aborted
        ? "Arrêt demandé au serveur." : "Exécution interrompue.");
    }
    activeRequest = undefined;
    if (controller.signal.aborted && turn.sessionId) stoppingSessions.add(turn.sessionId);
    if (turn.state === "running") turn.state = turn.result ? "completed" : controller.signal.aborted ? "interrupted" : "failed";
    turn.completedAt = new Date().toISOString();
    const before = new Map((turn.filesBefore ?? []).map((file) => [file.path, `${file.size}:${file.modifiedAt}`]));
    // Le relevé des fichiers est accessoire : son échec ne doit jamais cacher la réponse.
    const after = await folderSnapshot().catch(() => []);
    turn.fileReferences = after.filter((file) => before.get(file.path) !== `${file.size}:${file.modifiedAt}`).map((file) => file.path);
    delete turn.filesBefore;
    if (turn.result) {
      space.memory = rememberRun(space.memory, {
        // Le titre de la conversation peut venir d'un autre projet; la demande, non.
        date: new Date().toLocaleDateString("sv-SE"), title: titleFromMessage(turn.title ?? turn.message),
        status: { succeeded: "terminé", completed: "terminé", partial: "partiellement satisfait", failed: "échec" }[turn.state] ?? turn.state,
        summary: turn.result.final,
      });
      saveSpacesNow();
    }
    touchConversation();
    render();
    renderWorkspace();
    if (turn.result) showFinal();
    await refreshFiles();
    input.focus({ preventScroll: true });
    await syncSessions();
    // Une relecture de la session peut redessiner le fil : la raison de l'arrêt reste à l'écran.
    if (turn === activeThread?.turns.at(-1)) showFinal();
  }
}

byId("composer").addEventListener("submit", submit);
const copyDiagnostic = (turn) => copyText(diagnosticText(turn), "Diagnostic copié.", "Copie impossible. Sélectionnez le texte des consoles.");
async function copyText(text, done, failed) {
  let copied = false;
  try { await navigator.clipboard.writeText(text); copied = true; }
  catch {
    // Certains navigateurs intégrés refusent l'API : repli sur une sélection temporaire.
    const field = node("textarea"); field.value = text; field.className = "visually-hidden";
    document.body.append(field); field.select();
    copied = document.execCommand("copy");
    field.remove();
  }
  setNotice(copied ? done : failed);
}
input.addEventListener("input", () => { syncControls(); adviseLater(); });
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    byId("composer").requestSubmit();
  }
});
byId("prompt-builder").addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.defaultPrevented) return;
  if (event.ctrlKey || event.metaKey) { event.preventDefault(); byId("composer").requestSubmit(); }
  // Entrée dans un champ court n'envoie pas une demande inachevée.
  else if (event.target.matches("input")) event.preventDefault();
});
byId("mode-free").onclick = () => switchInputMode(false);
byId("mode-guided").onclick = byId("start-guided").onclick = () => switchInputMode(true);
projectSelect.addEventListener("change", selectProject);
/** Ouvre le sélecteur Windows et ajoute le dossier choisi à la liste. */
async function pickFolder() {
  const response = await fetch("/api/projects/pick", { method: "POST" });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message);
  return data.project ? addFolder(data.project) : undefined;
}

function addFolder({ id, name, root }) {
  let option = [...projectSelect.options].find((item) => item.value === id);
  if (!option) { option = new Option(name, id); projectSelect.add(option); }
  option.dataset.root = root;
  return { id, name, root };
}

/** Retrouve un dossier enregistré par son chemin, car les identifiants changent à chaque démarrage du serveur. */
async function restoreFolder(root) {
  const known = [...projectSelect.options].find((option) => option.dataset.root?.toLocaleLowerCase() === root.toLocaleLowerCase());
  return known ? { id: known.value, name: known.textContent, root: known.dataset.root }
    : addFolder((await apiPost("/api/projects/register", { root })).project);
}

pickProject.addEventListener("click", async () => {
  if (activeRequest || pickingProject) return;
  pickingProject = true;
  pickProject.setAttribute("aria-busy", "true");
  setNotice("Choisissez le dossier dans la fenêtre Windows.");
  syncControls();
  try {
    const folder = await pickFolder();
    if (folder) {
      projectSelect.value = folder.id;
      if (activeThread) activeThread.project = { ...folder, path: "" };
      selectProject();
      saveConversationsNow();
    }
    setNotice();
  } catch (error) {
    setNotice(error.message || "Impossible d’ouvrir le sélecteur de dossiers.");
  } finally {
    pickingProject = false;
    pickProject.removeAttribute("aria-busy");
    syncControls();
    pickProject.focus();
  }
});
for (const [key, control] of Object.entries(settingControls)) {
  control.addEventListener("change", () => {
    saveSettings({ [key]: control.value });
  });
}
byId("new").onclick = () => {
  startConversation();
  input.value = "";
  setNotice();
  render();
  resetActivity();
  input.focus();
};
searchInput.addEventListener("input", () => { historyList(); syncControls(); });
byId("new-space").onclick = () => editSpace();
byId("change-workspace").onclick = changeFolder;
byId("open-workspace").onclick = async () => {
  const folder = currentFolder();
  if (!folder?.id || activeRequest) return;
  try { await apiPost("/api/folders/open", { projectId: folder.id, path: folder.path ?? "" }); }
  catch (error) { setNotice(error.message); }
};
byId("refresh-files").onclick = refreshFiles;
byId("up-folder").onclick = () => {
  const parts = (activeThread?.project?.path ?? "").split(/[\\/]/).filter(Boolean);
  parts.pop(); selectWorkspacePath(parts.join("/"));
};
byId("create-folder").onclick = async () => {
  if (!activeThread?.project?.id || activeRequest) return;
  const name = window.prompt("Nom du nouveau sous-dossier");
  if (!name?.trim()) return;
  try {
    await apiPost("/api/folders/create", { projectId: activeThread.project.id, path: activeThread.project.path ?? "", name: name.trim() });
    await refreshFiles();
    setNotice("Sous-dossier créé.");
  } catch (error) { setNotice(error.message); }
};
byId("file-explorer").addEventListener("toggle", refreshFiles);
byId("stop").onclick = () => activeRequest?.abort();
for (const button of document.querySelectorAll("[data-prompt]")) {
  button.onclick = () => { input.value = button.dataset.prompt; syncControls(); adviseLater(); input.focus(); };
}

try {
  const { createPromptBuilder, hasAnswers, rememberAnswers } = await import("/prompt-builder.js");
  builder = { hasAnswers, rememberAnswers, ...createPromptBuilder({
    host: byId("prompt-builder"), storage, dom: { node, textButton, named, configField, configRow, formActions, submitButton, configMessage },
    getDraft: () => draftOwner()?.promptDraft, getSpace: teamSpace, getFreeText: () => input.value, moveFreeText() { const text = input.value; input.value = ""; return text; }, onChange: draftChanged,
    copyText: (text) => copyText(text, "Prompt copié.", "Copie impossible. Sélectionnez le texte du prompt."),
    openLibrary: () => openConfig("templates"),
    useTemplate(id) { switchInputMode(true, id); byId("config-dialog").close(); },
  }) };
  byId("input-modes").hidden = byId("start-guided").hidden = false;
  const [{ createTeamAdvisor, skillLabels }, { teamAgents }] = await Promise.all([import("/team-advisor.js"), import("/team-recommender.js")]);
  providerSkills = skillLabels;
  advisor = createTeamAdvisor({
    bar: byId("team-advice"), dialog: byId("team-advice-dialog"),
    dom: { node, textButton, named, configField, formActions, submitButton, spaceIcon, agentDot, createPicker, providerText: (agent) => { const provider = actualProvider(agent, availableProviders); return provider === agent.provider ? provider : `${provider} (remplace ${agent.provider})`; } },
    getState() {
      const owner = draftOwner();
      if (!supportsTeams || !owner || spaceOf(activeThread)?.archived || activeSpace?.archived) return undefined;
      const text = input.value.trim();
      return { config, library, request: guided ? builder.request() : text ? { text, templates: builder.templates() } : undefined,
        projectTeamIds: teamSpace()?.teamIds ?? [], currentTeamIds: chosenTeams().map(({ id }) => id), joined: Boolean(currentSpace()), started: Boolean(activeThread?.turns.length), hidden: choice().hideTeamAdvice };
    },
    setHidden(hidden) { choice().hideTeamAdvice = hidden; if (activeThread) saveConversationsNow(); },
    adopt: adoptTeam,
    saveTeam(values, members, adopted) {
      const problem = teamProblem(library, values);
      if (problem) return problem;
      const now = new Date().toISOString(); const id = newId();
      if (!changeLibrary((next) => { next.teams.push(createTeam({ ...values, agents: teamAgents(config, members, now, newId) }, now, id)); }) || (adopted && !adoptTeam(id))) return "Enregistrement impossible : le stockage local est indisponible ou plein.";
      setNotice(`Équipe « ${values.name} » enregistrée${adopted ? " et choisie pour cette conversation" : ""}. Elle se modifie dans Configuration > Équipes.`);
      return undefined;
    },
  });
} catch { /* Un serveur plus ancien ne fournit pas l'assistant : la saisie libre reste utilisable. */ }

try {
  const response = await fetch("/api/projects");
  if (!response.ok) throw new Error();
  const server = await response.json();
  projectSelect.replaceChildren(...server.projects.map(({ id, name, root }) => {
    const option = new Option(name, id); option.dataset.root = root; return option;
  }));
  pickProject.hidden = !server.canPickFolder;
  demoMode = server.demo === true;
  sensitiveNames = server.sensitiveNames;
  modelPattern = server.modelPattern;
  canListModels = server.canListModels === true;
  if (server.defaultRoles) {
    defaultRoles = server.defaultRoles;
    config = storage && loadConfig(storage);
    if (config) {
      if (refreshDefaultRoles(config, defaultRoles)) saveConfig(storage, config);
    } else {
      const now = new Date().toISOString();
      config = createConfig(server.defaultRoles, now);
      migrateRoleNames(config, [...conversations, ...spaces], now, newId);
      if (storage) { saveConfig(storage, config); saveSpacesNow(); saveConversationsNow(); }
    }
  }
  supportsPermissions = server.supportsPermissions === true;
  supportsSessions = server.supportsSessions === true;
  runLimits = server.runLimits;
  availableProviders = server.availableProviders;
  supportsTeams = server.supportsTeams === true && Array.isArray(server.defaultTeams) && Boolean(config);
  if (supportsTeams) {
    const now = new Date().toISOString();
    library = (storage && loadLibrary(storage)) ?? createLibrary();
    const received = refreshDefaultTeams(library, server.defaultTeams, config, now, newId);
    const migrated = migrateTeams(config, library, spaces, conversations, now, newId);
    // La bibliothèque d'abord : un projet ne désigne jamais une équipe absente. Un échec sera repris au prochain démarrage.
    if ((received || migrated) && saveLibraryNow() && migrated && saveSpacesNow()) saveConversationsNow();
  }
  for (const space of spaces) {
    try {
      const folder = await restoreFolder(space.folder.root);
      const check = await fetch(`/api/files?projectId=${encodeURIComponent(folder.id)}&path=`);
      space.folder = folder;
      space.folderMissing = !check.ok;
    } catch { space.folderMissing = true; }
    await syncPermissions(space);
  }
  if (demoMode) byId("mode-label").textContent = "Démonstration · agents simulés";
  for (const thread of conversations) {
    if (thread.turns.some((turn) => turn.state === "running")) {
      for (const turn of thread.turns.filter((item) => item.state === "running")) {
        turn.state = "interrupted";
        turn.error = "Cette exécution a été interrompue lorsque l’interface s’est fermée. Elle n’a pas été relancée.";
        turn.completedAt = thread.updatedAt;
        delete turn.filesBefore;
      }
      thread.updatedAt = new Date().toISOString();
    }
    try {
      const { id, root } = await restoreFolder(thread.project.root);
      Object.assign(thread.project, { id, root });
      const check = await fetch(`/api/files?projectId=${encodeURIComponent(thread.project.id)}&path=${encodeURIComponent(thread.project.path ?? "")}`);
      thread.workspaceMissing = !check.ok;
    } catch { thread.workspaceMissing = true; }
  }
  if (conversations.length) activateConversation([...conversations].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0]);
  else { projectSelect.selectedIndex = 0; startConversation(selectedProject()); }
  saveConversationsNow();
  if (!config) setNotice(restartNotice);
  // Une seule fois. Ensuite, la liste ne change que sur demande.
  else if (canListModels && !config.codexImported) importCodexModels().catch(() => {});
} catch {
  setNotice("Impossible de charger les projets. Vérifiez que le serveur Orcheflow est démarré.");
}
