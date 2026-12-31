import { loadConversations, saveConversations, titleFromMessage } from "/conversation-store.js";

const byId = (id) => document.getElementById(id);
const stageConfig = [
  ["Generator", "Générer", "Codex", "Ex. proposer trois pistes concrètes"],
  ["Critic", "Critiquer", "Claude", "Ex. vérifier les risques et les cas limites"],
  ["Reviser", "Réviser", "Codex", "Ex. produire un plan d’action court"],
];
const projectSelect = byId("project");
const pickProject = byId("pick-project");
const input = byId("message");
const searchInput = byId("conversation-search");
const strategy = byId("strategy");
const codexRole = byId("codex-role");
const claudeRole = byId("claude-role");
const rounds = byId("rounds");
const dialogueMode = byId("dialogue-mode");
const maxCalls = byId("max-calls");
const maxCycles = byId("max-cycles");
const writeConsent = byId("allow-codex-write");
const roles = new Map();
let storage;
try { storage = window.localStorage; } catch { storage = undefined; }
let conversations = storage ? loadConversations(storage) : [];
const projectRoles = new Map();
let roleBriefs = new Map();
let activeThread;
let activeRequest;
let pickingProject = false;
let demoMode = false;
let persistWarningShown = false;

function saveConversationsNow() {
  if (!storage || !saveConversations(storage, conversations)) {
    if (!persistWarningShown) setNotice("Le stockage local est indisponible ou plein. Exportez vos échanges importants avant de fermer l’onglet.");
    persistWarningShown = true;
    return;
  }
  persistWarningShown = false;
}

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

for (const [stage, label, defaultProvider, placeholder] of stageConfig) {
  const card = node("div", undefined, "role");
  const title = node("label", label);
  title.htmlFor = stage;
  const select = node("select");
  select.id = stage;
  for (const provider of ["Codex", "Claude"]) select.add(new Option(provider, provider));
  select.value = defaultProvider;
  const details = node("details");
  const note = node("textarea");
  note.maxLength = 1200;
  note.rows = 2;
  note.placeholder = placeholder;
  note.setAttribute("aria-label", `Consigne pour ${label.toLowerCase()}`);
  details.append(node("summary", "Ajouter une consigne"), note);
  card.append(title, select, details);
  byId("roles").append(card);
  roles.set(stage, { select, note });
  card.addEventListener("change", saveSettings);
}

function getRoles() {
  const settings = { providers: {}, notes: {} };
  for (const [stage, { select, note }] of roles) {
    settings.providers[stage] = select.value;
    settings.notes[stage] = note.value;
  }
  return settings;
}

function saveSettings() {
  const settings = {
    ...getRoles(), mode: strategy.value, dialogueMode: dialogueMode.value, rounds: rounds.value, maxCalls: maxCalls.value, maxCycles: maxCycles.value,
    roles: { Codex: codexRole.value, Claude: claudeRole.value },
  };
  projectRoles.set(projectSelect.value, settings);
  if (activeThread) { activeThread.settings = settings; touchConversation(activeThread); }
}

function showStrategy() {
  strategy.querySelector('option[value="autonomous"]').hidden = demoMode;
  byId("dialogue-settings").hidden = strategy.value !== "dialogue";
  byId("roles").hidden = strategy.value !== "workflow";
  byId("autonomous-settings").hidden = strategy.value !== "autonomous";
  const autonomousDialogue = strategy.value === "dialogue" && dialogueMode.value === "autonomous";
  byId("rounds-label").hidden = autonomousDialogue;
  rounds.hidden = autonomousDialogue;
  byId("max-calls-setting").hidden = !autonomousDialogue;
  const autonomous = strategy.value === "autonomous";
  writeConsent.closest("label").hidden = demoMode || strategy.value === "workflow";
  byId("write-consent-title").textContent = autonomous
    ? "Autoriser Claude à créer et modifier les fichiers de ce projet"
    : "Autoriser Codex à modifier ce projet pour ce tour";
  byId("write-consent-help").textContent = autonomous
    ? "Claude pourra modifier ce workspace pendant la réalisation et les corrections. Orcheflow lancera les scripts npm déclarés."
    : "Sans cette autorisation, Codex reste en lecture seule. Claude reste en lecture seule.";
  if (strategy.value === "workflow") writeConsent.checked = false;
}

