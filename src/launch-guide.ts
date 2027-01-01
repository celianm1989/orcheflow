import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { missingDependencies, readManifest, startScript, type ProjectCheck } from "./project-checks.js";

const defaultPorts: Record<string, number> = { next: 3000, "react-scripts": 3000, nuxt: 3000, vite: 5173, astro: 4321 };

/** Noms des variables attendues. Les valeurs ne sont jamais lues dans un vrai fichier .env. */
async function expectedVariables(root: string): Promise<string[]> {
  const text = await readFile(join(root, ".env.example"), "utf8").catch(() => "");
  return [...text.matchAll(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/gm)].map(([, name]) => name).slice(0, 20);
}

/** Instructions tirées des fichiers réellement présents, et non d'un modèle. Rien si le produit n'est pas reconnu. */
export async function launchGuide(root: string, checks: readonly ProjectCheck[], features: readonly string[], language: "fr" | "en", platform = process.platform, shownRoot = root): Promise<string | undefined> {
  const t = (fr: string, en: string) => language === "en" ? en : fr;
  const manifest = await readManifest(root).catch(() => undefined);
  const lines = [`## ${t("Lancer le projet", "Run the project")}`, `- ${t("Dossier", "Folder")} : \`${shownRoot}\``];
  const script = manifest && startScript(manifest, false);
  if (manifest && script) {
    const npm = platform === "win32" ? "npm.cmd" : "npm";
    const installed = shownRoot === root && !await missingDependencies(root);
    const command = manifest.scripts[script];
    const port = /(?:-p|--port)[ =](\d{2,5})\b/.exec(command)?.[1] ?? Object.entries(defaultPorts).find(([name]) => new RegExp(`(^|\\s)${name}(\\s|$)`).test(command))?.[1];
    const variables = await expectedVariables(root);
    lines.push(`- ${t("Prérequis", "Requirements")} : Node.js ${manifest.node ?? t(`(version utilisée ici : ${process.version})`, `(version used here: ${process.version})`)}`);
    if (variables.length) lines.push(`- ${t("Variables d’environnement, voir", "Environment variables, see")} \`.env.example\` : ${variables.map((name) => `\`${name}\``).join(", ")}`);
    lines.push("", platform === "win32" ? "```powershell" : "```sh", `cd "${shownRoot}"`,
      ...(manifest.dependencies.length && !installed ? [`${npm} install`] : []),
      ...(script === "start" && manifest.scripts.build ? [`${npm} run build`] : []), `${npm} run ${script}`, "```", "");
    if (manifest.dependencies.length && installed) lines.push(t(`Les dépendances sont déjà installées. Sur un autre poste, lancez d’abord \`${npm} install\`.`, `Dependencies are already installed. On another computer, run \`${npm} install\` first.`), "");
    if (port) lines.push(`${t("Ouvrez ensuite", "Then open")} http://localhost:${port}. ${t("Si ce port est occupé, utilisez l’adresse affichée dans le terminal.", "If that port is busy, use the address shown in the terminal.")}`);
    else if (checks.some(({ script: name, url }) => name === "start" && url)) lines.push(t("Ouvrez ensuite l’adresse affichée dans le terminal.", "Then open the address shown in the terminal."));
  } else if (existsSync(join(root, "index.html"))) {
    lines.push(t("- Ouvrez `index.html` dans votre navigateur. Aucune installation n’est nécessaire.", "- Open `index.html` in your browser. Nothing needs installing."));
  } else return;
  if (features.length) lines.push("", `**${t("Fonctionnalités", "Features")}**`, ...features.map((feature) => `- ${feature}`));
  const words = { passed: t("réussite", "passed"), failed: t("échec", "failed"), "timed-out": t("délai dépassé", "timed out"), cancelled: t("annulé", "cancelled"), inconclusive: t("non concluant", "inconclusive") };
  const name = (check: ProjectCheck) => check.script === "install" ? "npm install" : check.script === "start" ? t("démarrage réel", "actual startup") : `npm run ${check.script}`;
  lines.push("", `**${t("Vérifications exécutées par Orcheflow", "Checks run by Orcheflow")}**`,
    ...(checks.length ? checks.map((check) => `- ${name(check)} : ${words[check.status]}`) : [`- ${t("aucune", "none")}`]));
  return lines.join("\n");
}
