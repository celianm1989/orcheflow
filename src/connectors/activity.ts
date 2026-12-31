import { isAbsolute, relative, sep } from "node:path";
import { modelPattern } from "../agent-role.js";
import { isRecord } from "../errors.js";
import { connectionCause, connectionStatus, eventName, safeDebug, type DebugObserver } from "./debug.js";

/** Fait observé dans le flux structuré d'une CLI. Aucun raisonnement, contenu de fichier ni commande n'y figure. */
export type AgentActivity =
  | { kind: "note" | "plan"; text: string }
  | { kind: "explore" }
  | { kind: "read" | "created" | "edited" | "written" | "deleted" | "write-failed"; path?: string }
  | { kind: "retry"; attempt?: number }
  /** Modèle nommé par la CLI dans une réponse reçue. Codex ne communique pas cette information. */
  | { kind: "model"; model: string }
  /** Un outil capable de modifier le projet a démarré. L'appel ne doit plus être rejoué. */
  | { kind: "acting" };
export type ActivityObserver = (activity: AgentActivity) => void;

function parseLine(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : undefined;
  } catch { return undefined; }
}

/** Chemin relatif au projet, ou rien si le fichier est en dehors. */
function projectPath(path: unknown, cwd: string): string | undefined {
  if (typeof path !== "string" || !path) return undefined;
  const local = isAbsolute(path) ? relative(cwd, path) : path;
  return !local || local === ".." || local.startsWith(`..${sep}`) || local.startsWith("../") || isAbsolute(local)
    ? undefined : local.replaceAll("\\", "/");
}

function safely(observer: ActivityObserver): ActivityObserver {
  // Un affichage défaillant ne doit pas interrompre l'agent.
  return (activity) => { try { observer(activity); } catch { /* Observation au mieux. */ } };
}

const readingTools = new Set(["Read", "Glob", "Grep"]);
const passiveItems = new Set(["agent_message", "reasoning", "error", "todo_list"]);

/** Lit `claude --output-format stream-json`. La réponse est le dernier message `result` ou `error`. */
export function readClaudeStream(observer: ActivityObserver, cwd: string, onDebug?: DebugObserver) {
  const emit = safely(observer);
  const debug = safeDebug(onDebug);
  const writes = new Map<string, { tool: string; path?: string }>();
  let acted = false;
  const act = () => {
    if (!acted) emit({ kind: "acting" });
    acted = true;
  };
  let pendingText: string | undefined;
  let model: string | undefined;
  let response: Record<string, unknown> | undefined;
  return {
    get response() { return response; },
    /** Renvoie true si la ligne annonce une coupure qui peut être relancée sans risque. */
    onLine(line: string): boolean | void {
      const event = parseLine(line);
      if (!event) return;
      const name = eventName(event.type, event.subtype);
      if (name) debug?.({ step: "cli-event", name });
      if (event.type === "result" || event.type === "error") { response = event; return; }
      if (event.type === "system" && event.subtype === "api_retry" && typeof event.attempt === "number") {
        debug?.({ step: "connection", cause: connectionCause(typeof event.error === "string" ? event.error : ""), attempt: event.attempt });
        emit({ kind: "retry", attempt: event.attempt });
        return !acted;
      }
      if ((event.type !== "assistant" && event.type !== "user") || !isRecord(event.message) || !Array.isArray(event.message.content)) return;
      if (event.type === "assistant" && typeof event.message.model === "string" && event.message.model !== model && modelPattern.test(event.message.model)) {
        model = event.message.model;
        emit({ kind: "model", model });
      }
      for (const block of event.message.content as unknown[]) {
        if (!isRecord(block)) continue;
        if (event.type === "assistant" && block.type === "text" && typeof block.text === "string") {
          // Un texte n'est une étape que si une action le suit. Sinon, c'est la réponse finale.
          pendingText = block.text;
        } else if (event.type === "assistant" && block.type === "tool_use") {
          if (pendingText?.trim()) emit({ kind: "note", text: pendingText });
          pendingText = undefined;
          if (!readingTools.has(String(block.name))) act();
          const input = isRecord(block.input) ? block.input : {};
          const path = projectPath(input.file_path, cwd);
          if (block.name === "Read") emit({ kind: "read", path });
          else if (block.name === "Glob" || block.name === "Grep") emit({ kind: "explore" });
          else if ((block.name === "Write" || block.name === "Edit") && typeof block.id === "string") {
            writes.set(block.id, { tool: block.name, path });
          }
        } else if (event.type === "user" && block.type === "tool_result" && typeof block.tool_use_id === "string") {
          const write = writes.get(block.tool_use_id);
          if (!write) continue;
          writes.delete(block.tool_use_id);
          // Le fichier n'est annoncé qu'une fois l'écriture confirmée par la CLI.
          const outcome = isRecord(event.tool_use_result) ? event.tool_use_result.type : undefined;
          emit({
            kind: block.is_error === true ? "write-failed" : write.tool === "Edit" || outcome === "update" ? "edited"
              : outcome === "create" ? "created" : "written",
            path: write.path,
          });
        }
      }
    },
  };
}

