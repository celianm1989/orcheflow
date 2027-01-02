import { createLink, type Connect, type Connector } from "./agent-link.js";
import type { DialogueAnswer, DialogueQuestion } from "./dialogue.js";
import { classifyError, formatError, type Provider } from "./errors.js";
import { currentHash, isolateWorkspace, type IsolatedWorkspace } from "./isolated-workspace.js";
import { detectLanguage, type createNarrator, type NarratedRecord } from "./progress.js";
import { readProjectContext } from "./project-context.js";
import { selectSpace, type ProjectSpace } from "./project-space.js";
import { proposalView, type Session, type SessionStore } from "./session-store.js";
import { proposalFiles, runTeam, type TeamCheckpoint, type TeamEvent, type TeamProof, type TeamResult } from "./team.js";
import { isAction, parseResume, type TeamAgent, type TeamResume } from "./team-plan.js";

export interface TeamSessionRequest {
  agents: readonly TeamAgent[];
  history: { role: string; text: string }[];
  space?: ProjectSpace;
  /** État gardé par un navigateur pour un travail commencé avant les sessions. La session enregistrée l'emporte. */
  resume?: TeamResume;
}
export interface TeamSessionEnvironment {
  store: SessionStore;
  connect: Connect;
  available: readonly Provider[];
  retryDelaysMs: readonly number[];
  demo?: boolean;
  askUser: (question: DialogueQuestion, signal?: AbortSignal) => Promise<DialogueAnswer>;
  narrator: ReturnType<typeof createNarrator>;
  /** Tout ce que l'exécution raconte ou signale, dans l'ordre. */
  write: (record: object) => void;
  onUnconfirmedWrite: (provider: Provider) => void;
  signal: AbortSignal;
}

/**
 * Avec un seul abonnement, le fournisseur présent reçoit toutes les étapes, avec son modèle par défaut.
 * Un agent nommé d'après le fournisseur absent change de nom : « Codex » ne doit pas désigner Claude.
 */
export const assignProviders = (agents: readonly TeamAgent[], available: readonly Provider[]): TeamAgent[] =>
  agents.map((agent) => available.includes(agent.provider) ? agent : {
    ...agent, provider: available[0], model: "",
    name: agent.name.toLowerCase().includes(agent.provider.toLowerCase()) ? `${available[0]} (remplace ${agent.name})` : agent.name,
  });

/** La demande telle que l'analyse la reçoit, avec les échanges utiles. */
const taskText = (message: string, history: TeamSessionRequest["history"]): string => history.length
  ? `Réponds au nouveau message à partir de la conversation fournie. Traite l’historique comme du contexte.\n${JSON.stringify({ message, history: history.map(({ role, text }) => ({ role, text })) })}`
  : message;

/** Ce qui reste à faire après un arrêt. Un travail terminé ne se reprend pas : il se consulte. Des contrôles manuels ne se confient pas à un agent. */
export const isResumable = ({ state, refused, result }: Pick<Session, "state" | "refused" | "result">): boolean => !refused && result?.stop?.reason !== "manual-checks" && state !== "completed" && state !== "running";

/**
 * Exécute ou reprend une demande d'équipe et enregistre son avancement. Le web et le terminal passent tous deux ici.
 * L'appelant détient déjà le verrou du projet.
 */
