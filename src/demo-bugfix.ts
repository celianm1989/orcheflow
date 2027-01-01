import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Connect } from "./agent-link.js";
import { OrcheflowError, type Provider } from "./errors.js";

const testFile = "test/persistence.test.js";
const broken = `  errorMessage.textContent = saveItems(storage, items)
    ? ''
    : 'Enregistrement impossible : la liste sera perdue au rechargement.';
  items = nextItems;
`;
const fixed = `  items = nextItems;
  errorMessage.textContent = saveItems(storage, items)
    ? ''
    : 'Enregistrement impossible : la liste sera perdue au rechargement.';
`;

const report = (context: { items?: { id: string }[] }, summary: string, extra: object = {}) =>
  ({ status: "done", summary, result: summary, items: (context.items ?? []).map(({ id }) => ({ id, status: "met", evidence: "Agent simulé." })), ...extra });

/**
 * Agents simulés pour la copie créée par demos/persistence-bug/prepare.js. Aucun modèle n'est appelé, mais les fichiers
 * écrits, les tests et le diff sont réels. ORCHEFLOW_DEMO_DELAY_MS ralentit chaque étape, pour essayer une interruption.
 */
export const connectBugfixDemo: Connect = ({ root }) => {
  const respond = (provider: Provider) => async (prompt: string, signal?: AbortSignal): Promise<string> => {
    const app = join(root, "public", "app.js");
    if (!existsSync(app) || !existsSync(join(root, "test", "support", "browser.js"))) throw new OrcheflowError("INVALID_CONFIGURATION", { provider });
    await sleep(Number(process.env.ORCHEFLOW_DEMO_DELAY_MS) || 300, undefined, { signal });
    const context = JSON.parse(prompt.split("\n\nContexte JSON\n\n").at(-1)!);
    const reply = (value: object) => JSON.stringify(value);
    if (prompt.includes("Étape : analyse de la demande")) return reply({
      requestKind: "bugfix", items: [{ id: "E1", type: "feature", text: "Un article ajouté reste visible après le rechargement" }],
      missions: [
        { id: "M1", agentId: context.agentId, title: "Chercher la cause", mission: "Localise l’enregistrement de la liste.", kind: "analysis", items: [] },
        { id: "M2", agentId: context.agentId, title: "Corriger l’enregistrement", mission: "Enregistre la nouvelle liste.", kind: "write", items: ["E1"], dependsOn: ["M1"] },
        { id: "M3", agentId: context.agentId, title: "Relire la correction", mission: "Relis le diff.", kind: "review", items: ["E1"], dependsOn: ["M2"] },
      ],
    });
    if (prompt.includes("Étape : mission d’analyse")) return reply(context.exploration
      ? report(context, "La liste est enregistrée avant d’être remplacée : le dernier changement manque au rechargement.")
      : { status: "explore", requests: [{ type: "search", query: "saveItems" }] });
    if (prompt.includes("Étape : mission de reproduction")) {
      writeFileSync(join(root, testFile), readFileSync(new URL("../demos/persistence-bug/persistence.test.js", import.meta.url)));
      return reply(report(context, "Test de reproduction écrit.", { test: {
        file: testFile, name: "un article ajouté reste visible après le rechargement de la page", expectedFailure: "l’article a disparu après le rechargement",
      } }));
    }
    if (prompt.includes("Étape : mission de réalisation")) {
      writeFileSync(app, readFileSync(app, "utf8").replaceAll("\r\n", "\n").replace(broken, fixed));
      return reply(report(context, "La liste est remplacée avant son enregistrement."));
    }
    return reply(report(context, "Le diff corrige la cause et le test couvre le rechargement."));
  };
  return { Codex: respond("Codex"), Claude: respond("Claude") };
};
