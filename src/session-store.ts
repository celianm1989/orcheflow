import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, realpath, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isRecord, type Provider } from "./errors.js";
import { applyChange, currentHash, type ApplyOutcome, type ProposedFile } from "./isolated-workspace.js";
import type { ProjectCheck } from "./project-checks.js";
import { acquireProjectLock, lockOwner, projectKey, type Interface, type LockOwner } from "./project-lock.js";
import type { ProjectSpace } from "./project-space.js";
import type { AgentRef, MissionStatus, Reproduction, TeamResult } from "./team.js";
import type { AgentTeam, MissionKind, RequestKind, TeamAgent, TeamItem, TeamPermissions } from "./team-plan.js";

export type Decision = "pending" | ApplyOutcome | "refused";
export type SessionFile = ProposedFile & { decision: Decision };
export type SessionState = "running" | "interrupted" | "completed" | "partial" | "failed";
export interface SessionMission {
  /** Rang de l'exécution : une reprise numérote à nouveau ses missions. */
  run: number;
  id: string; title: string; kind: MissionKind; agent: AgentRef;
  status: MissionStatus | "started" | "interrupted";
  summary?: string; text?: string; reason?: string;
}

/** Une demande confiée à l'équipe et ses reprises. Écrite seulement par le processus qui détient le verrou du projet. */
export interface Session {
  version: 1;
  id: string;
  /** Augmente à chaque enregistrement. */
  revision: number;
  createdAt: string;
  updatedAt: string;
  /** Interface où la demande a commencé. */
  origin: Interface;
  state: SessionState;
  run: number;
  message: string;
  project: { name: string; root: string };
  /** Dossier de travail : la racine du projet ou un sous-dossier. */
  folder: string;
  agents: TeamAgent[];
  providers: Provider[];
  permissions: TeamPermissions;
  maxCalls: number;
  maxCycles: number;
  requestKind?: RequestKind;
  items: TeamItem[];
  missions: SessionMission[];
  decisions: { question: string; answer: string }[];
  checks: ProjectCheck[];
  reproduction?: Reproduction;
  /** Fichiers du test de reproduction, et ceux dont le contenu est figé. */
  proof: { files: string[]; frozen: { path: string; hash: string }[] };
  changedFiles: string[];
  /** Les agents ont travaillé dans une copie : `files` est une proposition à décider. */
  isolated: boolean;
  files: SessionFile[];
  refused: boolean;
  /** Appels d'agents, reprises comprises. */
  calls: number;
  result?: Pick<TeamResult, "status" | "delivery" | "final" | "limitations" | "correctionCycles"> & { /** Absent des sessions antérieures. */ stop?: TeamResult["stop"] };
  /** Message public. Jamais la cause d'origine. */
  error?: string;
}
/** Contexte fourni avec la demande, pour qu'une reprise suive les mêmes consignes. */
export interface SessionContext { space?: ProjectSpace; history: { role: string; text: string }[] }

export class SessionBusy extends Error { constructor(readonly owner: LockOwner) { super("Projet occupé."); } }
export class SessionUnavailable extends Error {}

const idPattern = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hashPattern = /^[0-9a-f]{64}$/;
const sha256 = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/** Un antivirus ou un lecteur peut retenir un fichier un instant sous Windows. */
async function persist<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await work(); }
    catch (error) {
      if (attempt >= 20 || !["EPERM", "EACCES", "EBUSY"].includes(String((error as NodeJS.ErrnoException).code))) throw error;
      await sleep(50);
    }
  }
}

