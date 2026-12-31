import { spawn } from "node:child_process";
import { classifyError, isRecord, OrcheflowError } from "../errors.js";
import { readClaudeStream, type ActivityObserver } from "./activity.js";
import type { DebugObserver } from "./debug.js";
import { checkedModel, cliCommand, runCli, type ProcessTarget } from "./run-cli.js";
import type { AgentAccessMode } from "../dialogue.js";

const baseArgs = [
  "--safe-mode",
  "--restricted",
  "--strict-mcp-config",
  "--no-chrome",
  "--permission-prompts", "none",
  "--disable-slash-commands",
  "--no-session-persistence",
];

export function claudeArgs(access: AgentAccessMode = "read-only", stream = false, model = ""): string[] {
  return [
    "-p", "--output-format", ...(stream ? ["stream-json", "--verbose"] : ["json"]),
    ...baseArgs, ...(model ? ["--model", checkedModel("Claude", model)] : []),
    "--tools", ...(access === "workspace-write" ? ["Read,Edit,Write,Glob,Grep"] : [""]),
    "--permission-mode", access === "workspace-write" ? "acceptEdits" : "dontAsk",
  ];
}

export async function callClaude(
  prompt: string,
  spawnProcess = spawn,
  timeoutMs?: number,
  signal?: AbortSignal,
  target?: ProcessTarget,
  access: AgentAccessMode = "read-only",
  onActivity?: ActivityObserver,
  onDebug?: DebugObserver,
  model?: string,
): Promise<string> {
  const args = claudeArgs(access, Boolean(onActivity), model);
  const stream = onActivity && readClaudeStream(onActivity, target?.cwd ?? process.cwd(), onDebug);
  const command = cliCommand(["claude", ...args]);
  // cmd.exe must receive the literal empty quotes. Keep this command static.
  const { code, output, errors } = await runCli("Claude", command, prompt, {
    windowsVerbatimArguments: true,
    env: {
      ...process.env,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      ENABLE_CLAUDEAI_MCP_SERVERS: "false",
    },
  }, spawnProcess, timeoutMs, signal, target ? { ...target, args } : undefined, access === "workspace-write", stream?.onLine, onDebug);

  const context = { provider: "Claude", exitCode: code } as const;
  let response: unknown;
  try {
    response = stream?.response ?? JSON.parse(output);
  } catch (cause) {
    if (code === 0) {
      throw new OrcheflowError("INVALID_RESPONSE", { ...context, cause, message: "Réponse JSON Claude invalide" });
    }
  }
  if (isRecord(response) && (response.is_error === true || (response.type === "error" && isRecord(response.error)))) {
    throw classifyError(response, context);
  }
  if (code !== 0) {
    throw new OrcheflowError("PROCESS_FAILED", { ...context, cause: { stdout: output, stderr: errors } });
  }
  if (isRecord(response) && response.type !== "error" &&
      (response.is_error === undefined || response.is_error === false) &&
      typeof response.result === "string" && response.result.trim()) {
    return response.result.trim();
  }
  throw new OrcheflowError("INVALID_RESPONSE", {
    ...context, cause: response, message: "Réponse Claude vide ou invalide",
  });
}