function showRoleBriefs() {
  for (const [field, target] of [[codexRole, "codex-brief"], [claudeRole, "claude-brief"]]) {
    byId(target).textContent = roleBriefs.get(field.value.trim().toLocaleLowerCase("fr")) ??
      "Le prompt suivra le rôle que vous indiquez.";
  }
}

function setNotice(message = "") {
  byId("notice").textContent = message;
  byId("notice").hidden = !message;
}

function syncControls() {
  const running = Boolean(activeRequest);
  const locked = running || pickingProject;
  const available = Boolean(activeThread);
  byId("send").disabled = locked || !available || !input.value.trim();
  if (activeThread?.workspaceMissing) byId("send").disabled = true;
  byId("stop").hidden = !running;
  byId("new").disabled = locked || !available;
  projectSelect.disabled = locked || !available;
  pickProject.disabled = locked;
  byId("change-workspace").disabled = locked;
  byId("open-workspace").disabled = locked || !activeThread?.project?.id || activeThread?.workspaceMissing;
  for (const id of ["up-folder", "create-folder", "refresh-files"]) byId(id).disabled = locked || !activeThread?.project?.id || activeThread?.workspaceMissing;
  input.disabled = locked;
  writeConsent.disabled = locked;
  for (const control of [strategy, dialogueMode, codexRole, claudeRole, rounds, maxCalls, maxCycles]) control.disabled = locked;
  if (strategy.value === "dialogue" && (!codexRole.value.trim() || !claudeRole.value.trim())) {
    byId("send").disabled = true;
  }
  for (const { select, note } of roles.values()) {
    select.disabled = locked;
    note.disabled = locked;
  }
  for (const button of byId("threads").querySelectorAll("button")) button.disabled = locked;
}

function historyList() {
  const list = byId("threads");
  list.replaceChildren();
  const query = searchInput.value.trim().toLocaleLowerCase("fr");
  const ordered = [...conversations].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  for (const thread of ordered.filter((item) => !query || `${item.title} ${item.project?.name ?? ""} ${item.turns.map((turn) => turn.message).join(" ")}`.toLocaleLowerCase("fr").includes(query))) {
    const row = node("div", undefined, "thread-row");
    const button = node("button", thread.title || "Nouvelle conversation", "thread");
    button.type = "button";
    button.title = `${thread.title} · ${thread.project?.name ?? "Projet"}`;
    if (thread === activeThread) button.setAttribute("aria-current", "true");
    button.onclick = () => activateConversation(thread);
    const rename = node("button", "Renommer", "thread-action"); rename.type = "button"; rename.title = "Renommer la conversation";
    rename.onclick = () => {
      const title = window.prompt("Nom de la conversation", thread.title);
      if (title?.trim()) { thread.title = title.trim().slice(0, 100); touchConversation(thread); render(); }
    };
    const remove = node("button", "Supprimer", "thread-action"); remove.type = "button"; remove.title = "Supprimer la conversation";
    remove.onclick = () => {
      if (!window.confirm(`Supprimer la conversation « ${thread.title} » ? Les fichiers du projet ne seront pas supprimés.`)) return;
      conversations = conversations.filter((item) => item !== thread);
      if (thread === activeThread) activeThread = undefined;
      if (!activeThread && conversations.length) activateConversation([...conversations].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0]);
      else if (!activeThread) startConversation(selectedProject());
      saveConversationsNow(); render();
    };
    row.append(button, rename, remove);
    list.append(row);
  }
}

function touchConversation(thread = activeThread) {
  if (!thread) return;
  thread.updatedAt = new Date().toISOString();
  saveConversationsNow();
}

function renderAgentConsoles(turn = activeThread?.turns.at(-1)) {
  for (const provider of ["Codex", "Claude"]) {
    const target = byId(`console-${provider}`);
    const entries = (turn?.consoleEntries ?? []).filter((entry) => entry.provider === provider).slice(-80);
    target.replaceChildren(...entries.map((entry) => {
      const line = node("li", `${entry.time} · ${entry.text}`);
      if (entry.kind === "error") line.dataset.kind = "error";
      return line;
    }));
  }
}

