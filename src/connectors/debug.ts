/** Étape technique d'un appel. Seuls des mesures et des libellés connus y figurent, jamais un message brut. */
export type DebugEvent =
  | { step: "process-started"; pid?: number; write: boolean; timeoutMs: number; promptBytes: number }
  | { step: "first-output" }
  | { step: "cli-event"; name: string }
  | { step: "connection"; cause: ConnectionCause; status?: number; attempt?: number }
  | { step: "silence"; silentMs: number }
  | { step: "stop-requested"; reason: "timeout" | "connection-lost" | "cancelled" | "process-error"; silentMs: number }
  | { step: "process-closed"; exitCode: number | null; stdoutBytes: number; stderrBytes: number };
export type DebugObserver = (event: DebugEvent) => void;
export type ConnectionCause = "idle-timeout" | "connect-failed" | "stream-closed" | "rate-limited" | "quota"
  | "authentication" | "overloaded" | "service-error" | "unknown";

const causes: [ConnectionCause, RegExp][] = [
  ["quota", /out of credits|usage limit|quota/i],
  ["rate-limited", /\b429\b|rate.?limit|too many requests/i],
  ["authentication", /\b40[13]\b|unauthori[sz]ed|forbidden|not logged in/i],
  ["idle-timeout", /idle timeout|timed? ?out/i],
  ["overloaded", /overloaded|at capacity|high demand/i],
  ["service-error", /\b5\d\d\b|server error/i],
  ["connect-failed", /error sending request|connection failed|connection refused|dns|failed to connect|tls/i],
  ["stream-closed", /stream (disconnected|closed)|closed (by server )?before|connection reset/i],
];

/** Classe un message de la CLI sans le conserver. */
export function connectionCause(message: string): ConnectionCause {
  return causes.find(([, pattern]) => pattern.test(message))?.[0] ?? "unknown";
}

/** Code HTTP annoncé explicitement par le message, seule partie qui en est conservée. */
export function connectionStatus(message: string): { status?: number } {
  const status = /\b(?:status|http|error)\b[^\w\n]{0,3}(?:code\b[^\w\n]{0,3})?([45]\d\d)\b/i.exec(message)?.[1];
  return status ? { status: Number(status) } : {};
}

/** Nom d'un événement de la CLI, ou rien s'il n'a pas la forme d'un identifiant. */
export function eventName(...parts: unknown[]): string | undefined {
  const name = parts.filter((part) => part !== undefined).join(":");
  return /^[a-z][a-z_.:]{0,59}$/.test(name) ? name : undefined;
}

/** Un affichage défaillant ne doit pas interrompre l'agent. */
export function safeDebug(observer?: DebugObserver): DebugObserver | undefined {
  return observer && ((event) => { try { observer(event); } catch { /* Observation au mieux. */ } });
}
