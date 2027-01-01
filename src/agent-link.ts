import type { AgentModels } from "./agent-role.js";
import { retryLostCalls } from "./connection-retry.js";
import type { AgentActivity } from "./connectors/activity.js";
import type { DebugEvent } from "./connectors/debug.js";
import type { AgentAccessMode } from "./dialogue.js";
import type { Provider } from "./errors.js";
import type { createNarrator, NarratedRecord } from "./progress.js";
import type { TeamAgent } from "./team-plan.js";

export type Connector = (prompt: string, signal?: AbortSignal, access?: AgentAccessMode) => Promise<string>;
export interface WorkProject { id: string; name: string; root: string }
/** Ouvre les CLI des agents dans un dossier. Fourni par le lancement réel, la démonstration ou les tests. */
export type Connect = (project: WorkProject, onUnconfirmedCodexWrite: () => void, onUnconfirmedClaudeWrite: () => void, onActivity: (provider: Provider, activity: AgentActivity) => void, onDebug: (provider: Provider, event: DebugEvent) => void, models: AgentModels) => Record<Provider, Connector>;

export interface LinkOptions {
  connect: Connect;
  project: WorkProject;
  retryDelaysMs: readonly number[];
  narrator: ReturnType<typeof createNarrator>;
  /** Diffuse un événement raconté à l'utilisateur. */
  send: (record: NarratedRecord) => void;
  /** Diffuse un événement technique. */
  write: (record: object) => void;
  onUnconfirmedWrite: (provider: Provider) => void;
}

/** Connecteurs d'un agent d'équipe, avec le suivi de ce qu'ils font réellement. */
export function createLink({ connect, project, retryDelaysMs, narrator, send, write, onUnconfirmedWrite }: LinkOptions) {
  return (models: AgentModels, agent: TeamAgent, root = project.root, called = new Set<Provider>(), observedModels = new Set<string>()): Record<Provider, Connector> => {
    const acted = { Codex: false, Claude: false };
    const agents = connect({ ...project, root }, () => onUnconfirmedWrite("Codex"), () => onUnconfirmedWrite("Claude"), (provider, activity) => {
      if (activity.kind === "acting") acted[provider] = true;
      if (activity.kind === "model") {
        const { model } = activity;
        if (observedModels.has(`${provider} ${model}`)) return;
        observedModels.add(`${provider} ${model}`);
        write({ type: "agent.model", provider, model, agentId: agent.id });
      }
      narrator.activity(provider, activity, agent.name);
    }, (provider, event) => write({ type: "debug", provider, at: new Date().toISOString(), event }), models);
    const withRetry = (provider: Provider): Connector => (prompt, signal, access) => {
      acted[provider] = false;
      if (!called.has(provider)) {
        called.add(provider);
        // Seuls les agents réellement appelés figurent dans l'historique, avec les instructions transmises.
        send({ type: "agent.call", provider, role: agent.role, model: models[provider], agent: { id: agent.id, name: agent.name, instructions: agent.instructions, ...(agent.team ? { team: agent.team.name } : {}) } });
      }
      return retryLostCalls(provider, () => agents[provider](prompt, signal, access), () => acted[provider], retryDelaysMs, send, signal);
    };
    return { Codex: withRetry("Codex"), Claude: withRetry("Claude") };
  };
}
