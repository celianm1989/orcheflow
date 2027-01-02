import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, lstat, readFile, rm } from "node:fs/promises";
import { realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { classifyError, formatError, isRecord, type Provider } from "../errors.js";
import { modelPattern } from "../agent-role.js";
import { defaultRoles } from "../default-roles.js";
import { defaultTeams } from "../default-teams.js";
import type { ListedModel } from "../connectors/codex-models.js";
import type { DialogueAnswer, DialogueQuestion } from "../dialogue.js";
import { sensitiveName } from "../project-context.js";
import { parseSpace } from "../project-space.js";
import { relayDirectory } from "../file-snapshot.js";
import type { Connect, WorkProject } from "../agent-link.js";
import { acquireProjectLock, busyMessage, projectKey, type ProjectLock } from "../project-lock.js";
import { createSessionStore, proposalView, SessionBusy, sessionSummary, SessionUnavailable, sessionView, type SessionStore } from "../session-store.js";
import { runTeamSession } from "../team-session.js";
import { parsePermissions, parseResume, parseTeam, runLimits } from "../team-plan.js";
import { createNarrator, detectLanguage, type NarratedRecord } from "../progress.js";

export type UiProject = WorkProject;
type ListCodexModels = () => Promise<ListedModel[]>;
type PickFolder = (signal: AbortSignal) => Promise<string | undefined>;
// Fichiers de référence compris. Seuls les extraits utiles sont ensuite transmis aux agents.
const limit = 2_000_000;
type PendingAnswer = { question: DialogueQuestion; resolve: (answer: DialogueAnswer) => void; reject: (error: Error) => void };
const assets = new Map([
  ["/", ["index.html", "text/html"]],
  ["/ui.css", ["ui.css", "text/css"]],
  ["/ui.js", ["ui.js", "text/javascript"]],
  ["/conversation-store.js", ["conversation-store.js", "text/javascript"]],
  ["/prompt-builder.js", ["prompt-builder.js", "text/javascript"]],
  ["/prompt-model.js", ["prompt-model.js", "text/javascript"]],
  ["/prompt-templates.js", ["prompt-templates.js", "text/javascript"]],
  ["/professions.js", ["professions.js", "text/javascript"]],
  ["/team-recommender.js", ["team-recommender.js", "text/javascript"]],
  ["/team-advisor.js", ["team-advisor.js", "text/javascript"]],
]);

export function readProjects(raw: string | undefined, defaultRoot: string): UiProject[] {
  const entries: unknown = raw === undefined ? { Orcheflow: defaultRoot } : JSON.parse(raw);
  if (!isRecord(entries) || Object.keys(entries).length < 1 || Object.keys(entries).length > 30) {
    throw new Error("ORCHEFLOW_PROJECTS doit contenir de 1 à 30 projets.");
  }
  return Object.entries(entries).map(([name, path], index) => {
    if (!name.trim() || name.length > 80 || typeof path !== "string" || !isAbsolute(path)) {
      throw new Error("Chaque projet doit avoir un nom et un chemin absolu.");
    }
    const root = realpathSync(path);
    if (!statSync(root).isDirectory()) {
      throw new Error("Chaque projet doit désigner un dossier.");
    }
    return { id: String(index + 1), name, root };
  });
}

class InvalidRequest extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function readRequest(request: IncomingMessage) {
  if (request.headers["content-type"]?.split(";")[0] !== "application/json") {
    throw new InvalidRequest(415, "Envoyez une requête JSON.");
  }
  if (Number(request.headers["content-length"]) > limit) {
    throw new InvalidRequest(413, "Le message et son contexte sont trop longs.");
  }
  const buffers: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) {
      throw new InvalidRequest(413, "Le message et son contexte sont trop longs.");
    }
    buffers.push(chunk);
  }
  let data: unknown;
  try { data = JSON.parse(Buffer.concat(buffers).toString("utf8")); } catch {
    throw new InvalidRequest(400, "JSON invalide.");
  }
  if (!isRecord(data) || typeof data.projectId !== "string" || typeof data.message !== "string" ||
      !data.message.trim() || data.message.length > 8000) {
    throw new InvalidRequest(400, "Projet ou message invalide.");
  }
  const history = data.history;
  if (!Array.isArray(history) || history.length > 6 || !history.every((entry: unknown) =>
    isRecord(entry) && (entry.role === "user" || entry.role === "assistant") &&
    typeof entry.text === "string" && entry.text.length <= 2800)) {
    throw new InvalidRequest(400, "Historique invalide.");
  }
  if (data.workspacePath !== undefined && (typeof data.workspacePath !== "string" || data.workspacePath.length > 2000)) {
    throw new InvalidRequest(400, "Dossier de travail invalide.");
  }
  const space = data.space === undefined ? undefined : parseSpace(data.space);
  if (data.space !== undefined && !space) throw new InvalidRequest(400, "Le contexte du projet est invalide ou trop long.");
  if (data.mode !== "team") throw new InvalidRequest(400, "Ce mode de collaboration n’existe plus. Rechargez la page, puis renvoyez votre demande à l’équipe du projet.");
  const agents = parseTeam(data.agents, data.teams);
  if (!agents) throw new InvalidRequest(400, "Équipe invalide : chaque agent doit avoir un nom, un fournisseur, un modèle et un rôle valides.");
  if (typeof data.maxCalls !== "number" || !Number.isInteger(data.maxCalls) || data.maxCalls < runLimits.minCalls || data.maxCalls > runLimits.maxCalls ||
      typeof data.maxCycles !== "number" || !Number.isInteger(data.maxCycles) || data.maxCycles < 0 || data.maxCycles > runLimits.untilDone) {
    throw new InvalidRequest(400, `Une équipe exige de ${runLimits.minCalls} à ${runLimits.maxCalls} appels et de 0 à ${runLimits.untilDone} cycles de correction.`);
  }
  const permissions = parsePermissions(data.permissions);
  // Ces accords des anciens modes ne valent pas pour une équipe : ils sont refusés, pas ignorés.
  if (data.allowCodexWrite || data.allowProductWrite || !permissions) {
    throw new InvalidRequest(400, "Une équipe n’accepte que les permissions du projet, explicites.");
  }
  if (data.targetAgentId !== undefined && !agents.some(({ id }) => id === data.targetAgentId)) {
    throw new InvalidRequest(400, "L’agent demandé ne participe pas à cette conversation.");
  }
  // Une demande adressée à un agent ne sort pas de cet agent.
  const members = data.targetAgentId === undefined ? agents : agents.filter(({ id }) => id === data.targetAgentId);
  const resume = data.resume === undefined ? undefined : parseResume(data.resume, members);
  if (data.resume !== undefined && !resume) throw new InvalidRequest(400, "L’état du travail à reprendre est invalide.");
  // Une page chargée avant les sessions ne connaît que l'identifiant de la proposition, qui est le même.
  const sessionId = data.sessionId ?? resume?.proposalId;
  if (sessionId !== undefined && typeof sessionId !== "string") throw new InvalidRequest(400, "Session invalide.");
  return {
    projectId: data.projectId, space, workspacePath: (data.workspacePath as string | undefined) ?? "", message: data.message.trim(), history,
    permissions, resume, sessionId, maxCalls: data.maxCalls, maxCycles: data.maxCycles, agents: members,
  };
}

