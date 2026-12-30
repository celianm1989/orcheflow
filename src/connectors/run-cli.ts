import { execFile, spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from "node:child_process";
import { addAbortListener } from "node:events";
import { join } from "node:path";
import { throwIfCancelled, WorkflowCancelledError } from "../cancellation.js";
import { classifyError, OrcheflowError, type LauncherTermination, type Provider } from "../errors.js";

const defaultTimeoutMs = 120_000;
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
): Promise<{ code: number | null; output: string; errors: string }> {
  throwIfCancelled(signal, agent);
  const rawTimeout = timeoutMs ?? process.env.ORCHEFLOW_AGENT_TIMEOUT_MS ?? defaultTimeoutMs;
  const delay = Number(rawTimeout);
  if (!/^\d+$/.test(String(rawTimeout)) || !Number.isInteger(delay) || delay < 1 || delay > 2_147_483_647) {
    throw new OrcheflowError("INVALID_CONFIGURATION", {
      provider: agent,
      message: "ORCHEFLOW_AGENT_TIMEOUT_MS doit être un entier compris entre 1 et 2147483647 ms.",
    });
  }

  return new Promise((resolve, reject) => {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = target
        ? spawnProcess(target.file, [...(target.prefix ?? []), ...target.args], {
          ...options, cwd: target.cwd, windowsVerbatimArguments: false, windowsHide: true,
        })
        : spawnProcess("cmd.exe", ["/d", "/s", "/c", command], options);
    } catch (cause) {
      reject(classifyError(cause, { provider: agent }, "PROCESS_FAILED"));
      return;
    }
    let output = "";
    let errors = "";
    let settled = false;
    let closeGraceTimer: NodeJS.Timeout | undefined;
    let stopping: ((status: LauncherTermination) => OrcheflowError) | undefined;
    let abortListener: ReturnType<typeof addAbortListener> | undefined;
    const timer = setTimeout(() => fail((status) => new AgentTimeoutError(agent, delay, status)), delay);

    const collectOutput = (data: string) => { output += data; };
    const collectErrors = (data: string) => { errors += data; };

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
      if (child.pid !== undefined) {
        closeGraceTimer = setTimeout(() => finishStop("unconfirmed"), launcherCloseGraceMs);
      }
      stopChild(child);
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
      if (child.pid === undefined) {
        finishStop("unconfirmed");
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
