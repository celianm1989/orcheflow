import { realpathSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { createInterface, type Interface as LineReader } from "node:readline";
import { parseArgs } from "node:util";
import { nestedClaudeWarning, setupAgents } from "./agents-setup.js";
import { connectionRetryDelaysMs } from "./connection-retry.js";
import { defaultRoles } from "./default-roles.js";
import type { DialogueAnswer, DialogueQuestion } from "./dialogue.js";
import { classifyError, formatError, type Provider } from "./errors.js";
import { createNarrator, detectLanguage } from "./progress.js";
import type { ProjectCheck } from "./project-checks.js";
import { acquireProjectLock, busyMessage, projectKey } from "./project-lock.js";
import { createSessionStore, SessionBusy, sessionView, SessionUnavailable, type Decision, type Session, type SessionContext, type SessionMission, type SessionState } from "./session-store.js";
import { isResumable, runTeamSession } from "./team-session.js";
import { runLimits, type TeamAgent, type TeamPermissions } from "./team-plan.js";

const command = "npm.cmd run team --";
const usage = `Mode Équipe dans le terminal. Les sessions sont communes avec l’interface web.

${command} start "Votre demande"            Démarre une tâche
${command} list                             Liste les sessions du projet
${command} show <session>                   Résultat, missions et état des fichiers
${command} checks <session>                 Vérifications exécutées, avec leur sortie
${command} diff <session> [fichier…]        Changements proposés
${command} apply <session> <fichier…>       Applique les fichiers choisis (--all : tous)
${command} refuse <session>                 Refuse ce qui n’est pas appliqué
${command} resume <session>                 Reprend un travail inachevé
${command} permissions                      Permissions de l’équipe pour le projet
${command} permissions allow write commands install
${command} permissions deny                 Retire toutes les permissions

Le début de l’identifiant d’une session suffit s’il est unique.

Options :
  --project <dossier>     Projet concerné. Par défaut, le dossier courant.
  --all                   Avec list : tous les projets. Avec apply : tous les fichiers.
  --provider <nom>        Avec start : claude ou codex.
  --max-calls <2 à 30>    Plafond d’appels. 10 par défaut.
  --max-cycles <0 à 30>   Cycles de correction. Par défaut, jusqu’à la definition of done, dans la limite du plafond d’appels.`;

class UsageError extends Error {}

const stateLabels: Record<SessionState, string> = { running: "en cours", interrupted: "interrompue", completed: "terminée", partial: "inachevée", failed: "en échec" };
const missionLabels: Record<SessionMission["status"], string> = { pending: "à faire", started: "en cours", done: "terminée", failed: "échec", skipped: "non réalisée", "not-applicable": "sans objet", interrupted: "interrompue" };
const decisionLabels: Record<Decision, string> = { pending: "à décider", applied: "appliqué", conflict: "conflit, votre version est conservée", refused: "refusé" };
const fileLabels = { added: "ajouté", modified: "modifié", deleted: "supprimé" };
const checkLabels: Record<ProjectCheck["status"], string> = { passed: "réussite", failed: "échec", "timed-out": "délai dépassé", cancelled: "annulé", inconclusive: "non concluant" };
const permissionLabels = { write: "créer et modifier des fichiers", commands: "lancer les scripts de vérification", install: "installer les dépendances" } as const;

/** Un fichier ou un agent ne doit pas pouvoir piloter le terminal, ni afficher un diff dans un autre ordre que le sien. */
export const safeText = (value: string): string => value.replace(/\r\n/g, "\n")
  .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
const print = (text = "") => console.log(safeText(text));
const notify = (text: string) => console.error(safeText(text));
const oneLine = (text: string, max: number) => { const clean = text.replace(/\s+/g, " ").trim(); return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean; };
const shortId = ({ id }: Pick<Session, "id">) => id.slice(0, 8);
const indent = (text: string) => text.trimEnd().split("\n").map((line) => `    ${line}`).join("\n");

function printDiff(diff: string): void {
  const colored = process.stdout.isTTY && !process.env.NO_COLOR;
  const colors: Record<string, string> = { "+": "\x1b[32m", "-": "\x1b[31m", "@": "\x1b[36m" };
  for (const line of safeText(diff).replace(/\n$/, "").split("\n")) console.log(colored && colors[line[0]] ? `${colors[line[0]]}${line}\x1b[0m` : line);
}

/** Lit les réponses ligne à ligne. Une entrée fermée interrompt l'exécution : personne ne peut plus répondre. */
function createPrompt(onInterrupt: () => void) {
  let reader: LineReader | undefined;
  let closed = false;
  const lines: string[] = [];
  const waiting: ((line: string | undefined) => void)[] = [];
  function open() {
    if (reader) return;
    reader = createInterface({ input: process.stdin, output: process.stderr, terminal: process.stdin.isTTY });
    reader.on("line", (line) => { const next = waiting.shift(); if (next) next(line); else lines.push(line); });
    reader.on("SIGINT", onInterrupt);
    reader.on("close", () => { closed = true; for (const next of waiting.splice(0)) next(undefined); });
  }
  const readLine = (signal?: AbortSignal) => new Promise<string>((resolve, reject) => {
    open();
    const stop = () => reject(new DOMException("Workflow annulé", "AbortError"));
    if (signal?.aborted) { stop(); return; }
    if (lines.length) { resolve(lines.shift()!); return; }
    if (closed) { onInterrupt(); stop(); return; }
    signal?.addEventListener("abort", stop, { once: true });
    waiting.push((line) => {
      signal?.removeEventListener("abort", stop);
      if (line === undefined) { onInterrupt(); stop(); } else resolve(line);
    });
  });
  return {
    close: () => reader?.close(),
    async ask(question: DialogueQuestion, signal?: AbortSignal): Promise<DialogueAnswer> {
      notify(`\nQuestion : ${question.text}`);
      if (question.context) notify(question.context);
      question.options.forEach((option, index) => notify(`  ${index + 1}. ${option}${question.consequences?.[index] ? ` : ${question.consequences[index]}` : ""}`));
      const choices = question.options.length;
      for (;;) {
        process.stderr.write(question.kind === "free" ? "Votre réponse : " : `Votre choix (${question.kind === "multiple" ? "numéros séparés par des virgules" : `1 à ${choices}`}${question.allowOther ? ", ou un texte libre" : ""}) : `);
        const text = (await readLine(signal)).trim().slice(0, 1200);
        if (!text) continue;
        if (question.kind === "free") return { values: [text] };
        const numbers = text.split(",").map((part) => /^\d+$/.test(part.trim()) ? Number(part) : NaN);
        if (numbers.every((number) => number >= 1 && number <= choices) && (question.kind === "multiple" || numbers.length === 1)) {
          return { values: [...new Set(numbers)].map((number) => question.options[number - 1]) };
        }
        if (question.allowOther && numbers.some(Number.isNaN)) return { values: ["__other__"], other: text };
        notify("Ce choix n’existe pas.");
      }
    },
  };
}

function findProject(option?: string): string {
  // npm exécute le script depuis Orcheflow : INIT_CWD garde le dossier d'où la commande est partie.
  const path = resolve(process.env.INIT_CWD || process.cwd(), option ?? ".");
  try {
    const root = realpathSync(path);
    if (statSync(root).isDirectory()) return root;
  } catch { /* Même message que pour un fichier. */ }
  throw new UsageError(`Le dossier « ${path} » est introuvable.`);
}

function wholeNumber(value: string | undefined, fallback: number, min: number, max: number, name: string): number {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new UsageError(`${name} accepte un nombre de ${min} à ${max}.`);
  return number;
}

function defaultAgent(provider: Provider): TeamAgent {
  const role = defaultRoles.find(({ id }) => id === "developpeur-full-stack")!;
  return { id: "terminal", name: provider, description: "", provider, model: "", role: { name: role.name, instructions: role.instructions }, roleDescription: role.description, instructions: "" };
}

const describeCheck = ({ script, status, durationMs, environment }: ProjectCheck) =>
  `${script === "install" ? "npm install" : script === "start" ? "Démarrage" : script === "reproduction" ? "Test de reproduction" : `npm run ${script}`} : ${checkLabels[status]}${environment ? " (cause extérieure au projet)" : ""}, ${(durationMs / 1000).toFixed(1)} s`;

function printChecks({ checks, reproduction }: Session, withOutput: boolean): void {
  const line = (label: string, output: string) => { print(`  ${label}`); if (withOutput) print(indent(output || "Aucune sortie.")); };
  if (reproduction) {
    const { before, after, command: test, reproduced, problem } = reproduction;
    line(`Avant la correction : ${reproduced ? "échec attendu, le bug est reproduit" : checkLabels[before.status]}`, before.output);
    if (problem) print(`    ${problem}`);
    if (after) line(`Après la correction : ${checkLabels[after.status]}`, after.output);
    if (test) print(`    Même commande : ${test}`);
  }
  const others = checks.filter(({ script }) => !(script === "reproduction" && reproduction));
  for (const check of others) line(describeCheck(check), check.output);
  if (!reproduction && !others.length) print("  Aucune vérification n’a été exécutée.");
}

function printFiles(session: Session): void {
  for (const file of session.files) print(`  [${decisionLabels[file.decision]}] ${file.path} (${fileLabels[file.status]}, +${file.additions} −${file.deletions})`);
}

function printSession(session: Session): void {
  const view = sessionView(session);
  print(`Session ${session.id}`);
  print(`${stateLabels[session.state]} · commencée dans ${session.origin === "web" ? "le web" : "le terminal"} · ${session.providers.join(" et ") || "aucun agent appelé"}`);
  print(`Dossier : ${session.folder}`);
  print(`\nDemande\n${indent(session.message)}`);
  if (session.missions.length) {
    print("\nMissions");
    for (const { title, status, agent, reason } of session.missions) print(`  [${missionLabels[status]}] ${title} (${agent.name}${agent.team ? `, ${agent.team}` : ""})${reason ? ` : ${reason}` : ""}`);
  }
  if (session.decisions.length) {
    print("\nDécisions");
    for (const { question, answer } of session.decisions) print(`  ${oneLine(question, 160)} → ${answer}`);
  }
  if (view.result?.final) print(`\nRésultat\n${indent(view.result.final)}`);
  if (session.result?.stop) print(`\nArrêt : ${session.result.stop.text}`);
  if (session.error) print(`\nArrêt : ${session.error}`);
  print("\nVérifications");
  printChecks(session, false);
  if (session.isolated && session.files.length) {
    print(`\nChangements proposés${session.refused ? " (proposition refusée)" : ""}`);
    printFiles(session);
  } else if (session.changedFiles.length) print(`\nFichiers créés ou modifiés\n${session.changedFiles.map((path) => `  ${path}`).join("\n")}`);
  const id = shortId(session);
  const next = [
    ...(session.isolated && session.files.length ? [`${command} diff ${id}`] : []),
    ...(!session.refused && session.state !== "running" && session.files.some(({ decision }) => decision !== "applied") ? [`${command} apply ${id} <fichier…>`] : []),
    ...(isResumable(session) ? [`${command} resume ${id}`] : []),
  ];
  if (next.length) print(`\nEnsuite\n${next.map((line) => `  ${line}`).join("\n")}`);
}

/** Point d'entrée de « npm run team ». Renvoie le code de sortie : 0, 1 en cas d'échec ou de travail inachevé, 2 pour un mauvais usage, 130 si interrompu. */
export async function teamMain(args: string[]): Promise<number> {
  try { return await run(args); }
  catch (error) {
    if (error instanceof UsageError) { notify(error.message); return 2; }
    if (error instanceof SessionBusy) { notify(busyMessage(error.owner)); return 1; }
    if (error instanceof SessionUnavailable) { notify(error.message); return 1; }
    const failure = classifyError(error);
    notify(formatError(failure));
    return failure.code === "WORKFLOW_CANCELLED" ? 130 : 1;
  }
}

async function run(args: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: {
      project: { type: "string" }, provider: { type: "string" }, "max-calls": { type: "string" }, "max-cycles": { type: "string" },
      all: { type: "boolean" }, help: { type: "boolean", short: "h" }, "demo-bug": { type: "boolean" },
    } });
  } catch { throw new UsageError(`Option inconnue ou incomplète.\n\n${usage}`); }
  const { values } = parsed;
  const [action, ...rest] = parsed.positionals;
  if (values.help || action === "help") { print(usage); return 0; }
  if (!action) throw new UsageError(usage);
  const store = createSessionStore();

  /** Retrouve une session par son identifiant ou son début, et la rapproche de l'état du dossier. */
  async function findSession(): Promise<Session> {
    const wanted = rest[0]?.toLowerCase();
    if (!wanted) throw new UsageError(`Indiquez une session. Pour les voir : ${command} list`);
    const matches = (await store.list()).sessions.filter(({ id }) => id.startsWith(wanted));
    if (matches.length > 1) throw new UsageError(`Plusieurs sessions commencent par « ${wanted} ». Ajoutez des caractères.`);
    const session = matches[0] && await store.view(matches[0].id);
    if (!session) throw new SessionUnavailable(`Aucune session lisible ne correspond à « ${wanted} ». Pour les voir : ${command} list --all`);
    return session;
  }

  /** Exécute sous le verrou du projet. `prepare` reçoit la session relue une fois le verrou obtenu. */
  async function execute(folder: string, sessionId: string | undefined, prepare: (available: readonly Provider[]) => Promise<{ session: Session; context: SessionContext }>): Promise<number> {
    const simulated = values["demo-bug"];
    const { connect, available } = setupAgents(simulated ? "bug" : undefined);
    const warning = simulated ? undefined : nestedClaudeWarning();
    if (warning) notify(warning);
    const reserved = await acquireProjectLock(projectKey(folder, true), { interface: "terminal", operation: "run", ...(sessionId ? { sessionId } : {}) }, 5_000);
    if ("busy" in reserved) throw new SessionBusy(reserved.busy);
    const { lock } = reserved;
    const controller = new AbortController();
    const interrupt = () => { if (!controller.signal.aborted) notify("\nArrêt en cours…"); controller.abort(); };
    const prompt = createPrompt(interrupt);
    process.on("SIGINT", interrupt);
    let unconfirmed = false;
    try {
      const { session, context } = await prepare(available);
      lock.owner.sessionId = session.id;
      const write = (record: object) => {
        const { type, text, id } = record as { type: string; text?: string; id?: string };
        if (type === "session") notify(`Session ${id}`);
        else if (type === "progress" && text) notify(`· ${text}`);
      };
      let failure: unknown;
      try {
        await runTeamSession(session, { agents: session.agents, history: context.history, space: context.space }, {
          store, connect, available, retryDelaysMs: connectionRetryDelaysMs, askUser: prompt.ask, narrator: createNarrator(detectLanguage(session.message), write),
          write, onUnconfirmedWrite: () => { unconfirmed = true; }, signal: controller.signal,
        });
      } catch (error) { failure = error ?? new Error(); }
      print();
      printSession(session);
      if (failure) throw failure;
      return session.state === "completed" ? 0 : 1;
    } finally {
      prompt.close();
      process.off("SIGINT", interrupt);
      if (unconfirmed) {
        lock.owner.operation = "retained";
        notify("L’arrêt de l’agent autorisé à écrire n’a pas été confirmé. Vérifiez qu’il ne tourne plus avant de continuer.");
        if (process.stdin.isTTY) {
          notify("Ce terminal garde le projet verrouillé. Appuyez sur Ctrl+C pour le libérer.");
          await new Promise<void>((done) => {
            const alive = setInterval(() => {}, 60_000);
            process.once("SIGINT", () => { clearInterval(alive); done(); });
          });
        }
      }
      await lock.release();
    }
  }

  switch (action) {
    case "start": {
      const message = rest.join(" ").trim();
      if (!message || message.length > 8000) throw new UsageError(`Indiquez une demande de 8 000 caractères au plus : ${command} start "Votre demande"`);
      const wanted = values.provider?.toLowerCase();
      if (wanted !== undefined && wanted !== "claude" && wanted !== "codex") throw new UsageError("--provider accepte claude ou codex.");
      const maxCalls = wholeNumber(values["max-calls"], 10, runLimits.minCalls, runLimits.maxCalls, "--max-calls");
      const maxCycles = wholeNumber(values["max-cycles"], runLimits.untilDone, 0, runLimits.untilDone, "--max-cycles");
      const root = findProject(values.project);
      return execute(root, undefined, async (available) => {
        const provider: Provider = wanted === "claude" ? "Claude" : wanted === "codex" ? "Codex" : available[0];
        if (!available.includes(provider)) throw new UsageError(`La CLI de ${provider} n’est pas disponible sur ce poste.`);
        const permissions = await store.permissions(root) ?? { write: false, commands: false, install: false };
        return { context: { history: [] }, session: store.create({ origin: "terminal", message, project: { name: basename(root), root }, folder: root,
          agents: [defaultAgent(provider)], providers: [], permissions, maxCalls, maxCycles }) };
      });
    }
    case "resume": {
      const known = await findSession();
      if (known.state === "running") throw new SessionUnavailable("Cette session est en cours dans une autre fenêtre.");
      if (known.refused) throw new SessionUnavailable("Cette proposition a été refusée. Démarrez une nouvelle tâche.");
      // Un travail terminé se consulte : aucun modèle n'est rappelé.
      if (!isResumable(known)) { printSession(known); return 0; }
      return execute(known.folder, known.id, async () => {
        const session = await store.read(known.id);
        if (!session || session.refused || session.state === "completed") throw new SessionUnavailable("Cette session vient de changer. Consultez-la avant de la reprendre.");
        session.permissions = await store.permissions(session.project.root) ?? { write: false, commands: false, install: false };
        session.maxCalls = wholeNumber(values["max-calls"], session.maxCalls, runLimits.minCalls, runLimits.maxCalls, "--max-calls");
        session.maxCycles = wholeNumber(values["max-cycles"], session.maxCycles, 0, runLimits.untilDone, "--max-cycles");
        return { session, context: await store.readContext(known.id) };
      });
    }
    case "list": {
      const { sessions, unreadable } = await store.list();
      const key = values.all ? undefined : projectKey(findProject(values.project));
      const shown = sessions.filter(({ folder, project }) => key === undefined || projectKey(folder) === key || projectKey(project.root) === key);
      if (!shown.length) print(key === undefined ? "Aucune session." : `Aucune session pour ce projet. Pour voir les autres : ${command} list --all`);
      for (const session of shown) {
        const applied = session.files.filter(({ decision }) => decision === "applied").length;
        print(`${shortId(session)}  ${new Date(session.updatedAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}  ${stateLabels[session.state]}, ${session.origin}${session.files.length ? `, ${applied}/${session.files.length} appliqué(s)` : ""}${session.refused ? ", refusée" : ""}`);
        print(`          ${oneLine(session.message, 100)}${values.all ? `\n          ${session.folder}` : ""}`);
      }
      if (unreadable) notify(`${unreadable} session(s) illisible(s) dans ${store.home}.`);
      return 0;
    }
    case "show": printSession(await findSession()); return 0;
    case "checks": {
      const session = await findSession();
      print(`Vérifications de la session ${shortId(session)}`);
      printChecks(session, true);
      return 0;
    }
    case "diff": {
      const session = await findSession();
      const files = chooseFiles(session, rest.slice(1));
      if (!files.length) { print("Cette session ne propose aucun changement."); return 0; }
      for (const file of files) {
        print(`${file.path} · ${fileLabels[file.status]} · +${file.additions} −${file.deletions} · ${decisionLabels[file.decision]}`);
        if (file.binary) print("Fichier binaire : son contenu ne peut pas être affiché."); else if (file.diff) printDiff(file.diff);
        if (file.truncated) print("Diff tronqué : le fichier contient d’autres changements.");
        print();
      }
      return 0;
    }
    case "apply": {
      const session = await findSession();
      if (!values.all && rest.length < 2) throw new UsageError(`Indiquez les fichiers à appliquer, ou --all. Pour les voir : ${command} diff ${shortId(session)}`);
      if (session.refused) throw new SessionUnavailable("Cette proposition a déjà été refusée.");
      // Les noms sont tous vérifiés avant la première écriture.
      const files = values.all ? session.files : chooseFiles(session, rest.slice(1));
      if (!files.length) throw new SessionUnavailable("Cette session ne propose aucun changement.");
      let failed = false;
      for (const { path } of files) {
        try {
          const { value, already } = await store.apply(session.id, path, "terminal");
          if (value === "conflict") { failed = true; notify(`${path} : a changé depuis le début de la mission. Votre version est conservée, rien n’a été écrit.`); }
          else print(`${path} : ${already ? "déjà appliqué, rien n’a été réécrit" : "appliqué"}`);
        } catch (error) {
          if (error instanceof SessionBusy || error instanceof SessionUnavailable) throw error;
          failed = true;
          notify(`${path} : n’a pas pu être appliqué. Vérifiez qu’aucun programme n’utilise ce fichier, puis réessayez.`);
        }
      }
      if (!failed && files.length < session.files.length) print("Les vérifications portaient sur l’ensemble des changements. Relancez vos tests.");
      return failed ? 1 : 0;
    }
    case "refuse": {
      const { id } = await findSession();
      const session = await store.refuse(id, "terminal");
      print("Proposition refusée. Les fichiers déjà appliqués ne changent pas.");
      printFiles(session);
      return 0;
    }
    case "permissions": {
      const root = findProject(values.project);
      const [change, ...names] = rest;
      const permissions: TeamPermissions = await store.permissions(root) ?? { write: false, commands: false, install: false };
      if (change === "allow" && names.length && names.every((name) => name in permissionLabels)) {
        for (const name of names) permissions[name as keyof TeamPermissions] = true;
        if (!permissions.write) throw new UsageError("Les permissions commands et install demandent aussi write.");
        await store.savePermissions(root, permissions);
      } else if (change === "deny" && !names.length) {
        Object.assign(permissions, { write: false, commands: false, install: false });
        await store.savePermissions(root, permissions);
      } else if (change !== undefined) throw new UsageError(`Utilisez « permissions allow » suivi de write, commands ou install, ou « permissions deny ».`);
      print(`Permissions de l’équipe pour ${root}`);
      for (const [name, label] of Object.entries(permissionLabels)) print(`  ${name} : ${permissions[name as keyof TeamPermissions] ? "accordée" : "non accordée"} (${label})`);
      print("Sans permission, Orcheflow pose la question pendant l’exécution.");
      return 0;
    }
    default: throw new UsageError(`Commande inconnue.\n\n${usage}`);
  }
}

function chooseFiles(session: Session, names: string[]) {
  if (!names.length) return session.files;
  return [...new Set(names.map((name) => name.replaceAll("\\", "/").replace(/^(\.\/)+/, "")))].map((name) => {
    const file = session.files.find(({ path }) => path === name);
    if (!file) throw new UsageError(`« ${name} » ne fait pas partie de la proposition :\n${session.files.map(({ path }) => `  ${path}`).join("\n")}`);
    return file;
  });
}
