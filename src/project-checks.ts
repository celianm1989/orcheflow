import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { addAbortListener } from "node:events";
import { redact } from "./redact.js";

export interface ProjectCheck {
  readonly script: "test" | "typecheck" | "build";
  readonly status: "passed" | "failed" | "timed-out" | "cancelled";
  readonly exitCode?: number | null;
  readonly durationMs: number;
  readonly output: string;
}

const supported = ["test", "typecheck", "build"] as const;
const timeoutMs = 180_000;
const stopGraceMs = 2_500;
const outputLimit = 2_000;

function safeOutput(value: string): string {
  return redact(value).slice(-outputLimit);
}

function kill(child: ChildProcessWithoutNullStreams): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try { child.kill("SIGKILL"); } catch { /* Preserve the original check outcome. */ }
}

async function runScript(root: string, script: ProjectCheck["script"], signal?: AbortSignal): Promise<ProjectCheck> {
  const started = Date.now();
  if (signal?.aborted) return { script, status: "cancelled", durationMs: 0, output: "" };
  return new Promise((resolve) => {
    const file = process.platform === "win32" ? "cmd.exe" : "npm";
    const args = process.platform === "win32"
      ? ["/d", "/s", "/c", `npm.cmd run ${script}`]
      : ["run", script];
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(file, args, { cwd: root, windowsHide: true, stdio: "pipe" });
    } catch (error) {
      resolve({ script, status: "failed", durationMs: Date.now() - started, output: error instanceof Error ? error.message : "Échec de démarrage." });
      return;
    }
    let output = "";
    let settled = false;
    let outcome: ProjectCheck["status"] | undefined;
    let stopTimer: NodeJS.Timeout | undefined;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (stopTimer) clearTimeout(stopTimer);
      abortListener?.[Symbol.dispose]();
      resolve({ script, status: outcome ?? (code === 0 ? "passed" : "failed"), exitCode: code,
        durationMs: Date.now() - started, output: safeOutput(output) });
    };
    const terminate = (status: "timed-out" | "cancelled") => {
      if (settled || outcome) return;
      outcome = status;
      kill(child);
      stopTimer = setTimeout(() => finish(null), stopGraceMs);
    };
    const timer = setTimeout(() => terminate("timed-out"), timeoutMs);
    const abort = () => terminate("cancelled");
    const abortListener = signal ? addAbortListener(signal, abort) : undefined;
    const collect = (chunk: Buffer | string) => {
      output = `${output}${chunk.toString()}`.slice(-outputLimit * 2);
    };
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", collect);
    child.once("error", (error) => { output = error.message; outcome = "failed"; });
    child.once("close", finish);
    if (signal?.aborted) abort();
  });
}

/** Vrai s'il manque une dépendance déclarée : les scripts échoueraient sans rien prouver. Comme Node, cherche aussi dans les dossiers parents. */
export async function missingDependencies(root: string): Promise<boolean> {
  try {
    const { dependencies, devDependencies } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    return Object.keys({ ...dependencies, ...devDependencies }).some((name) => {
      for (let folder = root; ; folder = dirname(folder)) {
        if (existsSync(join(folder, "node_modules", name))) return false;
        if (dirname(folder) === folder) return true;
      }
    });
  } catch { return false; }
}

/** Runs only recognized npm scripts that the selected project already declares. */
export async function runProjectChecks(
  root: string,
  signal?: AbortSignal,
  execute: typeof runScript = runScript,
  onCheck?: (script: ProjectCheck["script"], result?: ProjectCheck) => void,
): Promise<ProjectCheck[]> {
  let scripts: unknown;
  try {
    const manifest: unknown = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    scripts = manifest !== null && typeof manifest === "object" && "scripts" in manifest
      ? (manifest as { scripts: unknown }).scripts : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error("Le manifeste package.json est invalide ou illisible.", { cause: error });
  }
  if (scripts === undefined || scripts === null || typeof scripts !== "object") return [];
  const results: ProjectCheck[] = [];
  for (const script of supported) {
    if (!(script in scripts)) continue;
    if (signal?.aborted) {
      results.push({ script, status: "cancelled", durationMs: 0, output: "" });
      break;
    }
    onCheck?.(script);
    const result = await execute(root, script, signal);
    onCheck?.(script, result);
    results.push(result);
    if (result.status !== "passed") break;
  }
  return results;
}
