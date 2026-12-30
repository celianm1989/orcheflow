import { spawn } from "node:child_process";
import { classifyError, isRecord, OrcheflowError } from "../errors.js";
import { cliCommand, runCli, type ProcessTarget } from "./run-cli.js";

const args = [
  "-p",
  "--output-format", "json",
  "--safe-mode",
  "--restricted",
  "--tools", "",
  "--strict-mcp-config",
  "--no-chrome",
  "--permission-prompts", "none",
  "--permission-mode", "dontAsk",
  "--disable-slash-commands",
  "--no-session-persistence",
];
const command = cliCommand(["claude", ...args]);

export async function callClaude(
  prompt: string,
  spawnProcess = spawn,
  timeoutMs?: number,
  signal?: AbortSignal,
  target?: ProcessTarget,
): Promise<string> {
  // cmd.exe must receive the literal empty quotes. Keep this command static.
  const { code, output, errors } = await runCli("Claude", command, prompt, {
    windowsVerbatimArguments: true,
    env: {
      ...process.env,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      ENABLE_CLAUDEAI_MCP_SERVERS: "false",
    },
  }, spawnProcess, timeoutMs, signal, target ? { ...target, args } : undefined);

  const context = { provider: "Claude", exitCode: code } as const;
  let response: unknown;
  try {
    response = JSON.parse(output);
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
