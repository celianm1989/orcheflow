import { nestedClaudeWarning, setupAgents } from "../agents-setup.js";
import { connectionRetryDelaysMs } from "../connection-retry.js";
import { createSessionStore } from "../session-store.js";
import { pickWindowsFolder } from "./folder-picker.js";
import { createUiServer, readProjects } from "./server.js";

const demo = process.argv.includes("--demo");
const bugDemo = process.argv.includes("--demo-bug");
const port = Number(process.env.ORCHEFLOW_UI_PORT ?? "4174");
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Port Orcheflow invalide.");
const { connect, available, listCodexModels } = setupAgents(bugDemo ? "bug" : demo ? "demo" : undefined);
const projects = readProjects(process.env.ORCHEFLOW_PROJECTS, process.cwd());
// La démonstration sans écriture ne laisse aucune session sur le poste.
const server = createUiServer(projects, connect, demo, process.platform === "win32" ? pickWindowsFolder : undefined, connectionRetryDelaysMs,
  listCodexModels, available, demo ? undefined : createSessionStore());

server.once("error", (error: NodeJS.ErrnoException) => {
  console.error(error.code === "EADDRINUSE"
    ? `Le port ${port} est déjà utilisé. Arrêtez l’ancien serveur ou définissez ORCHEFLOW_UI_PORT.`
    : "Le serveur Orcheflow n’a pas pu démarrer.");
  process.exitCode = 1;
});
const warning = demo || bugDemo ? undefined : nestedClaudeWarning();
if (warning) console.warn(warning);
if (available.length === 1) console.log(`Un seul fournisseur configuré : ${available[0]} réalise toutes les étapes du mode Équipe, même celles des agents configurés sur l’autre.${
  process.env.ORCHEFLOW_PROVIDERS ? " La variable ORCHEFLOW_PROVIDERS de ce terminal l’impose. Pour la retirer : Remove-Item Env:ORCHEFLOW_PROVIDERS" : ""}`);
server.listen(port, "127.0.0.1", () => {
  console.log(`Orcheflow — http://127.0.0.1:${port}/${demo ? " (démonstration)" : bugDemo ? " (agents simulés)" : ""}`);
});