/** Le fichier est remplacé d'un coup : un lecteur voit l'ancien état ou le nouveau, jamais un mélange. */
async function writeAtomic(path: string, content: string | Buffer): Promise<void> {
  const draft = `${path}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    const file = await open(draft, "wx", 0o600);
    try { await file.writeFile(content); await file.sync(); } finally { await file.close(); }
    await persist(() => rename(draft, path));
  } finally { await rm(draft, { force: true }).catch(() => {}); }
}

/** Dossier des sessions, hors des projets : il n'est ni versionné, ni copié avec eux. */
export const defaultHome = (): string => process.env.ORCHEFLOW_HOME?.trim() || join(homedir(), ".orcheflow");

export type SessionStore = ReturnType<typeof createSessionStore>;
export function createSessionStore(home: string = defaultHome()) {
  const sessions = join(home, "sessions");
  const folderOf = (id: string) => {
    if (!idPattern.test(id)) throw new SessionUnavailable("Identifiant de session invalide.");
    return join(sessions, id);
  };
  const permissionFile = (root: string) => join(home, "permissions", `${sha256(projectKey(root))}.json`);

  async function read(id: string): Promise<Session | undefined> {
    if (!idPattern.test(id)) return;
    let text: string;
    try { text = await persist(() => readFile(join(folderOf(id), "session.json"), "utf8")); }
    catch (error) { if (missing(error)) return; throw error; }
    let value: unknown;
    try { value = JSON.parse(text); } catch { value = undefined; }
    if (!isRecord(value) || value.version !== 1 || value.id !== id || typeof value.folder !== "string" || !Array.isArray(value.files) || !Array.isArray(value.missions)) {
      throw new SessionUnavailable("Cette session est illisible ou vient d’une autre version d’Orcheflow.");
    }
    return value as unknown as Session;
  }

  async function save(session: Session): Promise<void> {
    session.revision++;
    session.updatedAt = new Date().toISOString();
    await mkdir(folderOf(session.id), { recursive: true, mode: 0o700 });
    await writeAtomic(join(folderOf(session.id), "session.json"), JSON.stringify(session));
  }

  async function saveContent(id: string, content: Buffer): Promise<string> {
    const folder = join(folderOf(id), "contents");
    const name = sha256(content);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const known = await readFile(join(folder, name)).catch(() => undefined);
    if (!known?.equals(content)) await writeAtomic(join(folder, name), content);
    return name;
  }
  async function readContent(id: string, name: string): Promise<Buffer> {
    if (!hashPattern.test(name)) throw new SessionUnavailable("Contenu proposé introuvable.");
    const content = await persist(() => readFile(join(folderOf(id), "contents", name)));
    if (sha256(content) !== name) throw new SessionUnavailable("Le contenu enregistré ne correspond plus au diff affiché.");
    return content;
  }

  /**
   * Rapproche l'état enregistré de la réalité : une exécution dont le processus a disparu est interrompue, et un fichier
   * qui a déjà le contenu proposé est appliqué, même si l'arrêt a empêché de l'enregistrer.
   */
  async function reconcile(session: Session): Promise<boolean> {
    let changed = false;
    if (session.state === "running") {
      const owner = await lockOwner(projectKey(session.folder));
      if (owner && owner.operation === "run" && (owner.sessionId === session.id || owner.interface === undefined)) return false;
      session.state = "interrupted";
      for (const mission of session.missions) if (mission.status === "started") mission.status = "interrupted";
      for (const item of session.items) if (item.status === "in-progress") item.status = "todo";
      changed = true;
    }
    // Un dossier absent ferait passer une suppression proposée pour déjà appliquée.
    if (session.refused || !await realpath(session.folder).catch(() => undefined)) return changed;
    for (const file of session.files) {
      if (file.decision === "applied" || await currentHash(session.folder, file.path) !== file.result) continue;
      file.decision = "applied";
      changed = true;
    }
    return changed;
  }

  /** Lecture seule du point de vue de l'utilisateur : possible pendant qu'une autre interface écrit. */
  async function view(id: string): Promise<Session | undefined> {
    const session = await read(id);
    if (!session || !await reconcile(session)) return session;
    // Le rapprochement est enregistré si le projet est libre. Sinon, il sera refait.
    const reserved = await acquireProjectLock(projectKey(session.folder), { operation: "apply", sessionId: id });
    if ("busy" in reserved) return session;
    try {
      const latest = await read(id);
      if (!latest) return;
      if (await reconcile(latest)) await save(latest);
      return latest;
    } finally { await reserved.lock.release(); }
  }

  /** Relit la session sous le verrou du projet, puis enregistre le résultat. */
  async function change<T>(id: string, by: Interface, work: (session: Session) => Promise<T>): Promise<{ session: Session; value: T }> {
    const known = await read(id);
    if (!known) throw new SessionUnavailable("Cette session est introuvable.");
    const reserved = await acquireProjectLock(projectKey(known.folder), { interface: by, operation: "apply", sessionId: id }, 5_000);
    if ("busy" in reserved) throw new SessionBusy(reserved.busy);
    try {
      const session = (await read(id))!;
      await reconcile(session);
      try { return { session, value: await work(session) }; }
      finally { await save(session); }
    } finally { await reserved.lock.release(); }
  }

  return {
    home, read, save, view,
    create(values: Pick<Session, "origin" | "message" | "project" | "folder" | "agents" | "providers" | "permissions" | "maxCalls" | "maxCycles">): Session {
      const now = new Date().toISOString();
      return { version: 1, id: randomUUID(), revision: 0, createdAt: now, updatedAt: now, state: "running", run: 0, items: [], missions: [], decisions: [], checks: [],
        proof: { files: [], frozen: [] }, changedFiles: [], isolated: false, files: [], refused: false, calls: 0, ...values };
    },
    /** Les plus récentes d'abord. Une session illisible est comptée, pas masquée. */
    async list(): Promise<{ sessions: Session[]; unreadable: number }> {
      const found: Session[] = [];
      let unreadable = 0;
      for (const id of await readdir(sessions).catch((error) => { if (missing(error)) return [] as string[]; throw error; })) {
        if (!idPattern.test(id)) continue;
        try {
          const session = await read(id);
          if (!session) continue;
          if (session.state === "running") await reconcile(session);
          found.push(session);
        } catch { unreadable++; }
      }
      return { sessions: found.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), unreadable };
    },
    async saveContext(id: string, context: SessionContext): Promise<void> {
      await mkdir(folderOf(id), { recursive: true, mode: 0o700 });
      await writeAtomic(join(folderOf(id), "context.json"), JSON.stringify(context));
    },
    async readContext(id: string): Promise<SessionContext> {
      try { return JSON.parse(await readFile(join(folderOf(id), "context.json"), "utf8")) as SessionContext; }
      catch (error) { if (missing(error)) return { history: [] }; throw error; }
    },
    saveContent, readContent,
    /** Remplace la proposition. Ce qui a déjà été appliqué reste visible. Les contenus sont écrits avant d'être cités. */
    async publish(session: Session, files: readonly ProposedFile[], content: (path: string) => Promise<Buffer | undefined>): Promise<void> {
      const next: SessionFile[] = [];
      for (const file of files) {
        if (file.result) {
          const saved = await content(file.path);
          if (!saved || await saveContent(session.id, saved) !== file.result) throw new Error("La copie a changé pendant l’enregistrement.");
        }
        next.push({ ...file, decision: "pending" });
      }
      session.files = [...session.files.filter((file) => file.decision === "applied" && !next.some(({ path }) => path === file.path)), ...next];
    },
    /** Supprime les contenus que la session ne cite plus. À appeler sous le verrou, après `save`. */
    async prune(session: Session): Promise<void> {
      const used = new Set([...session.files.map(({ result }) => result), ...session.proof.frozen.map(({ hash }) => hash)]);
      const folder = join(folderOf(session.id), "contents");
      for (const name of await readdir(folder).catch(() => [])) if (!used.has(name)) await rm(join(folder, name), { force: true }).catch(() => {});
    },
    /** Applique un fichier. Un changement déjà appliqué n'est jamais réécrit : le développeur a pu l'éditer depuis. */
    async apply(id: string, path: string, by: Interface): Promise<{ session: Session; value: Decision; already: boolean }> {
      let already = false;
      const { session, value } = await change(id, by, async (session) => {
        if (session.refused) throw new SessionUnavailable("Cette proposition a déjà été refusée.");
        const file = session.files.find((item) => item.path === path);
        if (!file) throw new SessionUnavailable("Ce fichier ne fait pas partie de la proposition.");
        already = file.decision === "applied";
        if (!already) file.decision = await applyChange(session.folder, file, file.result ? await readContent(id, file.result) : undefined, id.slice(0, 8));
        return file.decision;
      });
      return { session, value, already };
    },
    /** Refuse ce qui n'est pas appliqué. Le dossier du développeur n'est pas touché. */
    async refuse(id: string, by: Interface): Promise<Session> {
      const { session } = await change(id, by, async (session) => {
        if (session.refused) throw new SessionUnavailable("Cette proposition a déjà été refusée.");
        session.refused = true;
        for (const file of session.files) if (file.decision !== "applied") file.decision = "refused";
      });
      return session;
    },
    /** Permissions accordées à l'équipe pour un dossier, communes au web et au terminal. */
    async permissions(root: string): Promise<TeamPermissions | undefined> {
      let value: unknown;
      try { value = JSON.parse(await persist(() => readFile(permissionFile(root), "utf8"))); }
      catch (error) { if (missing(error)) return; throw error; }
      if (!isRecord(value) || value.key !== projectKey(root)) return;
      // Installer ou lancer des scripts n'a de sens qu'après une écriture autorisée.
      const write = value.write === true;
      return { write, commands: write && value.commands === true, install: write && value.install === true };
    },
    async savePermissions(root: string, { write, commands, install }: TeamPermissions): Promise<void> {
      await mkdir(join(home, "permissions"), { recursive: true, mode: 0o700 });
      await writeAtomic(permissionFile(root), JSON.stringify({ key: projectKey(root), root: await realpath(root), write, commands, install }));
    },
  };
}

/** La proposition telle que l'affichent les deux interfaces, sans les empreintes. */
export const proposalView = ({ id, refused, files }: Session) =>
  ({ id, refused, files: files.map(({ before: _, result: __, ...file }) => file) });

/** Équipes de la session et agents qui y participaient, tels que configurés à ce moment. */
function sessionTeams({ agents }: Session) {
  const teams = new Map<string, AgentTeam & { agents: object[] }>();
  for (const { team, id, name, provider, model, role } of agents) {
    if (!team) continue;
    if (!teams.has(team.id)) teams.set(team.id, { ...team, agents: [] });
    teams.get(team.id)!.agents.push({ id, name, provider, model, role: role.name });
  }
  return [...teams.values()];
}

/** Session complète pour l'interface web. Un travail interrompu ou en cours montre ce qui est déjà enregistré. */
export function sessionView(session: Session) {
  const { id, revision, origin, state, createdAt, updatedAt, message, project, folder, providers, permissions, requestKind, items, missions, changedFiles, decisions, checks, reproduction, error, calls, maxCalls, maxCycles, isolated } = session;
  const { files, refused } = proposalView(session);
  const proposal = isolated && files.length ? { id, refused, files: files.map(({ diff: _, ...file }) => file) } : undefined;
  const result = session.result ?? (proposal || state !== "running" && (checks.length || reproduction) ? {
    status: "partial" as const, delivery: "incomplete" as const, limitations: [], correctionCycles: 0,
    final: state === "running" ? "Le travail est en cours. Voici les derniers changements enregistrés." : "Le travail s’est arrêté avant la fin. Voici ce qui a été enregistré. Aucune vérification n’a été relancée.",
  } : undefined);
  return { id, revision, origin, state, createdAt, updatedAt, message, project, folder, providers, permissions, requestKind, items, missions, changedFiles, error, maxCalls, maxCycles, teams: sessionTeams(session),
    result: result && { ...result, requestKind, items, checks, changedFiles, decisions, calls, ...(reproduction ? { reproduction } : {}), ...(proposal ? { proposal } : {}) } };
}
export const sessionSummary = ({ id, revision, origin, state, createdAt, updatedAt, message, project, folder, providers, files, refused }: Session) =>
  ({ id, revision, origin, state, createdAt, updatedAt, message, project, folder, providers, files: files.length, applied: files.filter(({ decision }) => decision === "applied").length, refused });
