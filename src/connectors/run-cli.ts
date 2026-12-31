import { execFile, spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from "node:child_process";
import { addAbortListener } from "node:events";
import { join } from "node:path";
import { throwIfCancelled, WorkflowCancelledError } from "../cancellation.js";
import { classifyError, OrcheflowError, type LauncherTermination, type Provider } from "../errors.js";

const defaultTimeoutMs = 120_000;
const defaultClaudeWriteTimeoutMs = 600_000;
const launcherCloseGraceMs = 2500;

export interface ProcessTarget {
  file: string;
  prefix?: string[];
  cwd: string;
}

export function cliCommand(args: readonly string[]): string {
  return args.map((arg) => arg === "" ? '""' : arg).join(" ");
}

export class AgentTimeoutError extends OrcheflowError<"AGENT_TIMEOUT"> {
  declare readonly timeoutMs: number;

  constructor(readonly agent: Provider, timeoutMs: number, launcherTermination?: LauncherTermination) {
    super("AGENT_TIMEOUT", {
      provider: agent, timeoutMs, launcherTermination, message: `${agent} a dépassé le délai de ${timeoutMs} ms.`,
    });
    this.name = "AgentTimeoutError";
  }
}

/** Délai d'un appel : valeur explicite, variable d'écriture Claude, variable générale, puis défaut. */
export function resolveTimeout(agent: Provider, explicitMs?: number, claudeWrite = false): number {
  const useWriteVariable = claudeWrite && process.env.ORCHEFLOW_CLAUDE_WRITE_TIMEOUT_MS !== undefined;
  const variable = useWriteVariable ? "ORCHEFLOW_CLAUDE_WRITE_TIMEOUT_MS" : "ORCHEFLOW_AGENT_TIMEOUT_MS";
  const raw = explicitMs ?? process.env[variable] ?? (claudeWrite ? defaultClaudeWriteTimeoutMs : defaultTimeoutMs);
  const delay = Number(raw);
  if (!/^\d+$/.test(String(raw)) || !Number.isInteger(delay) || delay < 1 || delay > 2_147_483_647) {
    throw new OrcheflowError("INVALID_CONFIGURATION", {
      provider: agent,
      message: `${variable} doit être un entier compris entre 1 et 2147483647 ms.`,
    });
  }
  return delay;
}

function stopChild(child: ChildProcessWithoutNullStreams): void {
  const isRunning = () => child.exitCode === null && child.signalCode === null;
  const killDirectly = () => {
    if (isRunning()) {
      try {
        child.kill("SIGKILL");
      } catch {
        // A failed termination must not replace the original error.
      }
    }
  };
  if (!isRunning()) {
    return;
  }
  if (process.platform === "win32" && child.pid !== undefined) {
    try {
      const taskkill = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
      execFile(taskkill, ["/PID", String(child.pid), "/T", "/F"], {
        timeout: 2_000,
        windowsHide: true,
      }, (error) => {
        if (error) {
          killDirectly();
        }
      });
      return;
    } catch {
      // Fall back to the process handle if taskkill could not be started.
    }
  }
  killDirectly();
}

export async function runCli(
  agent: Provider,
  command: string,
  prompt: string,
  options: SpawnOptionsWithoutStdio,
  spawnProcess: typeof spawn,
  timeoutMs?: number,
  signal?: AbortSignal,
  target?: ProcessTarget & { args: string[] },
  claudeWrite = false,
  onLine?: (line: string) => void,
): Promise<{ code: number | null; output: string; errors: string }> {
  throwIfCancelled(signal, agent);
  const delay = resolveTimeout(agent, timeoutMs, claudeWrite);

  return new Promise((resolve, reject) => {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = target
        ? spawnProcess(target.file, [...(target.prefix ?? []), ...target.args], {
          ...options, cwd: target.cwd, windowsVerbatimArguments: false, windowsHide: true,
        })
        : spawnProcess("cmd.exe", ["/d", "/s", "/c", command], options);
    } catch (cause) {
      const failure = classifyError(cause, { provider: agent }, "PROCESS_FAILED");
      reject(new OrcheflowError(failure.code, {
        provider: failure.provider ?? agent, exitCode: failure.exitCode, httpStatus: failure.httpStatus,
        cause, launcherTermination: "not-started",
      }));
      return;
    }
    let output = "";
    let errors = "";
    let settled = false;
    let spawned = child.pid !== undefined;
    let closeGraceTimer: NodeJS.Timeout | undefined;
    let stopping: ((status: LauncherTermination) => OrcheflowError) | undefined;
    let abortListener: ReturnType<typeof addAbortListener> | undefined;
    const timer = setTimeout(() => fail((status) => new AgentTimeoutError(agent, delay, status)), delay);

    // Avec onLine, les lignes sont lues à leur arrivée et output ne garde que la ligne incomplète.
    const collectOutput = (data: string) => {
      output += data;
      if (!onLine || !data.includes("\n")) return;
      const lines = output.split("\n");
      output = lines.pop()!;
      for (const line of lines) onLine(line);
    };
    const collectErrors = (data: string) => { errors += data; };
    child.once("spawn", () => { spawned = true; });

    function finish(): boolean {
      if (settled) {
        return false;
      }
      settled = true;
      clearTimeout(timer);
      abortListener?.[Symbol.dispose]();
      child.stdout.off("data", collectOutput);
      child.stderr.off("data", collectErrors);
      return true;
    }

    function finishStop(status: LauncherTermination): void {
      const makeError = stopping;
      if (!makeError) {
        return;
      }
      stopping = undefined;
      if (closeGraceTimer !== undefined) {
        clearTimeout(closeGraceTimer);
      }
      if (status === "unconfirmed") {
        child.unref();
      }
      reject(makeError(status));
    }

    function fail(makeError: (status: LauncherTermination) => OrcheflowError): void {
      if (!finish()) {
        return;
      }
      stopping = makeError;
      // Without a PID, close may merely report that the process failed to spawn.
      const hasStarted = spawned || child.pid !== undefined;
      if (child.pid !== undefined) {
        closeGraceTimer = setTimeout(() => finishStop("unconfirmed"), launcherCloseGraceMs);
      }
      stopChild(child);
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      if (child.pid === undefined) {
        finishStop(hasStarted ? "unconfirmed" : "not-started");
      }
    }

    const onError = (error: Error) => fail((launcherTermination) =>
      classifyError(error, { provider: agent, launcherTermination }, "PROCESS_FAILED"));
    child.stdout.setEncoding("utf8").on("data", collectOutput);
    child.stderr.setEncoding("utf8").on("data", collectErrors);

    child.on("error", onError);
    child.stdin.on("error", onError);
    child.once("close", (code) => {
      child.off("error", onError);
      child.stdin.off("error", onError);
      if (stopping && child.pid !== undefined) {
        finishStop("confirmed");
        return;
      }
      if (finish()) {
        if (onLine && output) onLine(output);
        resolve({ code, output, errors });
      }
    });
    if (signal) {
      const onAbort = () => fail((launcherTermination) =>
        new WorkflowCancelledError(signal.reason, { provider: agent, launcherTermination }));
      if (signal.aborted) {
        onAbort();
        return;
      }
      abortListener = addAbortListener(signal, onAbort);
    }
    child.stdin.end(prompt, "utf8");
  });
}