function logAgent(provider, text, kind = "info", turn = activeThread?.turns.at(-1)) {
  if (!turn || !["Codex", "Claude"].includes(provider)) return;
  turn.consoleEntries ??= [];
  turn.consoleEntries.push({ provider, time: new Date().toLocaleTimeString(), text, kind });
  if (turn.consoleEntries.length > 160) turn.consoleEntries.splice(0, turn.consoleEntries.length - 160);
  if (turn === activeThread?.turns.at(-1)) renderAgentConsoles(turn);
  touchConversation(turn === activeThread?.turns.at(-1) ? activeThread : undefined);
}

function render() {
  const messages = byId("messages");
  messages.replaceChildren();
  const turns = activeThread?.turns ?? [];
  byId("welcome").hidden = turns.length > 0;
  for (const turn of turns) {
    const user = node("article", undefined, "message user");
    user.append(node("span", "Vous", "message-label"), node("p", turn.message));
    if (turn.mode === "dialogue" || turn.mode === "autonomous-dialogue") {
      messages.append(user);
      for (const exchange of turn.exchanges) {
        const bubble = node("article", undefined, `message agent ${exchange.provider === "Claude" ? "claude" : "codex"}`);
        const phase = exchange.isFinal ? "Synthèse" : `Tour ${exchange.round}`;
        bubble.append(node("span", `${exchange.provider} · ${exchange.role} · ${phase}`, "message-label"), node("p", exchange.text));
        messages.append(bubble);
      }
      if (!turn.result && !turn.error) {
        const pending = turn.pending;
        const bubble = node("article", undefined, `message agent pending ${pending?.provider === "Claude" ? "claude" : "codex"}`);
        bubble.append(node("span", pending ? `${pending.provider} · ${pending.role}` : "Dialogue", "message-label"),
          node("p", pending ? "Réponse en préparation…" : "Démarrage…"));
        messages.append(bubble);
      }
      for (const clarification of turn.clarifications ?? []) {
        const card = node("section", undefined, "clarification-history");
        card.append(node("strong", `Question de ${clarification.provider} · ${clarification.role}`), node("p", clarification.text));
        if (clarification.answerText) card.append(node("p", clarification.answerText, "muted"));
        else if (turn.question?.id === clarification.id && !turn.questionAnswered && !turn.error) card.append(questionForm(turn));
        messages.append(card);
      }
      if (turn.result) {
        const answer = node("article", undefined, "message assistant");
        const statusLabel = { complete: "Critères satisfaits", "no-progress": "Arrêt faute de progrès", "limit-reached": "Plafond atteint" }[turn.result.status] ?? "Dialogue terminé";
        answer.append(node("span", `Orcheflow · ${statusLabel}`, "message-label"), node("p", turn.result.final));
        if (turn.result.criteria?.length) answer.append(node("pre", JSON.stringify(turn.result.criteria, null, 2)));
        if (turn.fileReferences?.length) answer.append(node("p", `Fichiers créés ou modifiés pendant cette exécution : ${turn.fileReferences.join(", ")}`, "muted"));
        answer.append(node("p", `${turn.result.calls} appel(s)`));
        messages.append(answer);
      }
      if (turn.error) messages.append(node("p", turn.error, "notice"));
      continue;
    }
    const assistant = node("article", undefined, "message assistant");
    assistant.append(node("span", "Orcheflow", "message-label"));
    if (turn.result) {
      if (turn.mode === "autonomous") {
        assistant.append(node("p", turn.result.summary));
        const brief = node("details");
        brief.append(node("summary", "Cadrage, critères et hypothèses"), node("pre", JSON.stringify(turn.result.brief, null, 2)));
        assistant.append(brief);
        if (turn.result.review) {
          const review = node("details");
          review.append(node("summary", "Revue du produit"), node("pre", JSON.stringify(turn.result.review, null, 2)));
          assistant.append(review);
        }
        const checks = node("details");
        checks.append(node("summary", `Vérifications · ${turn.result.checks.length}`), node("pre", JSON.stringify(turn.result.checks, null, 2)));
        assistant.append(checks);
        assistant.append(node("p", `Cycles de correction : ${turn.result.correctionCycles} · Appels agents : ${turn.result.totalCalls}`));
        if (turn.fileReferences?.length) assistant.append(node("p", `Fichiers créés ou modifiés : ${turn.fileReferences.join(", ")}`, "muted"));
        for (const limitation of turn.result.limitations) assistant.append(node("p", limitation, "muted"));
        messages.append(user, assistant);
        continue;
      }
      assistant.append(node("p", turn.result.final));
      for (const [label, value] of [["Proposition initiale", turn.result.initial], ["Évaluation critique", turn.result.review]]) {
        const detail = node("details");
        detail.append(node("summary", label), node("div", value));
        assistant.append(detail);
      }
      if (turn.fileReferences?.length) assistant.append(node("p", `Fichiers créés ou modifiés : ${turn.fileReferences.join(", ")}`, "muted"));
    } else {
      assistant.append(node("p", turn.error ?? "Équipe au travail…"));
    }
    messages.append(user, assistant);
  }
  historyList();
  syncControls();
  saveConversationsNow();
  byId("chat-scroll").scrollTop = byId("chat-scroll").scrollHeight;
}

