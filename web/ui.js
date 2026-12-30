const byId = (id) => document.getElementById(id);
const stageConfig = [
  ["Generator", "Générer", "Codex", "Ex. proposer trois pistes concrètes"],
  ["Critic", "Critiquer", "Claude", "Ex. vérifier les risques et les cas limites"],
  ["Reviser", "Réviser", "Codex", "Ex. produire un plan d’action court"],
];
const projectSelect = byId("project");
const input = byId("message");
const roles = new Map();
const discussions = new Map();
const projectRoles = new Map();
let activeThread;
let activeRequest;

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
  card.addEventListener("change", () => projectRoles.set(projectSelect.value, getRoles()));
}

function getRoles() {
  const settings = { providers: {}, notes: {} };
  for (const [stage, { select, note }] of roles) {
    settings.providers[stage] = select.value;
    settings.notes[stage] = note.value;
  }
  return settings;
}

function setNotice(message = "") {
  byId("notice").textContent = message;
  byId("notice").hidden = !message;
}

function syncControls() {
  const running = Boolean(activeRequest);
  const available = Boolean(activeThread);
  byId("send").disabled = running || !available || !input.value.trim();
  byId("stop").hidden = !running;
  byId("new").disabled = running || !available;
  projectSelect.disabled = running || !available;
  input.disabled = running;
  for (const { select, note } of roles.values()) {
    select.disabled = running;
    note.disabled = running;
  }
  for (const thread of byId("threads").children) thread.disabled = running;
}

function historyList() {
  const list = byId("threads");
  list.replaceChildren();
  for (const thread of discussions.get(projectSelect.value) ?? []) {
    const button = node("button", thread.turns[0]?.message.slice(0, 60) || "Nouvelle discussion", "thread");
    button.type = "button";
    if (thread === activeThread) button.setAttribute("aria-current", "true");
    button.onclick = () => {
      activeThread = thread;
      setNotice();
      input.value = "";
      render();
      resetActivity();
    };
    list.append(button);
  }
}

function render() {
  const messages = byId("messages");
  messages.replaceChildren();
  const turns = activeThread?.turns ?? [];
  byId("welcome").hidden = turns.length > 0;
  for (const turn of turns) {
    const user = node("article", undefined, "message user");
    user.append(node("span", "Vous", "message-label"), node("p", turn.message));
    const assistant = node("article", undefined, "message assistant");
    assistant.append(node("span", "Orcheflow", "message-label"));
    if (turn.result) {
      assistant.append(node("p", turn.result.final));
      for (const [label, value] of [["Proposition initiale", turn.result.initial], ["Évaluation critique", turn.result.review]]) {
        const detail = node("details");
        detail.append(node("summary", label), node("div", value));
        assistant.append(detail);
      }
    } else {
      assistant.append(node("p", turn.error ?? "Équipe au travail…"));
    }
    messages.append(user, assistant);
  }
  historyList();
  syncControls();
  byId("chat-scroll").scrollTop = byId("chat-scroll").scrollHeight;
}

function selectProject() {
  const id = projectSelect.value;
  if (!discussions.has(id)) discussions.set(id, [{ turns: [] }]);
  activeThread = discussions.get(id)[0];
  const settings = projectRoles.get(id);
  for (const [stage, , defaultProvider] of stageConfig) {
    roles.get(stage).select.value = settings?.providers[stage] ?? defaultProvider;
    roles.get(stage).note.value = settings?.notes[stage] ?? "";
  }
  input.value = "";
  setNotice();
  render();
  resetActivity();
}

function resetActivity() {
  byId("activity").replaceChildren(...stageConfig.map(([stage, label]) => {
    const row = node("li", `${label} · En attente`);
    row.id = `status-${stage}`;
    return row;
  }));
  const report = activeThread?.turns.at(-1)?.report;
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
  if (activeRequest || !activeThread || !input.value.trim()) return;
  const history = activeThread.turns.filter((item) => item.result).slice(-3).flatMap((item) => [
    { role: "user", text: item.message.slice(0, 2400) },
    { role: "assistant", text: item.result.final.slice(0, 2400) },
  ]);
  const turn = { message: input.value.trim() };
  activeThread.turns.push(turn);
  const data = { projectId: projectSelect.value, message: turn.message, history, ...getRoles() };
  const controller = new AbortController();
  activeRequest = controller;
  input.value = "";
  setNotice();
  resetActivity();
  byId("activity-summary").textContent = "Démarrage…";
  render();

  function receive(record) {
    if (record.type === "event") applyEvent(record.event);
    if (record.type === "result") turn.result = record.result;
    if (record.type === "error") turn.error = record.message;
    if (record.report) {
      turn.report = record.report;
      showReport(record.report);
    }
  }

  try {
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
  } finally {
    if (!turn.report) {
      byId("activity-summary").textContent = controller.signal.aborted
        ? "Arrêt demandé au serveur." : "Exécution interrompue.";
    }
    activeRequest = undefined;
    render();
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
byId("new").onclick = () => {
  const next = { turns: [] };
  discussions.get(projectSelect.value).unshift(next);
  activeThread = next;
  input.value = "";
  setNotice();
  render();
  resetActivity();
  input.focus();
};
byId("stop").onclick = () => activeRequest?.abort();
for (const button of document.querySelectorAll("[data-prompt]")) {
  button.onclick = () => { input.value = button.dataset.prompt; syncControls(); input.focus(); };
}

try {
  const response = await fetch("/api/projects");
  if (!response.ok) throw new Error();
  const config = await response.json();
  projectSelect.replaceChildren(...config.projects.map(({ id, name }) => new Option(name, id)));
  if (config.demo) byId("mode-label").textContent = "Démonstration · agents simulés";
  selectProject();
} catch {
  setNotice("Impossible de charger les projets. Vérifiez que le serveur Orcheflow est démarré.");
}
