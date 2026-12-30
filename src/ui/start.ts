import { realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { callClaude } from "../connectors/claude.js";
import { callCodex } from "../connectors/codex.js";
import { createUiServer, readProjects, type UiProject } from "./server.js";

const demo = process.argv.includes("--demo");
const port = Number(process.env.ORCHEFLOW_UI_PORT ?? "4173");
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Port Orcheflow invalide.");
const projects = readProjects(process.env.ORCHEFLOW_PROJECTS, process.cwd());
const npmRoot = process.env.APPDATA ? join(process.env.APPDATA, "npm", "node_modules") : "";

function installedFile(...parts: string[]) {
  if (!npmRoot || process.platform !== "win32") throw new Error("Installations npm Windows attendues pour ce POC.");
  const path = realpathSync(join(npmRoot, ...parts));
  if (!statSync(path).isFile()) throw new Error("Connecteur local introuvable.");
  return path;
}

const installation = demo ? undefined : {
  codex: installedFile("@openai", "codex", "bin", "codex.js"),
  claude: installedFile("@anthropic-ai", "claude-code", "bin", "claude.exe"),
};
const server = createUiServer(projects, (project: UiProject) => {
  if (!installation) {
    const respond = (provider: string) => async (prompt: string, signal?: AbortSignal) => {
      await sleep(420, undefined, { signal });
      if (prompt.includes("Rôle Generator.")) return `${provider} propose de partir des objectifs du projet ${project.name} et de vérifier d’abord les critères d’acceptation.`;
      if (prompt.includes("Rôle Critic.")) return `${provider} relève un point à préciser : associer une vérification concrète à chaque critère.`;
      return `Pour avancer sur ${project.name} :\n\n1. Définir le résultat attendu et un scénario représentatif.\n2. Associer une vérification à chaque critère.\n3. Exécuter le scénario et consigner les écarts.\n\nRéponse de démonstration produite par ${provider} simulé.`;
    };
    return { Codex: respond("Codex"), Claude: respond("Claude") };
  }
  if (realpathSync(project.root) !== project.root) throw new Error("Le dossier de projet a changé.");
  return {
    Codex: (prompt, signal) => callCodex(prompt, undefined, undefined, undefined, signal, {
      file: process.execPath, prefix: [installation.codex], cwd: project.root,
    }),
    Claude: (prompt, signal) => callClaude(prompt, undefined, undefined, signal, {
      file: installation.claude, cwd: project.root,
    }),
  };
}, demo);

server.listen(port, "127.0.0.1", () => {
  console.log(`Orcheflow — http://127.0.0.1:${port}/${demo ? " (démonstration)" : ""}`);
});
