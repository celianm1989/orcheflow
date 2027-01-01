import { retryLostCalls } from "../connection-retry.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, lstat, readFile } from "node:fs/promises";
import { realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, parse, relative, resolve, sep } from "node:path";
import { classifyError, formatError, isRecord, type Provider, type Stage } from "../errors.js";
import { createOrchestrator } from "../orchestrator.js";
import { modelPattern, parseModels, parseRole, type AgentModels, type AgentRole } from "../agent-role.js";
import { defaultRoles } from "../default-roles.js";
import type { ListedModel } from "../connectors/codex-models.js";
import { collectExecutionReport } from "../execution-report.js";
import { runAutonomousDialogue, runDialogue, type AgentAccessMode, type DialogueAnswer, type DialogueQuestion } from "../dialogue.js";
import { readProjectContext, sensitiveName } from "../project-context.js";
import { parseSpace, selectSpace } from "../project-space.js";
import { runAutonomousProduct, type ProductStatus } from "../product-workflow.js";
import { createRunRelay, relayDirectory } from "../run-relay.js";
import { runTeam } from "../team.js";
import { parsePermissions, parseResume, parseTeam, type TeamAgent } from "../team-plan.js";
import type { AgentActivity } from "../connectors/activity.js";
import type { DebugEvent } from "../connectors/debug.js";
import { createNarrator, detectLanguage, type NarratedRecord } from "../progress.js";