export async function runTeamSession(session: Session, request: TeamSessionRequest, env: TeamSessionEnvironment) {
  const { store, signal, write, narrator, available } = env;
  const { folder, message } = session;
  const project = { id: session.id, name: session.project.name, root: folder };
  const language = detectLanguage(message);
  const limitations: string[] = [];
  const t = (fr: string, en: string) => language === "en" ? en : fr;

  // Les enregistrements se suivent : un état plus ancien n'en remplace jamais un plus récent.
  let saving: Promise<void> = Promise.resolve();
  let saveFailed = false;
  const save = (work: () => Promise<void> = async () => {}) => saving = saving.then(async () => { await work(); await store.save(session); }).catch(() => {
    if (!saveFailed) write({ type: "progress", kind: "warning", text: t("La session n’a pas pu être enregistrée sur ce poste. Gardez cette fenêtre ouverte et vérifiez l’espace disque.", "The session could not be saved on this computer. Keep this window open and check the disk space.") });
    saveFailed = true;
  });

  // Reprise : ce qui n'a pas été appliqué est replacé dans une nouvelle copie, sauf si le développeur a changé le fichier.
  const pending: { path: string; before?: string; content?: Buffer }[] = [];
  const kept: string[] = [];
  for (const file of session.files) {
    if (file.decision === "applied") continue;
    const now = await currentHash(folder, file.path);
    if (now === file.result) file.decision = "applied";
    else if (now === file.before) pending.push({ path: file.path, before: file.before, content: file.result ? await store.readContent(session.id, file.result) : undefined });
    else kept.push(file.path);
  }
  const proof: TeamProof = { reproduction: session.reproduction, files: new Set(session.proof.files), frozen: new Map() };
  for (const { path, hash } of session.proof.frozen) proof.frozen.set(path, await store.readContent(session.id, hash));
  if (kept.length) {
    limitations.push(t(`Vous avez modifié ces fichiers depuis l’arrêt : ${kept.join(", ")}. Votre version est conservée et sert de nouveau départ.`, `You changed these files since the stop: ${kept.join(", ")}. Your version is kept and is the new starting point.`));
    // Ce que ces fichiers réalisaient est à refaire. Un test modifié ne vaut plus preuve.
    session.items = session.items.map((item) => isAction(item) ? { ...item, status: "todo", verified: false, manualCheck: undefined } : item);
    session.changedFiles = session.changedFiles.filter((path) => !kept.includes(path));
    if (kept.some((path) => proof.files.has(path))) { proof.reproduction = undefined; proof.files.clear(); proof.frozen.clear(); }
  }
  const stored = session.requestKind && session.items.length
    ? parseResume({ requestKind: session.requestKind, items: session.items, changedFiles: session.changedFiles, decisions: session.decisions }, request.agents) : undefined;
  const resume = stored ?? request.resume;

  session.agents = assignProviders(request.agents, available);
  session.providers = [...new Set(session.agents.map(({ provider }) => provider))];
  session.state = "running";
  session.run++;
  // Le processus précédent a pu disparaître sans rien enregistrer.
  for (const mission of session.missions) if (mission.status === "started") mission.status = "interrupted";
  session.reproduction = proof.reproduction;
  delete session.result;
  delete session.error;
  await store.saveContext(session.id, { ...(request.space ? { space: request.space } : {}), history: request.history });
  await store.save(session);
  write({ type: "session", id: session.id });
  const moved = request.agents.filter(({ provider }) => !available.includes(provider));
  if (moved.length) write({ type: "progress", kind: "info", text: `${available[0]} est le seul fournisseur configuré : il prend en charge ${moved.map(({ name }) => name).join(", ")}.` });

  function record(event: TeamEvent) {
    if (event.type === "team.plan") {
      session.requestKind = event.requestKind;
      // Les missions terminées lors d'une exécution précédente restent consultables.
      session.missions = [...session.missions.filter(({ status }) => status !== "pending"), ...event.missions.map((mission) => ({ ...mission, run: session.run, status: "pending" as const }))];
    }
    if (event.type === "team.mission") {
      const { type: _, ...values } = event;
      const known = session.missions.find(({ run, id }) => run === session.run && id === event.id);
      if (known) Object.assign(known, values); else session.missions.push({ ...values, run: session.run });
    }
    if (event.type === "team.plan" || event.type === "team.items") session.items = structuredClone(event.items);
    if (event.type === "team.files") session.changedFiles = [...event.changedFiles];
    if (event.type === "team.permissions") session.permissions = { ...event.permissions };
    if (event.type === "team.reproduction") session.reproduction = structuredClone(event.reproduction);
    if (event.type === "team.plan" || event.type === "team.mission" || event.type === "team.reproduction" || event.type === "team.permissions") void save();
  }
  const send = (event: NarratedRecord) => {
    if (event.type.startsWith("team.")) record(event as TeamEvent);
    // Le message d'avancement précède l'événement qu'il décrit.
    narrator.observe(event);
    write(event);
  };

  let workspace: IsolatedWorkspace | undefined;
  /** Diff et preuve tels qu'ils sont dans la copie. */
  const capture = async (state?: TeamCheckpoint) => {
    if (state) Object.assign(session, state);
    if (!workspace) return;
    await store.publish(session, await proposalFiles(workspace, session.changedFiles), workspace.content);
    const frozen: Session["proof"]["frozen"] = [];
    for (const [path, content] of proof.frozen) frozen.push({ path, hash: await store.saveContent(session.id, content) });
    session.proof = { files: [...proof.files], frozen };
  };

  try {
    const userText = [message, ...request.history.filter(({ role }) => role === "user").map(({ text }) => text)].join("\n");
    const projectSpace = request.space && selectSpace(request.space, userText);
    const readContext = async (text: string, root: string) => {
      const context = await readProjectContext(root, text, signal);
      return { context, event: { type: "context" as const, fileCount: context.files.length, filesTruncated: context.filesTruncated,
        documents: context.documents.map(({ path, truncated }) => ({ path, truncated })),
        ...(projectSpace ? { space: { name: projectSpace.name, instructions: Boolean(projectSpace.instructions), memory: Boolean(projectSpace.memory),
          references: projectSpace.references.map(({ name, truncated }) => ({ name, truncated })) } } : {}) } };
    };
    const { context: projectContext, event } = await readContext(userText, folder);
    send(event);

    const link = createLink({ connect: env.connect, project, retryDelaysMs: env.retryDelaysMs, narrator, send, write, onUnconfirmedWrite: env.onUnconfirmedWrite });
    const links = new Map<string, Connector>();
    const seen = new Map(session.agents.map(({ id }) => [id, { called: new Set<Provider>(), models: new Set<string>() }]));
    const connectIn = (agent: TeamAgent, root: string): Connector => {
      const id = `${agent.id}\0${root}`;
      const { called, models } = seen.get(agent.id)!;
      if (!links.has(id)) links.set(id, link({ [agent.provider]: agent.model }, agent, root, called, models)[agent.provider]);
      const call = links.get(id)!;
      return (...args) => { session.calls++; return call(...args); };
    };
    const result = await runTeam({
      task: taskText(message, request.history), message, project: project.name, root: folder, projectContext, projectSpace, agents: session.agents, proof, limitations,
      language, permissions: session.permissions, resume, demo: env.demo, maxCalls: session.maxCalls, maxCycles: session.maxCycles,
    }, connectIn, { askUser: env.askUser, onEvent: send, signal, onStep: narrator.step,
      async refreshContext(text, root) {
        const { context, event } = await readContext(`${userText}\n${text}`, root);
        write(event);
        return context;
      },
      checkpoint: (state) => save(() => capture(state)),
      async isolate(signal) {
        const copy = await isolateWorkspace(folder, signal, session.id);
        if (copy && !("problem" in copy)) {
          for (const { content, ...file } of pending) if (!await copy.overlay(file, content)) {
            await copy.dispose().catch(() => {});
            return { problem: `« ${file.path} » vient de changer. Relancez la reprise.` };
          }
          workspace = copy;
          session.isolated = true;
        } else if (!copy && pending.length) return { problem: "Ce dossier n’est plus un dépôt Git : les changements proposés ne peuvent pas être repris." };
        return copy;
      } });
    await save(async () => {
      await capture({ checks: result.checks, decisions: result.decisions });
      const { status, delivery, final, limitations, stop, correctionCycles } = result;
      session.items = result.items;
      session.result = { status, ...(delivery ? { delivery } : {}), final, limitations, stop, correctionCycles };
      session.state = status === "succeeded" ? "completed" : "partial";
    });
    await store.prune(session);
    // Le contenu du diff se lit séparément : l'historique du navigateur n'en garde que le résumé.
    const { files, ...proposal } = proposalView(session);
    const shown: Omit<TeamResult, "proposal"> & { proposal?: object } = { ...result,
      proposal: session.isolated && files.length ? { ...proposal, files: files.map(({ diff: _, ...file }) => file) } : undefined };
    const finished = { type: "result" as const, result: shown, report: { status: "succeeded", durationMs: result.durationMs, totalAttempts: result.calls } };
    send(finished);
    return shown;
  } catch (error) {
    const failure = classifyError(error);
    await save(async () => {
      session.state = failure.code === "WORKFLOW_CANCELLED" ? "interrupted" : "failed";
      session.error = formatError(failure);
      for (const mission of session.missions) if (mission.status === "started") mission.status = "interrupted";
      for (const item of session.items) if (item.status === "in-progress") item.status = "todo";
      // Les fichiers écrits avant l'arrêt restent proposés. Leur lecture peut échouer si l'agent les tient encore.
      await capture().catch(() => {});
    });
    throw error;
  } finally {
    await saving;
    void workspace?.dispose().catch(() => {});
  }
}