/** Lit `codex exec --json`. La réponse est le dernier message de l'agent. */
export function readCodexStream(observer: ActivityObserver, cwd: string, onDebug?: DebugObserver) {
  const emit = safely(observer);
  const debug = safeDebug(onDebug);
  let message: string | undefined;
  let announced = true;
  let failure = "";
  let reconnecting = false;
  let acted = false;
  const act = () => {
    if (!acted) emit({ kind: "acting" });
    acted = true;
  };
  const flush = () => {
    if (!announced && message?.trim()) emit({ kind: "note", text: message });
    announced = true;
  };
  return {
    get response() { return message ?? ""; },
    get failure() { return failure; },
    /** La CLI tentait de se reconnecter et n'a rien produit depuis. */
    get reconnecting() { return reconnecting; },
    /** Renvoie true si la ligne annonce une coupure qui peut être relancée sans risque. */
    onLine(line: string): boolean | void {
      const event = parseLine(line);
      if (!event) return;
      const name = eventName(event.type, isRecord(event.item) ? event.item.type : undefined);
      if (name) debug?.({ step: "cli-event", name });
      if (event.type === "error" && typeof event.message === "string") {
        failure = event.message;
        // « 2/5 » ou « waiting for network » selon la panne.
        const reconnection = /^Reconnecting\.\.\.(?: (\d+)\/)?/.exec(event.message);
        const attempt = reconnection?.[1] ? { attempt: Number(reconnection[1]) } : {};
        debug?.({ step: "connection", cause: connectionCause(event.message), ...connectionStatus(event.message), ...attempt });
        if (reconnection) {
          reconnecting = true;
          emit({ kind: "retry", ...attempt });
          return !acted;
        }
      }
      if (event.type === "turn.failed" && isRecord(event.error) && typeof event.error.message === "string") failure = event.error.message;
      if (!isRecord(event.item)) return;
      reconnecting = false;
      const { item } = event;
      if (!passiveItems.has(String(item.type))) act();
      if (event.type === "item.started" && item.type === "todo_list" && Array.isArray(item.items)) {
        flush();
        const steps = item.items.flatMap((step: unknown) => isRecord(step) && typeof step.text === "string" ? [step.text] : []);
        if (steps.length) emit({ kind: "plan", text: steps.join(" ; ") });
      }
      if (event.type !== "item.completed") return;
      if (item.type === "agent_message" && typeof item.text === "string") {
        flush();
        message = item.text;
        announced = false;
      }
      if (item.type === "file_change" && Array.isArray(item.changes)) {
        flush();
        for (const change of item.changes as unknown[]) {
          if (!isRecord(change)) continue;
          emit({
            kind: item.status !== "completed" ? "write-failed" : change.kind === "add" ? "created"
              : change.kind === "delete" ? "deleted" : "edited",
            path: projectPath(change.path, cwd),
          });
        }
      }
    },
  };
}
