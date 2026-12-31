import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse } from "smol-toml";
import { throwIfCancelled } from "../cancellation.js";
import { classifyError, OrcheflowError } from "../errors.js";
import { readCodexStream, type ActivityObserver } from "./activity.js";
import { connectionCause, type DebugObserver } from "./debug.js";
import { checkedModel, cliCommand, runCli, type ProcessTarget } from "./run-cli.js";

/** Modèle des appels sans choix explicite, dont ceux de la CLI Orcheflow. */
export const defaultCodexModel = "gpt-6.2-sol";

const baseArgs = [
  "--web-search", "disabled",
  "--no-read-memories",
  "--no-subagents",
  "--disable", "multi_agent_v2",
  "--disable", "shell_tool",
  "--disable", "apps",
  "--disable", "browser_use",
  "--ephemeral",
];

const mcpId = /^[a-z0-9_-]+$/i;
const pluginId = /^[a-z0-9_-]+@[a-z0-9_-]+$/i;

async function readUserConfig(signal?: AbortSignal): Promise<string> {
  const codexHome = process.env.CODEX_HOME?.trim() || join(homedir(), ".codex");
  try {
    return await readFile(join(codexHome, "config.toml"), { encoding: "utf8", signal });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return "";
    }
    throw error;
  }
}

function isTable(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" &&
    (Object.getPrototypeOf(value) === null || Object.getPrototypeOf(value) === Object.prototype);
}

function disabledEntries(layer: Record<string, unknown>, key: "mcp_servers" | "plugins"): string[] {
  const entries = layer[key];
  if (entries === undefined) {
    return [];
  }
  if (!isTable(entries)) {
    throw new OrcheflowError("INVALID_CONFIGURATION", { provider: "Codex", message: `Table Codex invalide : ${key}.` });
  }

  const overrides: string[] = [];
  for (const id of Object.keys(entries)) {
    if (key === "plugins" && id === "_default") {
      continue;
    }
    // CLI paths split at dots and these arguments pass through cmd.exe.
    if (!(key === "plugins" ? pluginId : mcpId).test(id)) {
      throw new OrcheflowError("INVALID_CONFIGURATION", {
        provider: "Codex", message: `Identifiant Codex incompatible avec une surcharge sûre : ${key}.`,
      });
    }
    overrides.push(`${key}.${id}.enabled=false`);
  }
  return overrides;
}

/**
 * Le transport WebSocket de Codex peut se couper puis rester muet 300 s (openai/codex#43045, #27625).
 * Ce fournisseur vise le même service avec la même authentification, en HTTPS. Un fournisseur choisi par l'utilisateur est respecté.
 */
function httpsTransport(config: Record<string, unknown>): string[] {
  const profile = typeof config.profile === "string" && isTable(config.profiles) ? config.profiles[config.profile] : undefined;
  const customized = [config, ...(isTable(profile) ? [profile] : [])].some((layer) =>
    layer.openai_base_url !== undefined || (layer.model_provider !== undefined && layer.model_provider !== "openai"));
  if (customized || process.env.ORCHEFLOW_CODEX_WEBSOCKET === "1") return [];
  const provider = "model_providers.orcheflow_https";
  return ["model_provider=orcheflow_https", `${provider}.name=OpenAI`, `${provider}.wire_api=responses`,
    `${provider}.requires_openai_auth=true`, `${provider}.supports_websockets=false`];
}

const lostConnections = new Set(["idle-timeout", "connect-failed", "stream-closed", "service-error", "overloaded"]);

export async function callCodex(
  prompt: string,
  spawnProcess = spawn,
  loadUserConfig = readUserConfig,
  timeoutMs?: number,
  signal?: AbortSignal,
  target?: ProcessTarget,
  access: "read-only" | "workspace-write" = "read-only",
  onActivity?: ActivityObserver,
  onDebug?: DebugObserver,
  model = defaultCodexModel,
): Promise<string> {
  throwIfCancelled(signal, "Codex");
  let source: string;
  try {
    source = await loadUserConfig(signal);
  } catch (cause) {
    throwIfCancelled(signal, "Codex");
    throw classifyError(cause, { provider: "Codex" }, "INVALID_CONFIGURATION");
  }
  throwIfCancelled(signal, "Codex");
  let config: Record<string, unknown>;
  try {
    config = parse(source);
  } catch (cause) {
    throw new OrcheflowError("INVALID_CONFIGURATION", {
      provider: "Codex", cause, message: "Configuration utilisateur Codex invalide.",
    });
  }
  const overrides = new Set([
    ...disabledEntries(config, "mcp_servers"),
    ...disabledEntries(config, "plugins"),
  ]);
  if (typeof config.profile === "string" && isTable(config.profiles)) {
    const profile = config.profiles[config.profile];
    if (isTable(profile)) {
      for (const override of [...disabledEntries(profile, "mcp_servers"), ...disabledEntries(profile, "plugins")]) {
        overrides.add(override);
      }
    }
  }
  // Writes are opt-in per turn. The selected project is the only cwd and no extra writable directory is added.
  const args = ["exec", "--sandbox", access,
    ...(model ? ["-m", checkedModel("Codex", model)] : []), ...baseArgs, ...(onActivity ? ["--json"] : []), ...(target ? ["--skip-git-repo-check"] : []),
    ...[...httpsTransport(config), ...overrides].flatMap((override) => ["-c", override]), "-"];
  const command = cliCommand(["codex", ...args]);
  if (command.length > 8000) {
    throw new OrcheflowError("INVALID_CONFIGURATION", {
      provider: "Codex", message: "Les surcharges Codex dépassent la limite de commande Windows.",
    });
  }

  const stream = onActivity && readCodexStream(onActivity, target?.cwd ?? process.cwd(), onDebug);
  const { code, output: rawOutput, errors } = await runCli("Codex", command, prompt, {
    windowsVerbatimArguments: true,
  }, spawnProcess, timeoutMs, signal, target ? { ...target, args } : undefined, access === "workspace-write", stream?.onLine, onDebug);
  const output = stream ? stream.response : rawOutput;
  if (code === 0 && output.trim()) {
    return output.trim();
  }
  // Exact CLI line, anchored so that text echoed from a prompt is less likely to match. Never retried.
  if (code !== 0 && (/^ERROR: Your workspace is out of credits\./m.test(errors) ||
      /^Your workspace is out of credits\./.test(stream?.failure ?? ""))) {
    throw new OrcheflowError("QUOTA_EXHAUSTED", {
      provider: "Codex", exitCode: code, cause: { stdout: output, stderr: errors },
    });
  }
  const cause = connectionCause(stream?.failure ?? "");
  if (typeof code === "number" && code !== 0 && (lostConnections.has(cause) || (cause === "unknown" && stream?.reconnecting))) {
    throw new OrcheflowError("NETWORK_ERROR", {
      provider: "Codex", exitCode: code, cause: { stdout: output, stderr: errors },
    });
  }
  throw new OrcheflowError(code === 0 ? "INVALID_RESPONSE" : "PROCESS_FAILED", {
    provider: "Codex", exitCode: code, cause: { stdout: output, stderr: errors },
    message: code === 0 ? "Codex n'a pas répondu." : undefined,
  });
}