async function readAnswerRequest(request: IncomingMessage): Promise<unknown> {
  if (request.headers["content-type"]?.split(";")[0] !== "application/json") {
    throw new InvalidRequest(415, "Envoyez une réponse JSON.");
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 4000) throw new InvalidRequest(413, "La réponse est trop longue.");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new InvalidRequest(400, "Réponse JSON invalide."); }
}

async function readSmallJson(request: IncomingMessage, maxBytes = 8000): Promise<unknown> {
  if (request.headers["content-type"]?.split(";")[0] !== "application/json") throw new InvalidRequest(415, "Envoyez une requête JSON.");
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new InvalidRequest(413, "La requête est trop longue.");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new InvalidRequest(400, "JSON invalide."); }
}

function inside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function safeExistingDirectory(project: UiProject, relativePath: unknown): string {
  if (typeof relativePath !== "string" || relativePath.length > 2000 || relativePath.includes("\0") || isAbsolute(relativePath)) {
    throw new InvalidRequest(400, "Chemin de dossier invalide.");
  }
  const lexical = resolve(project.root, relativePath);
  if (!inside(project.root, lexical)) throw new InvalidRequest(403, "Le dossier demandé sort du projet sélectionné.");
  let canonical: string;
  try { canonical = realpathSync(lexical); }
  catch { throw new InvalidRequest(404, "Ce dossier n’existe plus ou n’est pas accessible."); }
  if (!inside(project.root, canonical) || !statSync(canonical).isDirectory()) {
    throw new InvalidRequest(403, "Le dossier demandé sort du projet sélectionné.");
  }
  return canonical;
}

