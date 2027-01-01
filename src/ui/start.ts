import { realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { connectionRetryDelaysMs } from "../connection-retry.js";
import { callClaude } from "../connectors/claude.js";
import { callCodex } from "../connectors/codex.js";
import { listCodexModels } from "../connectors/codex-models.js";
import { resolveTimeout } from "../connectors/run-cli.js";
import { OrcheflowError } from "../errors.js";
import { pickWindowsFolder } from "./folder-picker.js";
import { createUiServer, readProjects, type UiProject } from "./server.js";

const demo = process.argv.includes("--demo");
const port = Number(process.env.ORCHEFLOW_UI_PORT ?? "4174");
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Port Orcheflow invalide.");
// Refuse un délai invalide avant tout appel facturé.
if (!demo) for (const write of [false, true]) resolveTimeout("Codex", undefined, write);
const projects = readProjects(process.env.ORCHEFLOW_PROJECTS, process.cwd());
const npmRoot = process.env.APPDATA ? join(process.env.APPDATA, "npm", "node_modules") : "";

function installedFile(...parts: string[]) {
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

const installation = demo ? undefined : {
  codex: installedFile("@openai", "codex", "bin", "codex.js"),
  claude: installedFile("@anthropic-ai", "claude-code", "bin", "claude.exe"),
};
const server = createUiServer(projects, (project: UiProject, onUnconfirmedCodexWrite, onUnconfirmedClaudeWrite, onActivity, onDebug, models) => {
  if (!installation) {
    const respond = (provider: string) => async (prompt: string, signal?: AbortSignal) => {
      await sleep(420, undefined, { signal });
      if (prompt.startsWith("Équipe Orcheflow.")) return simulateTeam(prompt);
      if (prompt.startsWith("Dialogue Orcheflow.")) {
        const { role, round } = JSON.parse(prompt.split("\nContexte JSON\n").at(-1)!) as { role: string; round: number };
        const normalized = role.trim().toLocaleLowerCase("fr");
        if (normalized === "product owner") {
          return round === 1
            ? `Pour ${project.name}, je propose de cadrer l’objectif utilisateur et de retenir deux critères d’acceptation. Peux-tu préciser la faisabilité et les risques techniques ?`
            : "Je retiens l’approche la plus simple. Priorité au parcours principal et à un test de bout en bout. Garde les cas secondaires hors du premier lot.";
        }
        if (["ingénieur développeur", "développeur full stack"].includes(normalized)) {
          return prompt.includes("Ce tour clôt le dialogue")
            ? "Synthèse simulée : le périmètre couvre le parcours principal. Je propose une première livraison avec validation des entrées, puis un test de bout en bout. Le cas d’erreur reste à préciser avec le Product Owner."
            : "Le parcours est réalisable sans nouvelle dépendance. Je recommande de préciser le cas d’erreur attendu avant de choisir le découpage technique. Est-ce un critère bloquant pour le POC ?";
        }
        return `Intervention simulée de ${provider} dans le rôle « ${role} », pour le projet ${project.name}.`;
      }
      if (prompt.includes("Rôle Generator.")) return `${provider} propose de partir des objectifs du projet ${project.name} et de vérifier d’abord les critères d’acceptation.`;
      if (prompt.includes("Rôle Critic.")) return `${provider} relève un point à préciser : associer une vérification concrète à chaque critère.`;
      return `Pour avancer sur ${project.name} :\n\n1. Définir le résultat attendu et un scénario représentatif.\n2. Associer une vérification à chaque critère.\n3. Exécuter le scénario et consigner les écarts.\n\nRéponse de démonstration produite par ${provider} simulé.`;
    };
    return { Codex: respond("Codex"), Claude: respond("Claude") };
  }
  if (realpathSync(project.root) !== project.root) throw new Error("Le dossier de projet a changé.");
  return {
    Codex: async (prompt, signal, access) => {
      try {
        return await callCodex(prompt, undefined, undefined, undefined, signal, {
          file: process.execPath, prefix: [installation.codex], cwd: project.root,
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
          file: installation.claude, cwd: project.root,
        }, access, (activity) => onActivity("Claude", activity), (event) => onDebug("Claude", event), models.Claude);
      } catch (error) {
        if (access === "workspace-write" && error instanceof OrcheflowError && error.launcherTermination === "unconfirmed") {
          onUnconfirmedClaudeWrite();
        }
        throw error;
      }
    },
  };
}, demo, process.platform === "win32" ? pickWindowsFolder : undefined, connectionRetryDelaysMs,
  installation && (() => listCodexModels(installation.codex)));

server.once("error", (error: NodeJS.ErrnoException) => {
  console.error(error.code === "EADDRINUSE"
    ? `Le port ${port} est déjà utilisé. Arrêtez l’ancien serveur ou définissez ORCHEFLOW_UI_PORT.`
    : "Le serveur Orcheflow n’a pas pu démarrer.");
  process.exitCode = 1;
});
// Une session Claude Code impose ses propres permissions aux processus qu'elle lance : Claude y refuserait toute écriture.
if (!demo && process.env.CLAUDECODE) console.warn("Orcheflow est lancé depuis Claude Code : Claude ne pourra sans doute pas écrire de fichiers. Lancez-le plutôt depuis un terminal ordinaire.");
server.listen(port, "127.0.0.1", () => {
  console.log(`Orcheflow — http://127.0.0.1:${port}/${demo ? " (démonstration)" : ""}`);
});