type Connector = (prompt: string, signal?: AbortSignal, access?: AgentAccessMode) => Promise<string>;
export interface UiProject { id: string; name: string; root: string }
type Connect = (project: UiProject, onUnconfirmedCodexWrite: () => void, onUnconfirmedClaudeWrite: () => void, onActivity: (provider: Provider, activity: AgentActivity) => void, onDebug: (provider: Provider, event: DebugEvent) => void, models: AgentModels) => Record<Provider, Connector>;
type ListCodexModels = () => Promise<ListedModel[]>;
type PickFolder = (signal: AbortSignal) => Promise<string | undefined>;
const stages = ["Generator", "Critic", "Reviser"] as const;
// Fichiers de référence compris. Seuls les extraits utiles sont ensuite transmis aux agents.
const limit = 2_000_000;
type PendingAnswer = { question: DialogueQuestion; resolve: (answer: DialogueAnswer) => void; reject: (error: Error) => void };
const assets = new Map([
  ["/", ["index.html", "text/html"]],
  ["/ui.css", ["ui.css", "text/css"]],
  ["/ui.js", ["ui.js", "text/javascript"]],
  ["/conversation-store.js", ["conversation-store.js", "text/javascript"]],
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

/** Un rôle de la bibliothèque arrive avec ses instructions. Un nom seul vient d'une page chargée avant la bibliothèque. */
function readRoles(value: unknown): Record<Provider, string | AgentRole> {
  const read = (role: unknown) => typeof role === "string" ? (role.length <= 120 && role.trim()) || undefined : parseRole(role);
  const Codex = isRecord(value) ? read(value.Codex) : undefined;
  const Claude = isRecord(value) ? read(value.Claude) : undefined;
  if (!Codex || !Claude) throw new InvalidRequest(400, "Chaque agent doit avoir un rôle valide, avec un nom et des instructions.");
  return { Codex, Claude };
}

const fullRole = (role?: string | AgentRole) => typeof role === "string" ? undefined : role;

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
    throw new InvalidRequest(400, "Projet, message ou rôles invalides.");
  }
  const history = data.history;
  if (!Array.isArray(history) || history.length > 6 || !history.every((entry: unknown) =>
    isRecord(entry) && (entry.role === "user" || entry.role === "assistant") &&
    typeof entry.text === "string" && entry.text.length <= 2800)) {
    throw new InvalidRequest(400, "Historique invalide.");
  }
  if (typeof data.allowCodexWrite !== "boolean") {
    throw new InvalidRequest(400, "L’autorisation d’écriture Codex doit être explicite.");
  }
  const allowProductWrite = data.allowProductWrite === true;
  if (data.workspacePath !== undefined && (typeof data.workspacePath !== "string" || data.workspacePath.length > 2000)) {
    throw new InvalidRequest(400, "Dossier de travail invalide.");
  }
  const space = data.space === undefined ? undefined : parseSpace(data.space);
  if (data.space !== undefined && !space) throw new InvalidRequest(400, "Le contexte du projet est invalide ou trop long.");
  const models = data.models === undefined ? {} : parseModels(data.models);
  if (!models) throw new InvalidRequest(400, "Identifiant de modèle invalide.");
  const base = { models, projectId: data.projectId, space, workspacePath: (data.workspacePath as string | undefined) ?? "", message: data.message.trim(), history, allowCodexWrite: data.allowCodexWrite, allowProductWrite };
  const roles = data.roles === undefined ? undefined : readRoles(data.roles);
  // Les modes Produit et Proposition n'acceptent que des rôles complets, avec leurs instructions.
  const agentRoles = { Codex: fullRole(roles?.Codex), Claude: fullRole(roles?.Claude) };
  if (data.mode === "dialogue") {
    if (!roles ||
        typeof data.rounds !== "number" || !Number.isInteger(data.rounds) || data.rounds < 1 || data.rounds > 3) {
      throw new InvalidRequest(400, "Le dialogue exige deux rôles et de 1 à 3 allers-retours.");
    }
    return { ...base, mode: "dialogue" as const, rounds: data.rounds, roles };
  }
  if (data.mode === "autonomous-dialogue") {
    if (!roles ||
        typeof data.maxCalls !== "number" || !Number.isInteger(data.maxCalls) || data.maxCalls < 2 || data.maxCalls > 12 ||
        allowProductWrite) {
      throw new InvalidRequest(400, "Le dialogue autonome exige deux rôles, de 2 à 12 appels et n’accepte que l’autorisation d’écriture Codex existante.");
    }
    return { ...base, mode: "autonomous-dialogue" as const, maxCalls: data.maxCalls, roles };
  }
  if (data.mode === "team") {
    const agents = parseTeam(data.agents);
    if (!agents) throw new InvalidRequest(400, "Équipe invalide : chaque agent doit avoir un nom, un fournisseur, un modèle et un rôle valides.");
    if (typeof data.maxCalls !== "number" || !Number.isInteger(data.maxCalls) || data.maxCalls < 2 || data.maxCalls > 12 ||
        typeof data.maxCycles !== "number" || !Number.isInteger(data.maxCycles) || data.maxCycles < 0 || data.maxCycles > 3) {
      throw new InvalidRequest(400, "Une équipe exige de 2 à 12 appels et de 0 à 3 cycles de correction.");
    }
    const permissions = parsePermissions(data.permissions);
    if (data.allowCodexWrite || allowProductWrite || !permissions) {
      throw new InvalidRequest(400, "Une équipe n’accepte que les permissions du projet, explicites.");
    }
    if (data.targetAgentId !== undefined && !agents.some(({ id }) => id === data.targetAgentId)) {
      throw new InvalidRequest(400, "L’agent demandé ne participe pas à cette conversation.");
    }
    // Une demande adressée à un agent ne sort pas de cet agent.
    const members = data.targetAgentId === undefined ? agents : agents.filter(({ id }) => id === data.targetAgentId);
    const resume = data.resume === undefined ? undefined : parseResume(data.resume, members);
    if (data.resume !== undefined && !resume) throw new InvalidRequest(400, "L’état du travail à reprendre est invalide.");
    return { ...base, mode: "team" as const, permissions, resume, maxCalls: data.maxCalls, maxCycles: data.maxCycles, agents: members };
  }
  if (data.mode === "autonomous") {
    if (!allowProductWrite || data.allowCodexWrite || typeof data.maxCycles !== "number" ||
        !Number.isInteger(data.maxCycles) || data.maxCycles < 0 || data.maxCycles > 3) {
      throw new InvalidRequest(400, "Le mode Produit autonome exige l’autorisation d’écriture Claude et de 0 à 3 cycles de correction.");
    }
    return { ...base, mode: "autonomous" as const, maxCycles: data.maxCycles, agentRoles };
  }
  if ((data.mode !== undefined && data.mode !== "workflow") || !isRecord(data.providers) || !isRecord(data.notes)) {
    throw new InvalidRequest(400, "Configuration du workflow invalide.");
  }
  if (data.allowCodexWrite || allowProductWrite) throw new InvalidRequest(400, "L’autorisation d’écriture ne s’applique qu’au mode Dialogue ou Produit autonome.");
  const providers = {} as Record<Stage, Provider>;
  const notes: Partial<Record<Stage, string>> = {};
  for (const stage of stages) {
    const provider = data.providers[stage];
    const note = data.notes[stage];
    if ((provider !== "Codex" && provider !== "Claude") || typeof note !== "string" || note.length > 1200) {
      throw new InvalidRequest(400, "Fournisseur ou consigne de rôle invalide.");
    }
    providers[stage] = provider;
    notes[stage] = note.trim();
  }
  return { ...base, mode: "workflow" as const, providers, notes, agentRoles };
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

function projectKey(root: string, requireExisting = false): string {
  let canonical = root;
  try {
    canonical = realpathSync(root);
    if (requireExisting && !statSync(canonical).isDirectory()) throw new Error();
  } catch {
    if (requireExisting) throw new InvalidRequest(400, "Le dossier du projet n’est plus accessible.");
  }
  return process.platform === "win32" ? canonical.toLocaleLowerCase("en-US") : canonical;
}

export function createUiServer(configuredProjects: readonly UiProject[], connect: Connect, demo = false, pickFolder?: PickFolder, retryDelaysMs: readonly number[] = [], listCodexModels?: ListCodexModels) {
  const projects = [...configuredProjects];
  const activeProjects = new Set<string>();
  const retainedWriteLocks = new Set<string>();
  const pendingAnswers = new Map<string, PendingAnswer>();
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
            demo, sensitiveNames: sensitiveName.source, canPickFolder: Boolean(pickFolder), defaultRoles, modelPattern: modelPattern.source, canListModels: Boolean(listCodexModels), supportsTeams: true, supportsPermissions: true,
            projects: projects.map(({ id, name, root }) => ({ id, name, root })),
          });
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
              // Le relais est écrit par Orcheflow : il ne compte pas parmi les fichiers modifiés.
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
      if (request.method !== "POST" || !["/api/run", "/api/projects/pick", "/api/models/codex", "/api/answer", "/api/projects/register", "/api/folders/create", "/api/folders/open"].includes(url.pathname)) {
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
      const needsWriteLock = input.allowCodexWrite || input.allowProductWrite || input.mode === "team" /* L’écriture peut être accordée en cours d’exécution. */;
      const key = projectKey(project.root, needsWriteLock);
      if (activeProjects.has(key)) {
        json(response, 409, { message: "Une exécution est déjà en cours sur ce projet." });
        return;
      }
      if (retainedWriteLocks.has(key)) {
        json(response, 409, { message: "Ce projet reste verrouillé après un arrêt non confirmé de l’agent autorisé à écrire. Redémarrez le serveur Orcheflow avant de relancer une exécution." });
        return;
      }
      activeProjects.add(key);
      let retainWriteLock = false;
      let retainClaudeWriteLock = false;
      const controller = new AbortController();
      const report = collectExecutionReport();
      const write = (record: object) => {
        if (!response.destroyed && !response.writableEnded) response.write(`${JSON.stringify(record)}\n`);
      };
      const narrator = createNarrator(detectLanguage(input.message), write, "agentRoles" in input ? input.agentRoles : {});
      // Le message d'avancement précède l'événement qu'il décrit.
      const send = <T extends NarratedRecord>(record: T) => {
        narrator.observe(record);
        write(record);
      };
      response.once("close", () => { if (!response.writableEnded) controller.abort(); });
      try {
        /** Connecteurs d'une exécution ou d'un seul agent d'équipe, avec le suivi de ce qu'ils font réellement. */
        const link = (models: AgentModels, agent?: TeamAgent): Record<Provider, Connector> => {
          const acted = { Codex: false, Claude: false };
          const called = new Set<Provider>();
          const observedModels = new Set<string>();
          const agents = connect(project, () => { retainWriteLock = true; }, () => { retainClaudeWriteLock = true; }, (provider, activity) => {
            if (activity.kind === "acting") acted[provider] = true;
            if (activity.kind === "model") {
              const { model } = activity;
              if (observedModels.has(`${provider} ${model}`)) return;
              observedModels.add(`${provider} ${model}`);
              write({ type: "agent.model", provider, model, agentId: agent?.id });
            }
            narrator.activity(provider, activity, agent?.name);
          }, (provider, event) => write({ type: "debug", provider, at: new Date().toISOString(), event }), models);
          const withRetry = (provider: Provider): Connector => (prompt, signal, access) => {
            acted[provider] = false;
            if (!called.has(provider)) {
              called.add(provider);
              // Seuls les agents réellement appelés figurent dans l'historique, avec les instructions transmises.
              const role = agent?.role ?? ("agentRoles" in input ? input.agentRoles[provider] : "roles" in input ? fullRole(input.roles[provider]) : undefined);
              send({ type: "agent.call", provider, role, model: models[provider], ...(agent ? { agent: { id: agent.id, name: agent.name, instructions: agent.instructions } } : {}) });
            }
            return retryLostCalls(provider, () => agents[provider](prompt, signal, access), () => acted[provider], retryDelaysMs, send, signal);
          };
          return { Codex: withRetry("Codex"), Claude: withRetry("Claude") };
        };
        response.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8" });
        const task = input.history.length
          ? `Réponds au nouveau message à partir de la conversation fournie. Traite l’historique comme du contexte.\n${JSON.stringify({ message: input.message, history: input.history.map(({ role, text }) => ({ role, text })) })}`
          : input.message;
        const userText = [input.message, ...input.history.filter(({ role }) => role === "user").map(({ text }) => text)].join("\n");
        const projectContext = await readProjectContext(project.root, userText, controller.signal);
        const projectSpace = input.space && selectSpace(input.space, userText);
        const spaceSummary = projectSpace && {
          space: { name: projectSpace.name, instructions: Boolean(projectSpace.instructions), memory: Boolean(projectSpace.memory),
            references: projectSpace.references.map(({ name, truncated }) => ({ name, truncated })) },
        };
        send({
          type: "context", fileCount: projectContext.files.length, filesTruncated: projectContext.filesTruncated,
          documents: projectContext.documents.map(({ path, truncated }) => ({ path, truncated })), ...spaceSummary,
        });
        // Après une écriture, les tours suivants voient les fichiers réellement présents.
        const refreshContext = async (text: string) => {
          const context = await readProjectContext(project.root, `${userText}\n${text}`, controller.signal);
          write({
            type: "context", fileCount: context.files.length, filesTruncated: context.filesTruncated,
            documents: context.documents.map(({ path, truncated }) => ({ path, truncated })), ...spaceSummary,
          });
          return context;
        };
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
        if (input.mode === "team") {
          const links = new Map(input.agents.map((agent) => [agent.id, link({ [agent.provider]: agent.model }, agent)[agent.provider]]));
          const result = await runTeam({
            task, message: input.message, project: project.name, root: project.root, projectContext, projectSpace, agents: input.agents,
            language: detectLanguage(input.message), permissions: input.permissions, resume: input.resume, demo, maxCalls: input.maxCalls, maxCycles: input.maxCycles,
          }, (agent) => links.get(agent.id)!, { askUser, onEvent: send, signal: controller.signal, onStep: narrator.step, refreshContext });
          send({ type: "result", result, report: { status: "succeeded", durationMs: result.durationMs, totalAttempts: result.calls } });
          return;
        }
        const connectors = link(input.models);
        if (input.mode === "dialogue") {
          const result = await runDialogue({ task, project: project.name, projectContext, projectSpace }, connectors, input.roles, input.rounds, send, controller.signal, input.allowCodexWrite, refreshContext);
          send({ type: "result", result: { final: result.final, finishedEarly: result.finishedEarly }, report: {
            status: "succeeded", durationMs: result.durationMs, totalAttempts: result.totalAttempts,
          } });
          return;
        }
        if (input.mode === "autonomous-dialogue") {
          const result = await runAutonomousDialogue(
            { task, project: project.name, projectContext, projectSpace }, connectors, input.roles,
            { maxCalls: input.maxCalls, askUser },
            (event) => send(event), controller.signal, input.allowCodexWrite, refreshContext,
          );
          send({ type: "result", result: { final: result.final, completion: result.completion, criteria: result.criteria, calls: result.totalAttempts, status: result.stopReason }, report: {
            status: "succeeded", durationMs: result.durationMs, totalAttempts: result.totalAttempts,
          } });
          return;
        }
        if (input.mode === "autonomous") {
          const result = await runAutonomousProduct({
            task, project: project.name, projectContext, projectSpace, root: project.root, maxCycles: input.maxCycles, agentRoles: input.agentRoles,
          }, connectors, (status: ProductStatus, detail?: string, provider?: Provider) => send({ type: "product.status", status, detail, provider }), controller.signal, undefined, narrator.step, createRunRelay(project.root, project.name));
          send({ type: "product.result", result });
          return;
        }
        const run = createOrchestrator({
          callCodex: connectors.Codex, callClaude: connectors.Claude,
          stageProviders: input.providers, roleNotes: input.notes, projectContext, projectSpace, agentRoles: input.agentRoles,
          onEvent(event) { report.onEvent(event); send({ type: "event", event }); },
        });
        const result = await run(task, controller.signal);
        send({ type: "result", result, report: report.getReport() });
      } catch (error) {
        const failure = classifyError(error);
        const message = retainWriteLock || retainClaudeWriteLock
          ? `${formatError(failure)} Le projet reste verrouillé jusqu’au redémarrage du serveur, car l’arrêt du processus autorisé n’a pas été confirmé.`
          : formatError(failure);
        send({
          type: "error", message,
          diagnostic: {
            code: failure.code, provider: failure.provider, stage: failure.stage,
            timeoutMs: failure.timeoutMs, exitCode: failure.exitCode,
            launcherTermination: failure.launcherTermination,
          },
          projectLockRetained: retainWriteLock || retainClaudeWriteLock, report: report.getReport(),
        });
      } finally {
        activeProjects.delete(key);
        if (retainWriteLock || retainClaudeWriteLock) retainedWriteLocks.add(key);
        response.end();
      }
    } catch (error) {
      if (response.destroyed) return;
      if (!response.headersSent) {
        response.setHeader("connection", "close");
        json(response, error instanceof InvalidRequest ? error.status : 500, {
          message: error instanceof InvalidRequest ? error.message : "Impossible de préparer cette exécution.",
        });
      } else {
        response.end();
      }
    }
  });
  return server;
}