function safeFolderName(value: unknown): string {
  if (typeof value !== "string" || value.length < 1 || value.length > 80 || value.trim() !== value ||
      /[<>:"/\\|?*\x00-\x1f]/.test(value) || /[. ]$/.test(value) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(value)) {
    throw new InvalidRequest(400, "Nom de dossier invalide pour Windows.");
  }
  return value;
}

function json(response: ServerResponse, status: number, payload: object) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(payload));
}

function registerPickedFolder(projects: UiProject[], directory: string): UiProject {
  let root: string;
  try {
    if (!isAbsolute(directory) || (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(directory))) {
      throw new Error();
    }
    root = realpathSync(directory);
    if (root === parse(root).root || (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(root)) ||
        !statSync(root).isDirectory()) {
      throw new Error();
    }
  } catch {
    throw new InvalidRequest(400, "Choisissez un dossier de projet local accessible.");
  }
  const existing = projects.find((project) => project.root === root);
  if (existing) return existing;
  if (projects.length >= 30) throw new InvalidRequest(409, "La liste de projets est complète.");

  const label = basename(root).slice(0, 72);
  let name = label;
  for (let suffix = 2; projects.some((project) => project.name === name); suffix++) {
    name = `${label} (${suffix})`;
  }
  const project = { id: randomUUID(), name, root };
  projects.push(project);
  return project;
}

function existingProjectKey(root: string): string {
  try { return projectKey(root, true); }
  catch { throw new InvalidRequest(400, "Le dossier du projet n’est plus accessible."); }
}