function questionForm(turn) {
  const form = node("form", undefined, "clarification");
  form.append(node("strong", `Question de ${turn.question.provider} · ${turn.question.role}`));
  form.append(node("p", turn.question.text));
  if (turn.question.kind === "free") {
    const field = node("textarea"); field.name = "free"; field.maxLength = 1200; field.required = true;
    form.append(field);
  } else {
    for (const [index, option] of turn.question.options.entries()) {
      const label = node("label");
      const field = node("input"); field.type = turn.question.kind === "single" ? "radio" : "checkbox";
      field.name = "choice"; field.value = option; field.required = turn.question.kind === "single" && index === 0;
      label.append(field, document.createTextNode(option)); form.append(label);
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

function startConversation(project = selectedProject()) {
  if (!project?.root) { setNotice("Choisissez un dossier avant de créer une conversation."); return; }
  const now = new Date().toISOString();
  const thread = { id: newId(), title: "Nouvelle conversation", createdAt: now, updatedAt: now, project: { ...project, path: "" }, settings: {}, turns: [], state: "idle" };
  conversations.unshift(thread);
  activateConversation(thread);
  saveConversationsNow();
}

function activateConversation(thread) {
  activeThread = thread;
  if (thread.project?.id && [...projectSelect.options].some((option) => option.value === thread.project.id)) projectSelect.value = thread.project.id;
  const settings = thread.settings ?? projectRoles.get(projectSelect.value);
  for (const [stage, , defaultProvider] of stageConfig) {
    roles.get(stage).select.value = settings?.providers?.[stage] ?? defaultProvider;
    roles.get(stage).note.value = settings?.notes?.[stage] ?? "";
  }
  strategy.value = demoMode && settings?.mode === "autonomous" ? "dialogue" : settings?.mode ?? "dialogue";
  codexRole.value = settings?.roles?.Codex ?? codexRole.defaultValue;
  claudeRole.value = settings?.roles?.Claude ?? claudeRole.defaultValue;
  rounds.value = settings?.rounds ?? "2";
  dialogueMode.value = settings?.dialogueMode ?? "manual";
  maxCalls.value = settings?.maxCalls ?? "6";
  maxCycles.value = settings?.maxCycles ?? "2";
  showStrategy(); showRoleBriefs();
  input.value = "";
  setNotice(thread.workspaceMissing ? `Le dossier sauvegardé n’est plus disponible : ${thread.project.root}. Choisissez un nouveau dossier.` : "");
  renderWorkspace();
  render();
  resetActivity();
  refreshFiles();
}

function renderWorkspace() {
  const project = activeThread?.project;
  const display = project?.root ? [project.root, project.path].filter(Boolean).join(project.root.includes("\\") ? "\\" : "/") : "Dossier indisponible";
  byId("workspace-path").textContent = display;
  byId("workspace-path").title = display;
  byId("workspace-path").setAttribute("aria-label", `Dossier de travail : ${display}`);
  byId("open-workspace").disabled = !project?.id || activeThread?.workspaceMissing || Boolean(activeRequest);
  byId("change-workspace").hidden = pickProject.hidden;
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
}

function resetActivity(selectedTurn = activeThread?.turns.at(-1)) {
  showContext(selectedTurn?.context);
  renderAgentConsoles(selectedTurn);
  if ((selectedTurn?.mode ?? strategy.value) === "dialogue") {
    const count = selectedTurn?.mode === "autonomous-dialogue"
      ? Math.ceil((selectedTurn.maxCalls ?? Number(maxCalls.value)) / 2)
      : selectedTurn?.rounds ?? Number(rounds.value);
    const rows = [];
    for (let round = 1; round <= count; round++) {
      for (const provider of ["Codex", "Claude"]) {
        const row = node("li", `Tour ${round} · ${provider} · En attente`);
        row.id = `dialogue-${round}-${provider}`;
        rows.push(row);
      }
    }
    byId("activity").replaceChildren(...rows);
    for (const exchange of selectedTurn?.exchanges ?? []) showDialogueTurn(exchange, true);
    if (selectedTurn?.report) showReport(selectedTurn.report);
    else byId("activity-summary").textContent = selectedTurn?.error ?? "Aucune exécution en cours.";
    return;
  }
  if ((selectedTurn?.mode ?? strategy.value) === "autonomous") {
    byId("activity").replaceChildren();
    byId("activity-summary").textContent = selectedTurn?.error ?? selectedTurn?.product?.summary ?? "Aucune exécution en cours.";
    return;
  }
  byId("activity").replaceChildren(...stageConfig.map(([stage, label]) => {
    const row = node("li", `${label} · En attente`);
    row.id = `status-${stage}`;
    return row;
  }));
  const report = selectedTurn?.report;
  if (report) {
    for (const stage of report.stages) {
      applyEvent({
        type: stage.status === "succeeded" ? "stage.succeeded" : "stage.failed",
        stage: stage.stage, provider: stage.provider, durationMs: stage.durationMs,
      });
    }
    showReport(report);
  } else {
    byId("activity-summary").textContent = "Aucune exécution en cours.";
  }
}

function showDialogueTurn(event, completed) {
  const row = byId(`dialogue-${event.round}-${event.provider}`);
  if (!row) return;
  row.dataset.status = completed ? "done" : "active";
  row.textContent = `Tour ${event.round} · ${event.provider} · ${completed ? `${event.durationMs} ms` : "En cours"}`;
}

function applyEvent(event) {
  const row = byId(`status-${event.stage}`);
  const role = stageConfig.find(([stage]) => stage === event.stage);
  if (!row || !role) return;
  const label = `${role[1]} · ${event.provider}`;
  if (event.type === "stage.started") {
    row.dataset.status = "active";
    row.textContent = `${label} · En cours`;
    byId("activity-summary").textContent = "Workflow en cours…";
  }
  if (event.type === "stage.succeeded" || event.type === "stage.failed") {
    const done = event.type === "stage.succeeded";
    row.dataset.status = done ? "done" : "failed";
    row.textContent = `${label} · ${done ? `${event.durationMs} ms` : "Interrompu"}`;
  }
}

function showReport(report) {
  const status = { succeeded: "Terminé", failed: "Échoué", cancelled: "Annulé" }[report.status];
  byId("activity-summary").textContent = `${status} · ${report.durationMs} ms · ${report.totalAttempts} appel(s)`;
}

async function submit(event) {
  event.preventDefault();
  if (activeRequest || pickingProject || !activeThread || !input.value.trim()) return;
  const allowCodexWrite = strategy.value === "dialogue" && writeConsent.checked;
  const allowProductWrite = strategy.value === "autonomous" && writeConsent.checked;
  if (strategy.value === "autonomous" && !allowProductWrite) {
    setNotice("Cochez l’autorisation d’écriture pour lancer le mode Produit autonome.");
    return;
  }
  if (allowCodexWrite || allowProductWrite) {
    const projectName = [activeThread.project?.root, activeThread.project?.path].filter(Boolean).join(activeThread.project?.root?.includes("\\") ? "\\" : "/") || projectSelect.selectedOptions[0]?.textContent || "le dossier sélectionné";
    const confirmation = allowProductWrite
      ? `Autoriser Claude à créer et modifier les fichiers de « ${projectName} » durant l’implémentation et jusqu’à ${maxCycles.value} cycle(s) de correction ? Orcheflow exécutera les scripts npm test, typecheck et build déclarés dans ce projet.`
      : `Autoriser le premier appel Codex à modifier les fichiers de « ${projectName} » pour cette tâche ? Les appels suivants et Claude restent en lecture seule. Les fichiers touchés seront listés dans la réponse.`;
    if (!window.confirm(confirmation)) {
      writeConsent.checked = false;
      return;
    }
  }
  const history = activeThread.turns.slice(-3).flatMap((item) => [
    { role: "user", text: item.message.slice(0, 2400) },
    { role: "assistant", text: [
      String(item.result?.final ?? item.result?.summary ?? item.exchanges?.at(-1)?.text ?? item.error ?? "Exécution interrompue, aucun résultat final disponible."),
      ...(item.clarifications ?? []).filter((clarification) => clarification.answerText).map((clarification) => `${clarification.text} — ${clarification.answerText}`),
    ].join("\n").slice(0, 2400) },
  ]);
  const turn = { message: input.value.trim(), mode: strategy.value === "dialogue" && dialogueMode.value === "autonomous" ? "autonomous-dialogue" : strategy.value, rounds: Number(rounds.value), maxCalls: Number(maxCalls.value), maxCycles: Number(maxCycles.value), exchanges: [] };
  turn.consoleEntries = [];
  if (turn.mode === "dialogue" && (!codexRole.value.trim() || !claudeRole.value.trim())) return;
  if (!activeThread.project?.id || activeThread.workspaceMissing) { setNotice("Sélectionnez un dossier de travail accessible avant d’envoyer la demande."); return; }
  turn.state = "running";
  turn.startedAt = new Date().toISOString();
  activeThread.turns.push(turn);
  if (activeThread.turns.length === 1) activeThread.title = titleFromMessage(turn.message);
  const settings = turn.mode === "dialogue" ? {
    rounds: turn.rounds, roles: { Codex: codexRole.value, Claude: claudeRole.value },
  } : turn.mode === "autonomous-dialogue" ? {
    maxCalls: turn.maxCalls, roles: { Codex: codexRole.value, Claude: claudeRole.value },
  } : getRoles();
  activeThread.settings = { ...settings, mode: strategy.value, dialogueMode: dialogueMode.value, maxCalls: maxCalls.value, rounds: rounds.value, maxCycles: maxCycles.value, roles: { Codex: codexRole.value, Claude: claudeRole.value } };
  const data = { projectId: activeThread.project.id, workspacePath: activeThread.project.path ?? "", message: turn.message, history, mode: turn.mode, allowCodexWrite, allowProductWrite, maxCycles: turn.maxCycles, ...settings };
  writeConsent.checked = false;
  const controller = new AbortController();
  activeRequest = controller;
  input.value = "";
  setNotice();
  resetActivity();
  byId("activity-summary").textContent = "Démarrage…";
  render();

  function receive(record) {
    if (record.type === "product.status") {
      turn.productStatus = record.status;
      if (record.provider) {
        turn.lastAgentProvider = record.provider;
        logAgent(record.provider, `${record.status}${record.detail ? ` · ${record.detail}` : ""}`, "info", turn);
      }
      byId("activity-summary").textContent = record.detail ? `${record.status} · ${record.detail}` : record.status;
    }
    if (record.type === "product.result") {
      turn.product = record.result;
      turn.result = record.result;
      turn.state = record.result.status ?? "completed";
      byId("activity-summary").textContent = record.result.summary;
      render();
    }
    if (record.type === "event") {
      applyEvent(record.event);
      const event = record.event;
      if (event.type === "stage.started") logAgent(event.provider, `${event.stage} · appel démarré`, "info", turn);
      if (event.type === "stage.succeeded") logAgent(event.provider, `${event.stage} · réponse reçue en ${event.durationMs} ms`, "info", turn);
      if (event.type === "stage.failed") logAgent(event.provider, `${event.stage} · ${event.errorCode} après ${event.durationMs} ms`, "error", turn);
      if (event.type === "stage.retry_scheduled") logAgent(event.provider, `${event.stage} · relance planifiée (${event.nextAttempt})`, "info", turn);
    }
    if (record.type === "context") {
      turn.context = record;
      showContext(record);
    }
    if (record.type === "turn.started") {
      turn.pending = record;
      logAgent(record.provider, `${record.role} · appel démarré`, "info", turn);
      showDialogueTurn(record, false);
      byId("activity-summary").textContent = `${record.provider} prépare sa réponse…`;
      render();
    }
    if (record.type === "turn.completed") {
      turn.pending = undefined;
      turn.exchanges.push(record);
      logAgent(record.provider, `${record.role} · réponse reçue en ${record.durationMs} ms`, "info", turn);
      showDialogueTurn(record, true);
      render();
    }
    if (record.type === "turn.failed") {
      turn.pending = undefined;
      const termination = record.launcherTermination === "confirmed" ? " · arrêt confirmé"
        : record.launcherTermination === "unconfirmed" ? " · arrêt non confirmé" : "";
      logAgent(record.provider, `${record.role} · ${record.errorCode} après ${record.durationMs} ms${termination}`, "error", turn);
      const row = byId(`dialogue-${record.round}-${record.provider}`);
      if (row) { row.dataset.status = "failed"; row.textContent = `Tour ${record.round} · ${record.provider} · Interrompu`; }
    }
    if (record.type === "question") {
      turn.question = { ...record.question, provider: record.provider, role: record.role };
      turn.questionAnswered = false;
      turn.clarifications ??= [];
      turn.clarifications.push({ ...turn.question });
      byId("activity-summary").textContent = `Question de ${record.provider} · réponse requise · ${record.calls} appel(s)`;
      render();
    }
    if (record.type === "question.answered") {
      turn.questionAnswered = true;
      turn.questionAnswerText = `Votre réponse : ${[...record.answer.values.filter((value) => value !== "__other__"), ...(record.answer.other ? [record.answer.other] : [])].join(", ")}`;
      const clarification = turn.clarifications?.find((item) => item.id === record.questionId);
      if (clarification) clarification.answerText = turn.questionAnswerText;
      render();
    }
    if (record.type === "autonomous.status") {
      turn.autonomousStatus = record.status;
      byId("activity-summary").textContent = `${record.detail} · ${record.calls} appel(s)`;
    }
    if (record.type === "result") {
      turn.result = record.result;
      if (turn.mode === "autonomous-dialogue") turn.state = record.result.status;
    }
    if (record.type === "error") {
      turn.error = record.message;
      turn.projectLockRetained = record.projectLockRetained === true;
      if (record.diagnostic) {
        const diagnostic = record.diagnostic;
        const who = diagnostic.provider === "Codex" || diagnostic.provider === "Claude" ? diagnostic.provider : turn.lastAgentProvider;
        const where = diagnostic.stage ? `${diagnostic.stage} · ` : "";
        const duration = typeof diagnostic.timeoutMs === "number" ? ` · délai ${diagnostic.timeoutMs} ms` : "";
        const exit = typeof diagnostic.exitCode === "number" ? ` · code processus ${diagnostic.exitCode}` : "";
        const termination = diagnostic.launcherTermination === "confirmed" ? " · arrêt confirmé"
          : diagnostic.launcherTermination === "unconfirmed" ? " · arrêt non confirmé" : "";
        const alreadyLogged = turn.consoleEntries?.some((entry) => entry.kind === "error");
        if (who && alreadyLogged && termination) logAgent(who, `Processus lanceur${termination}`, "error", turn);
        else if (who && !alreadyLogged) logAgent(who, `${where}${diagnostic.code ?? "Échec"}${duration}${exit}${termination}`, "error", turn);
      }
      const row = turn.pending && byId(`dialogue-${turn.pending.round}-${turn.pending.provider}`);
      if (row) {
        row.dataset.status = "failed";
        row.textContent = `Tour ${turn.pending.round} · ${turn.pending.provider} · Interrompu`;
      }
    }
    if (record.report) {
      turn.report = record.report;
      if (turn.mode !== "autonomous-dialogue" || turn.result?.status === "complete") {
        turn.state = record.report.status === "succeeded" ? "completed" : record.report.status;
      }
      turn.completedAt = new Date().toISOString();
      showReport(record.report);
      if (turn.projectLockRetained) byId("activity-summary").textContent = "Projet verrouillé après arrêt non confirmé · redémarrez Orcheflow.";
    }
    touchConversation();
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
    if (!turn.report) {
      byId("activity-summary").textContent = turn.error || (controller.signal.aborted
        ? "Arrêt demandé au serveur." : "Exécution interrompue.");
    }
    activeRequest = undefined;
    if (turn.state === "running") turn.state = turn.result ? "completed" : controller.signal.aborted ? "interrupted" : "failed";
    turn.completedAt = new Date().toISOString();
    const before = new Map((turn.filesBefore ?? []).map((file) => [file.path, `${file.size}:${file.modifiedAt}`]));
    const after = await folderSnapshot();
    turn.fileReferences = after.filter((file) => before.get(file.path) !== `${file.size}:${file.modifiedAt}`).map((file) => file.path);
    delete turn.filesBefore;
    touchConversation();
    render();
    renderWorkspace();
    await refreshFiles();
    input.focus();
  }
}

byId("composer").addEventListener("submit", submit);
input.addEventListener("input", syncControls);
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    byId("composer").requestSubmit();
  }
});
projectSelect.addEventListener("change", selectProject);
pickProject.addEventListener("click", async () => {
  if (activeRequest || pickingProject) return;
  pickingProject = true;
  pickProject.setAttribute("aria-busy", "true");
  setNotice("Choisissez le dossier dans la fenêtre Windows.");
  syncControls();
  try {
    const response = await fetch("/api/projects/pick", { method: "POST" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message);
    if (data.project) {
      let option = [...projectSelect.options].find((item) => item.value === data.project.id);
      if (!option) { option = new Option(data.project.name, data.project.id); projectSelect.add(option); }
      option.dataset.root = data.project.root;
      projectSelect.value = data.project.id;
      if (activeThread) activeThread.project = { id: data.project.id, name: data.project.name, root: data.project.root, path: "" };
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
for (const control of [strategy, dialogueMode, codexRole, claudeRole, rounds, maxCalls, maxCycles]) {
  control.addEventListener("change", () => {
    saveSettings();
    showStrategy();
    if (!activeThread?.turns.length) resetActivity();
    syncControls();
  });
}
for (const control of [codexRole, claudeRole]) control.addEventListener("input", () => {
  saveSettings();
  showRoleBriefs();
  syncControls();
});
byId("new").onclick = () => {
  startConversation();
  input.value = "";
  setNotice();
  render();
  resetActivity();
  input.focus();
};
searchInput.addEventListener("input", historyList);
byId("change-workspace").onclick = () => pickProject.click();
byId("open-workspace").onclick = async () => {
  if (!activeThread?.project?.id || activeRequest) return;
  try { await apiPost("/api/folders/open", { projectId: activeThread.project.id, path: activeThread.project.path ?? "" }); }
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
  button.onclick = () => { input.value = button.dataset.prompt; syncControls(); input.focus(); };
}

try {
  const response = await fetch("/api/projects");
  if (!response.ok) throw new Error();
  const config = await response.json();
  roleBriefs = new Map(Object.entries(config.roleBriefs ?? {}));
  projectSelect.replaceChildren(...config.projects.map(({ id, name, root }) => {
    const option = new Option(name, id); option.dataset.root = root; return option;
  }));
  pickProject.hidden = !config.canPickFolder;
  demoMode = config.demo === true;
  if (demoMode) byId("mode-label").textContent = "Démonstration · agents simulés";
  for (const thread of conversations) {
    if (thread.turns.some((turn) => turn.state === "running")) {
      for (const turn of thread.turns.filter((item) => item.state === "running")) {
        turn.state = "interrupted";
        turn.error = "Cette exécution a été interrompue lorsque l’interface s’est fermée. Elle n’a pas été relancée.";
        turn.completedAt = new Date().toISOString();
        delete turn.filesBefore;
      }
      thread.updatedAt = new Date().toISOString();
    }
    const root = thread.project.root;
    let project = [...projectSelect.options].map((option) => ({ option, root: option.dataset.root })).find(({ root: candidate }) => candidate && candidate.toLocaleLowerCase() === root.toLocaleLowerCase());
    try {
      if (!project) {
        const registered = await apiPost("/api/projects/register", { root });
        const option = new Option(registered.project.name, registered.project.id); option.dataset.root = registered.project.root; projectSelect.add(option);
        project = { option, root: registered.project.root };
      }
      thread.project.id = project.option.value;
      thread.project.root = project.option.dataset.root;
      const check = await fetch(`/api/files?projectId=${encodeURIComponent(thread.project.id)}&path=${encodeURIComponent(thread.project.path ?? "")}`);
      thread.workspaceMissing = !check.ok;
    } catch { thread.workspaceMissing = true; }
  }
  if (conversations.length) activateConversation([...conversations].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0]);
  else { projectSelect.selectedIndex = 0; startConversation(selectedProject()); }
  saveConversationsNow();
} catch {
  setNotice("Impossible de charger les projets. Vérifiez que le serveur Orcheflow est démarré.");
}
