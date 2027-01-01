import { realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Connect } from "./agent-link.js";
import { callClaude } from "./connectors/claude.js";
import { callCodex } from "./connectors/codex.js";
import { listCodexModels, type ListedModel } from "./connectors/codex-models.js";
import { resolveTimeout } from "./connectors/run-cli.js";
import { connectBugfixDemo } from "./demo-bugfix.js";
import { OrcheflowError, type Provider } from "./errors.js";

/** Agents d'un processus Orcheflow : les CLI de l'utilisateur, ou des réponses simulées. */
export interface AgentsSetup {
  connect: Connect;
  available: readonly Provider[];
  listCodexModels?: () => Promise<ListedModel[]>;
}

function installedFile(...parts: string[]) {
  const npmRoot = process.env.APPDATA ? join(process.env.APPDATA, "npm", "node_modules") : "";
  if (!npmRoot || process.platform !== "win32") throw new Error("Installations npm Windows attendues pour ce POC.");
  const path = realpathSync(join(npmRoot, ...parts));
  if (!statSync(path).isFile()) throw new Error("Connecteur local introuvable.");
  return path;
}

/** Équipe simulée : une réalisation, puis un contrôle si l'équipe compte un second agent. */
function simulateTeam(prompt: string): string {
  const context = JSON.parse(prompt.split("\n\nContexte JSON\n\n").at(-1)!);
  if (prompt.includes("Étape : analyse de la demande.")) {
    const others = (context.team as { id: string; role: string }[]).filter(({ id }) => id !== context.agentId);
    const items = [
      ...(context.explicitQuestions as string[]).map((text, index) => ({ id: `E${index + 2}`, type: "question", text: text.replace(/^\d+\. /, ""), questionRefs: [index + 1] })),
      { id: "E1", type: "objective", text: "Obtenir une réponse exploitable à la demande" },
    ];
    const first = others[0]?.id ?? context.agentId;
    return JSON.stringify({ items, missions: [
      { id: "M1", agentId: first, title: "Préparer une proposition", mission: "Prépare une proposition.", kind: "analysis", items: items.map(({ id }) => id) },
      ...(others[1] ? [{ id: "M2", agentId: others[1].id, title: "Contrôler la proposition", mission: "Contrôle la proposition.", kind: "review", items: ["E1"], dependsOn: ["M1"] }] : []),
    ] });
  }
  if (prompt.includes("Étape : réponse finale.")) return "Réponse de démonstration : la proposition simulée a été préparée, puis contrôlée. Aucun fichier n’a été modifié.";
  return JSON.stringify({ status: "done", summary: "résultat simulé, sans appel de modèle.", result: `Production simulée de ${context.agentName} pour « ${context.mission.title} ».`,
    items: context.items.map(({ id, type }: { id: string; type: string }) => ({ id, status: type === "question" ? "answered" : "met", evidence: "Réponse de démonstration." })) });
}

const demoConnect: Connect = () => {
  const respond = async (prompt: string, signal?: AbortSignal) => {
    await sleep(420, undefined, { signal });
    return simulateTeam(prompt);
  };
  return { Codex: respond, Claude: respond };
};

function installedAgents(): AgentsSetup {
  // Refuse un délai invalide avant tout appel facturé.
  for (const write of [false, true]) resolveTimeout("Codex", undefined, write);
  /** Un seul abonnement suffit : une CLI absente ou écartée par ORCHEFLOW_PROVIDERS n'empêche pas de démarrer. */
  const wanted = process.env.ORCHEFLOW_PROVIDERS?.split(",").map((name) => name.trim().toLowerCase()).filter(Boolean);
  if (wanted?.some((name) => name !== "codex" && name !== "claude")) throw new Error("ORCHEFLOW_PROVIDERS accepte Codex, Claude, ou les deux séparés par une virgule.");
  const findCli = (provider: Provider, ...parts: string[]): string | undefined => {
    if (wanted?.length && !wanted.includes(provider.toLowerCase())) return;
    try { return installedFile(...parts); } catch { return; }
  };
  const installation = {
    Codex: findCli("Codex", "@openai", "codex", "bin", "codex.js"),
    Claude: findCli("Claude", "@anthropic-ai", "claude-code", "bin", "claude.exe"),
  };
  const available = (["Codex", "Claude"] as const).filter((provider) => installation[provider]);
  if (!available.length) throw new Error("Aucune CLI trouvée. Installez Claude Code ou Codex CLI avec npm, puis connectez-vous à votre abonnement.");
  const requireCli = (provider: Provider): string => {
    const path = installation[provider];
    if (!path) throw new OrcheflowError("INVALID_CONFIGURATION", { provider });
    return path;
  };
  const connect: Connect = (project, onUnconfirmedCodexWrite, onUnconfirmedClaudeWrite, onActivity, onDebug, models) => {
    if (realpathSync(project.root) !== project.root) throw new Error("Le dossier de projet a changé.");
    return {
      Codex: async (prompt, signal, access) => {
        try {
          return await callCodex(prompt, undefined, undefined, undefined, signal, {
            file: process.execPath, prefix: [requireCli("Codex")], cwd: project.root,
          }, access, (activity) => onActivity("Codex", activity), (event) => onDebug("Codex", event), models.Codex);
        } catch (error) {
          if (access === "workspace-write" && error instanceof OrcheflowError && error.launcherTermination === "unconfirmed") {
            onUnconfirmedCodexWrite();
          }
          throw error;
        }
      },
      Claude: async (prompt, signal, access) => {
        try {
          return await callClaude(prompt, undefined, undefined, signal, {
            file: requireCli("Claude"), cwd: project.root,
          }, access, (activity) => onActivity("Claude", activity), (event) => onDebug("Claude", event), models.Claude);
        } catch (error) {
          if (access === "workspace-write" && error instanceof OrcheflowError && error.launcherTermination === "unconfirmed") {
            onUnconfirmedClaudeWrite();
          }
          throw error;
        }
      },
    };
  };
  return { connect, available, listCodexModels: installation.Codex ? () => listCodexModels(requireCli("Codex")) : undefined };
}

/** « demo » : réponses simulées sans écriture. « bug » : correction simulée, avec de vrais fichiers, de la copie préparée. */
export function setupAgents(simulation?: "demo" | "bug"): AgentsSetup {
  if (!simulation) return installedAgents();
  return { connect: simulation === "bug" ? connectBugfixDemo : demoConnect, available: ["Codex", "Claude"] };
}

/** Une session Claude Code impose ses propres permissions aux processus qu'elle lance : Claude y refuserait toute écriture. */
export const nestedClaudeWarning = (): string | undefined => process.env.CLAUDECODE
  ? "Orcheflow est lancé depuis Claude Code : Claude ne pourra sans doute pas écrire de fichiers. Lancez-le plutôt depuis un terminal ordinaire." : undefined;