export function createUiServer(configuredProjects: readonly UiProject[], connect: Connect, demo = false, pickFolder?: PickFolder, retryDelaysMs: readonly number[] = [], listCodexModels?: ListCodexModels, available: readonly Provider[] = ["Codex", "Claude"], durableStore?: SessionStore) {
  const projects = [...configuredProjects];
  const activeProjects = new Set<string>();
  /** Verrous gardés jusqu'à l'arrêt du serveur, y compris pour les autres processus. */
  const retainedWriteLocks = new Map<string, ProjectLock>();
  const pendingAnswers = new Map<string, PendingAnswer>();
  // Sans dossier de sessions fourni, comme en démonstration, elles ne durent que le temps du serveur.
  const store = durableStore ?? createSessionStore(join(tmpdir(), `orcheflow-sessions-${randomUUID()}`));
  let folderPickerBusy = false;
  const server = createServer({ requestTimeout: 10_000 }, async (request, response) => {
    response.setHeader("cache-control", "no-store");
    response.setHeader("x-content-type-options", "nosniff");
    response.setHeader("referrer-policy", "no-referrer");
    response.setHeader("content-security-policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const address = server.address();
    const host = address && typeof address !== "string" ? `127.0.0.1:${address.port}` : "";
    if (request.headers.host !== host) {
      json(response, 403, { message: "Accès local uniquement." });
      return;
    }

    try {
        const path = request.url ?? "";
        const url = new URL(path, `http://${host}`);
      if (request.method === "GET") {
          const asset = assets.get(url.pathname);
        if (asset) {
          const contents = await readFile(new URL(`../../web/${asset[0]}`, import.meta.url));
          response.writeHead(200, { "content-type": `${asset[1]}; charset=utf-8` });
          response.end(contents);
          return;
        }
        if (url.pathname === "/api/projects") {
          json(response, 200, {
            demo, sensitiveNames: sensitiveName.source, canPickFolder: Boolean(pickFolder), defaultRoles, defaultTeams, modelPattern: modelPattern.source, canListModels: Boolean(listCodexModels), supportsTeams: true, supportsPermissions: true, supportsSessions: true, runLimits, availableProviders: available,
            projects: projects.map(({ id, name, root }) => ({ id, name, root })),
          });
          return;
        }
        if (url.pathname === "/api/proposal") {
          const session = await store.view(url.searchParams.get("id") ?? "");
          if (!session?.isolated) throw new InvalidRequest(404, "Cette proposition n’est plus disponible. Elle date d’une version qui ne les conservait pas, ou sa session a été supprimée.");
          json(response, 200, proposalView(session));
          return;
        }
        if (url.pathname === "/api/sessions") {
          const { sessions, unreadable } = await store.list();
          json(response, 200, { sessions: sessions.slice(0, 100).map(sessionSummary), unreadable });
          return;
        }
        if (url.pathname === "/api/session") {
          const session = await store.view(url.searchParams.get("id") ?? "");
          if (!session) throw new InvalidRequest(404, "Cette session est introuvable.");
          json(response, 200, sessionView(session));
          return;
        }
        if (url.pathname === "/api/permissions") {
          const project = projects.find(({ id }) => id === url.searchParams.get("projectId"));
          if (!project) throw new InvalidRequest(400, "Ce projet n’est pas enregistré.");
          json(response, 200, { permissions: await store.permissions(project.root) ?? null });
          return;
        }
        if (url.pathname === "/api/files") {
          const project = projects.find(({ id }) => id === url.searchParams.get("projectId"));
          if (!project) throw new InvalidRequest(400, "Ce projet n’est pas enregistré.");
          const directory = safeExistingDirectory(project, url.searchParams.get("path") ?? "");
          const entries = await readdir(directory, { withFileTypes: true });
          const visible: Array<{ name: string; kind: "directory" | "file"; path: string }> = [];
          for (const entry of entries.slice(0, 500)) {
            if (entry.isSymbolicLink()) continue;
            const fullPath = resolve(directory, entry.name);
            try {
              if (!inside(project.root, realpathSync(fullPath))) continue;
              const info = await lstat(fullPath);
              if (info.isSymbolicLink()) continue;
              if (info.isDirectory()) visible.push({ name: entry.name, kind: "directory", path: relative(project.root, fullPath) });
              else if (info.isFile()) visible.push({ name: entry.name, kind: "file", path: relative(project.root, fullPath) });
            } catch { /* Entries disappearing during a refresh are omitted. */ }
          }
          visible.sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory") || a.name.localeCompare(b.name));
          json(response, 200, { path: relative(project.root, directory), entries: visible });
          return;
        }
        if (url.pathname === "/api/files/snapshot") {
          const project = projects.find(({ id }) => id === url.searchParams.get("projectId"));
          if (!project) throw new InvalidRequest(400, "Ce projet n’est pas enregistré.");
          const start = safeExistingDirectory(project, url.searchParams.get("path") ?? "");
          const pending = [{ directory: start, depth: 0 }];
          const files: Array<{ path: string; size: number; modifiedAt: number }> = [];
          while (pending.length && files.length < 1500) {
            const current = pending.shift()!;
            if (current.depth > 8) continue;
            let entries;
            try { entries = await readdir(current.directory, { withFileTypes: true }); } catch { continue; }
            for (const entry of entries) {
              // Dépendances, build et dépôt Git : des milliers de fichiers qui ne sont pas du travail livré.
              if (entry.isDirectory() && ["node_modules", ".next", ".git"].includes(entry.name)) continue;
              if (entry.name === relayDirectory || entry.isSymbolicLink() || files.length >= 1500) continue;
              const fullPath = resolve(current.directory, entry.name);
              try {
                if (!inside(project.root, realpathSync(fullPath))) continue;
                const info = await lstat(fullPath);
                if (info.isSymbolicLink()) continue;
                if (info.isDirectory()) pending.push({ directory: fullPath, depth: current.depth + 1 });
                else if (info.isFile()) files.push({ path: relative(project.root, fullPath), size: info.size, modifiedAt: info.mtimeMs });
              } catch { /* Entries disappearing during a snapshot are omitted. */ }
            }
          }
          json(response, 200, { truncated: pending.length > 0 || files.length >= 1500, files });
          return;
        }
      }
      if (request.method !== "POST" || !["/api/run", "/api/projects/pick", "/api/models/codex", "/api/answer", "/api/projects/register", "/api/folders/create", "/api/folders/open", "/api/proposal/apply", "/api/proposal/refuse", "/api/permissions"].includes(url.pathname)) {
        json(response, 404, { message: "Route inconnue." });
        return;
      }
      if (request.headers.origin !== `http://${host}`) {
        json(response, 403, { message: "Envoi autorisé depuis l’interface locale uniquement." });
        return;
      }
      if (url.pathname === "/api/models/codex") {
        if (!listCodexModels) throw new InvalidRequest(501, "La liste des modèles Codex est indisponible sur ce serveur.");
        let models: ListedModel[];
        try { models = await listCodexModels(); }
        catch { throw new InvalidRequest(502, "La CLI Codex n’a pas fourni sa liste de modèles."); }
        json(response, 200, { models });
        return;
      }
      if (url.pathname === "/api/projects/register") {
        const body = await readSmallJson(request);
        if (!isRecord(body) || typeof body.root !== "string") throw new InvalidRequest(400, "Dossier à restaurer invalide.");
        const project = registerPickedFolder(projects, body.root);
        json(response, 200, { project });
        return;
      }
      if (url.pathname === "/api/folders/create" || url.pathname === "/api/folders/open") {
        const body = await readSmallJson(request);
        if (!isRecord(body) || typeof body.projectId !== "string") throw new InvalidRequest(400, "Projet invalide.");
        const project = projects.find(({ id }) => id === body.projectId);
        if (!project) throw new InvalidRequest(400, "Ce projet n’est pas enregistré.");
        const directory = safeExistingDirectory(project, body.path ?? "");
        if (url.pathname === "/api/folders/create") {
          const name = safeFolderName(body.name);
          const target = resolve(directory, name);
          if (!inside(project.root, target)) throw new InvalidRequest(403, "Le dossier demandé sort du projet sélectionné.");
          try { await mkdir(target); }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new InvalidRequest(409, "Un fichier ou dossier porte déjà ce nom.");
            throw error;
          }
          const canonical = realpathSync(target);
          if (!inside(project.root, canonical)) throw new InvalidRequest(403, "Le dossier créé sort du projet sélectionné.");
          json(response, 201, { path: relative(project.root, canonical), name });
          return;
        }
        if (process.platform !== "win32") throw new InvalidRequest(501, "Ouverture dans l’Explorateur Windows indisponible sur ce système.");
        const child = spawn("explorer.exe", [directory], { windowsHide: true, stdio: "ignore" });
        await new Promise<void>((resolveSpawn, rejectSpawn) => {
          child.once("spawn", resolveSpawn);
          child.once("error", rejectSpawn);
        });
        json(response, 200, { opened: true });
        return;
      }
      if (url.pathname === "/api/proposal/apply" || url.pathname === "/api/proposal/refuse") {
        const body = await readSmallJson(request);
        const applying = url.pathname === "/api/proposal/apply";
        if (!isRecord(body) || typeof body.id !== "string" || (applying && typeof body.path !== "string")) throw new InvalidRequest(400, "Proposition invalide.");
        const known = await store.read(body.id);
        if (!known) throw new InvalidRequest(404, "Cette proposition n’est plus disponible. Relancez la demande.");
        const key = projectKey(known.folder);
        if (activeProjects.has(key)) throw new InvalidRequest(409, "Une opération est déjà en cours sur ce projet.");
        // Le verrou du projet empêche une exécution de démarrer pendant l'application, ici comme dans un autre processus.
        activeProjects.add(key);
        try {
          if (applying) {
            const path = body.path as string;
            if (known.refused) throw new InvalidRequest(409, "Cette proposition a déjà été refusée.");
            if (!known.files.some((file) => file.path === path)) throw new InvalidRequest(400, "Ce fichier ne fait pas partie de la proposition.");
            const { session, value: decision, already } = await store.apply(body.id, path, "web").catch((error) => {
              if (error instanceof SessionBusy || error instanceof SessionUnavailable) throw error;
              throw new InvalidRequest(500, `« ${path} » n’a pas pu être appliqué. Vérifiez qu’aucun programme n’utilise ce fichier, puis réessayez.`);
            });
            json(response, decision === "conflict" ? 409 : 200, { decision, already, ...(decision === "conflict"
              ? { message: `« ${path} » a changé depuis le début de la mission. Votre version est conservée, rien n’a été écrit.` } : {}), proposal: proposalView(session) });
          } else json(response, 200, { proposal: proposalView(await store.refuse(body.id, "web")) });
        } finally { activeProjects.delete(key); }
        return;
      }
      if (url.pathname === "/api/permissions") {
        const body = await readSmallJson(request);
        const project = isRecord(body) ? projects.find(({ id }) => id === body.projectId) : undefined;
        const permissions = isRecord(body) && body.permissions !== undefined ? parsePermissions(body.permissions) : undefined;
        if (!project || !permissions) throw new InvalidRequest(400, "Permissions invalides.");
        await store.savePermissions(project.root, permissions);
        json(response, 200, { permissions: await store.permissions(project.root) });
        return;
      }
      if (url.pathname === "/api/answer") {
        const answer = await readAnswerRequest(request);
        if (!isRecord(answer) || typeof answer.questionId !== "string" || !isRecord(answer.answer)) {
          throw new InvalidRequest(400, "Réponse à la question invalide.");
        }
        const pending = pendingAnswers.get(answer.questionId);
        if (!pending) throw new InvalidRequest(409, "Cette question n’est plus en attente.");
        const values = answer.answer.values;
        const other = answer.answer.other;
        if (!Array.isArray(values) || values.length > 8 || !values.every((item) => typeof item === "string" && item.length <= 1200) ||
            (other !== undefined && (typeof other !== "string" || other.length > 1200))) {
          throw new InvalidRequest(400, "Réponse à la question invalide.");
        }
        const { question } = pending;
        if (question.kind === "single" && (values.length !== 1 || values[0] === "__other__" && !other?.trim()) ||
            question.kind === "multiple" && values.length < 1 && !other?.trim() ||
            question.kind === "free" && (values.length !== 1 || !values[0].trim()) ||
            values.some((value) => question.kind !== "free" && value !== "__other__" && !question.options.includes(value)) ||
            values.includes("__other__") && !question.allowOther ||
            (other !== undefined && !question.allowOther)) {
          throw new InvalidRequest(400, "La réponse ne correspond pas aux choix proposés.");
        }
        pendingAnswers.delete(answer.questionId);
        pending.resolve({ values: values.map((value) => value.trim()), ...(other ? { other: other.trim() } : {}) });
        json(response, 200, { accepted: true });
        return;
      }
      if (url.pathname === "/api/projects/pick") {
        if (!pickFolder) throw new InvalidRequest(501, "Sélecteur de dossiers indisponible sur ce serveur.");
        if (Number(request.headers["content-length"] ?? 0) !== 0 || request.headers["transfer-encoding"]) {
          throw new InvalidRequest(400, "Choisissez le dossier dans la fenêtre Windows.");
        }
        if (folderPickerBusy || activeProjects.size) throw new InvalidRequest(409, "Une exécution ou une sélection est déjà en cours.");
        folderPickerBusy = true;
        const controller = new AbortController();
        response.once("close", () => { if (!response.writableEnded) controller.abort(); });
        try {
          const directory = await pickFolder(controller.signal);
          if (response.destroyed) return;
          if (!directory) {
            json(response, 200, { project: null });
            return;
          }
          const project = registerPickedFolder(projects, directory);
          json(response, 200, { project });
        } finally {
          folderPickerBusy = false;
        }
        return;
      }
      const input = await readRequest(request);
      if (response.destroyed) return;
      const registeredProject = projects.find(({ id }) => id === input.projectId);
      if (!registeredProject) {
        json(response, 400, { message: "Ce projet n’est pas enregistré." });
        return;
      }
      const selectedRoot = safeExistingDirectory(registeredProject, input.workspacePath);
      const project: UiProject = { ...registeredProject, root: selectedRoot, name: input.workspacePath ? basename(selectedRoot) || registeredProject.name : registeredProject.name };
      if (folderPickerBusy) {
        json(response, 409, { message: "Une sélection de dossier est en cours." });
        return;
      }
      // L'écriture peut être accordée en cours d'exécution : le dossier est toujours réservé.
      const key = existingProjectKey(project.root);
      if (activeProjects.has(key)) {
        json(response, 409, { message: "Une exécution est déjà en cours sur ce projet." });
        return;
      }
      if (retainedWriteLocks.has(key)) {
        json(response, 409, { message: "Ce projet reste verrouillé après un arrêt non confirmé de l’agent autorisé à écrire. Redémarrez le serveur Orcheflow avant de relancer une exécution." });
        return;
      }
      activeProjects.add(key);
      let lock: ProjectLock;
      let previous;
      try {
        const reserved = await acquireProjectLock(key, { interface: "web", operation: "run" }, 5_000);
        if ("busy" in reserved) throw new InvalidRequest(409, busyMessage(reserved.busy));
        lock = reserved.lock;
        try {
          // Relue sous le verrou : un terminal a pu la faire avancer.
          previous = input.sessionId ? await store.read(input.sessionId) : undefined;
          if (input.sessionId && (!previous || previous.refused || projectKey(previous.folder) !== key)) {
            throw new InvalidRequest(409, "La proposition à reprendre n’est plus disponible. Envoyez à nouveau la demande.");
          }
          if (previous?.state === "completed") throw new InvalidRequest(409, "Ce travail est déjà terminé. Rechargez la page pour voir son résultat.");
        } catch (error) { await lock.release(); throw error; }
      } catch (error) { activeProjects.delete(key); throw error; }
      let retainWriteLock = false;
      const controller = new AbortController();
      const onUnconfirmedWrite = () => { retainWriteLock = true; };
      const write = (record: object) => {
        if (!response.destroyed && !response.writableEnded) response.write(`${JSON.stringify(record)}\n`);
      };
      const narrator = createNarrator(detectLanguage(input.message), write);
      // Le message d'avancement précède l'événement qu'il décrit.
      const send = <T extends NarratedRecord>(record: T) => {
        narrator.observe(record);
        write(record);
      };
      response.once("close", () => { if (!response.writableEnded) controller.abort(); });
      try {
        response.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8" });
        const askUser = (question: DialogueQuestion, signal?: AbortSignal) => new Promise<DialogueAnswer>((resolve, reject) => {
          const abort = () => {
            pendingAnswers.delete(question.id);
            reject(new DOMException("Workflow annulé", "AbortError"));
          };
          if (signal?.aborted) { abort(); return; }
          signal?.addEventListener("abort", abort, { once: true });
          pendingAnswers.set(question.id, { question,
            resolve(answer) { signal?.removeEventListener("abort", abort); resolve(answer); },
            reject(error) { signal?.removeEventListener("abort", abort); reject(error); },
          });
        });
        const session = previous ?? store.create({ origin: "web", message: input.message, project: { name: registeredProject.name, root: registeredProject.root }, folder: project.root,
          agents: input.agents, providers: [], permissions: input.permissions, maxCalls: input.maxCalls, maxCycles: input.maxCycles });
        lock.owner.sessionId = session.id;
        // Une permission retirée depuis le terminal l'emporte sur une page restée ouverte.
        Object.assign(session, { permissions: await store.permissions(registeredProject.root) ?? input.permissions, maxCalls: input.maxCalls, maxCycles: input.maxCycles });
        await runTeamSession(session, { agents: input.agents, history: input.history as { role: string; text: string }[], space: input.space, resume: input.resume },
          { store, connect, available, retryDelaysMs, demo, askUser, narrator, write, onUnconfirmedWrite, signal: controller.signal });
      } catch (error) {
        const failure = classifyError(error);
        const message = retainWriteLock
          ? `${formatError(failure)} Le projet reste verrouillé jusqu’au redémarrage du serveur, car l’arrêt du processus autorisé n’a pas été confirmé.`
          : formatError(failure);
        send({
          type: "error", message,
          diagnostic: {
            code: failure.code, provider: failure.provider, stage: failure.stage,
            timeoutMs: failure.timeoutMs, exitCode: failure.exitCode,
            launcherTermination: failure.launcherTermination,
          },
          projectLockRetained: retainWriteLock,
        });
      } finally {
        if (retainWriteLock) {
          lock.owner.operation = "retained";
          retainedWriteLocks.set(key, lock);
        } else await lock.release();
        activeProjects.delete(key);
        response.end();
      }
    } catch (error) {
      if (response.destroyed) return;
      if (!response.headersSent) {
        response.setHeader("connection", "close");
        const known = error instanceof SessionBusy ? { status: 409, message: busyMessage(error.owner) } : error instanceof SessionUnavailable ? { status: 409, message: error.message }
          : error instanceof InvalidRequest ? error : { status: 500, message: "Impossible de préparer cette exécution." };
        json(response, known.status, {
          message: known.message,
        });
      } else {
        response.end();
      }
    }
  });
  server.once("close", () => {
    for (const lock of retainedWriteLocks.values()) void lock.release();
    if (!durableStore) void rm(store.home, { recursive: true, force: true }).catch(() => {});
  });
  return server;
}
