import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { classifyError, formatError, isRecord, type Provider, type Stage } from "../errors.js";
import { createOrchestrator } from "../orchestrator.js";
import { collectExecutionReport } from "../execution-report.js";

type Connector = (prompt: string, signal?: AbortSignal) => Promise<string>;
export interface UiProject { id: string; name: string; root: string }
type Connect = (project: UiProject) => Record<Provider, Connector>;
const stages = ["Generator", "Critic", "Reviser"] as const;
const limit = 48_000;
const assets = new Map([
  ["/", ["index.html", "text/html"]],
  ["/ui.css", ["ui.css", "text/css"]],
  ["/ui.js", ["ui.js", "text/javascript"]],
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
      !data.message.trim() || data.message.length > 8000 || !isRecord(data.providers) || !isRecord(data.notes)) {
    throw new InvalidRequest(400, "Projet, message ou rôles invalides.");
  }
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
  const history = data.history;
  if (!Array.isArray(history) || history.length > 6 || !history.every((entry: unknown) =>
    isRecord(entry) && (entry.role === "user" || entry.role === "assistant") &&
    typeof entry.text === "string" && entry.text.length <= 2800)) {
    throw new InvalidRequest(400, "Historique invalide.");
  }
  return { projectId: data.projectId, message: data.message.trim(), history, providers, notes };
}

function json(response: ServerResponse, status: number, payload: object) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(payload));
}

export function createUiServer(projects: readonly UiProject[], connect: Connect, demo = false) {
  let busy = false;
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
      if (request.method === "GET") {
        const asset = assets.get(path);
        if (asset) {
          const contents = await readFile(new URL(`../../web/${asset[0]}`, import.meta.url));
          response.writeHead(200, { "content-type": `${asset[1]}; charset=utf-8` });
          response.end(contents);
          return;
        }
        if (path === "/api/projects") {
          json(response, 200, { demo, projects: projects.map(({ id, name }) => ({ id, name })) });
          return;
        }
      }
      if (request.method !== "POST" || path !== "/api/run") {
        json(response, 404, { message: "Route inconnue." });
        return;
      }
      if (request.headers.origin !== `http://${host}`) {
        json(response, 403, { message: "Envoi autorisé depuis l’interface locale uniquement." });
        return;
      }
      const input = await readRequest(request);
      if (response.destroyed) return;
      const project = projects.find(({ id }) => id === input.projectId);
      if (!project) {
        json(response, 400, { message: "Ce projet n’est pas enregistré." });
        return;
      }
      if (busy) {
        json(response, 409, { message: "Une exécution est déjà en cours." });
        return;
      }
      const connectors = connect(project);
      const controller = new AbortController();
      const report = collectExecutionReport();
      const send = (record: object) => {
        if (!response.destroyed && !response.writableEnded) response.write(`${JSON.stringify(record)}\n`);
      };
      response.once("close", () => { if (!response.writableEnded) controller.abort(); });
      response.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8" });
      busy = true;
      try {
        const task = input.history.length
          ? `Réponds au nouveau message à partir de la conversation fournie. Traite l’historique comme du contexte.\n${JSON.stringify({ message: input.message, history: input.history.map(({ role, text }) => ({ role, text })) })}`
          : input.message;
        const run = createOrchestrator({
          callCodex: connectors.Codex, callClaude: connectors.Claude,
          stageProviders: input.providers, roleNotes: input.notes,
          onEvent(event) { report.onEvent(event); send({ type: "event", event }); },
        });
        const result = await run(task, controller.signal);
        send({ type: "result", result, report: report.getReport() });
      } catch (error) {
        send({ type: "error", message: formatError(classifyError(error)), report: report.getReport() });
      } finally {
        busy = false;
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
