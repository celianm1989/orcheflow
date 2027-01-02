import type { AgentRole } from "./agent-role.js";
import type { AgentActivity } from "./connectors/activity.js";
import type { AgentRetry } from "./connection-retry.js";
import type { ErrorCode, Provider } from "./errors.js";
import type { CheckStep } from "./project-checks.js";
import { redact } from "./redact.js";
import type { AgentRef, TeamEvent, TeamStop } from "./team.js";
import { labelOf } from "./team-plan.js";

export type ProgressKind = "info" | "step" | "handoff" | "file" | "success" | "warning" | "error";
export interface ProgressMessage { type: "progress"; kind: ProgressKind; text: string; provider?: Provider }

/** Premier appel réel d'un agent, avec la configuration qui lui est transmise. */
export interface AgentCall { type: "agent.call"; provider: Provider; role?: AgentRole; model?: string; agent?: { id: string; name: string; instructions: string; team?: string } }

/** Événements déjà diffusés à l'interface et utiles au récit de l'exécution. */
export type NarratedRecord =
  | TeamEvent
  | AgentRetry
  | AgentCall
  | { type: "context"; fileCount: number; filesTruncated: boolean; documents: { path: string }[] }
  | { type: "result"; result?: object }
  | { type: "error"; diagnostic: { code: ErrorCode; provider?: Provider; timeoutMs?: number } };

const maxText = 220;
const maxReadsPerCall = 8;

/** Le suivi suit la langue du message : anglais s'il domine, français sinon. */
export function detectLanguage(text: string): "fr" | "en" {
  const words = text.toLocaleLowerCase("fr").match(/\p{L}+/gu) ?? [];
  const count = (list: string) => words.filter((word) => list.split(" ").includes(word)).length;
  return count("the and with for this that is are to of add create make fix please should") >
    count("le la les et avec pour ce cette est sont de des du un une ajoute crée fais corrige dans") ? "en" : "fr";
}

/** Texte d'agent ramené à un extrait court, sans mise en forme ni secret reconnaissable. */
function excerpt(text: string, max = maxText): string {
  const clean = redact(text).replace(/```[\s\S]*?(```|$)/g, " ").replace(/[*`#>]+/g, "").replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

function duration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  const rest = seconds % 60;
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min${rest ? ` ${rest} s` : ""}`;
}

/** Traduit les événements réels d'une exécution en messages courts. N'appelle aucun modèle. */
export function createNarrator(language: "fr" | "en", emit: (message: ProgressMessage) => void) {
  const t = (fr: string, en: string) => language === "en" ? en : fr;
  let speaker: Provider | undefined;
  let alreadySaid = new Set<string>();
  let reads = 0;
  let filesTouched = false;

  function say(kind: ProgressKind, text: string, provider?: Provider) {
    if (!text || alreadySaid.has(text)) return;
    alreadySaid.add(text);
    emit({ type: "progress", kind, text, ...(provider ? { provider } : {}) });
  }

  /** Un modèle est toujours annoncé avec son fournisseur, quel que soit le nom donné à l'agent. */
  const withProvider = (name: string, provider: Provider) => name.toLowerCase().startsWith(provider.toLowerCase()) ? name : `${name} (${provider})`;

  /** `name` : agent d'une équipe. Sinon, le fournisseur désigne l'agent. */
  function activity(provider: Provider, item: AgentActivity, name: string = provider) {
    if (item.kind === "acting") return;
    if (item.kind === "model") {
      const who = withProvider(name, provider);
      say("info", t(`${who} répond avec le modèle ${item.model}.`, `${who} is answering with the model ${item.model}.`), provider);
      return;
    }
    const path = "path" in item && item.path ? excerpt(item.path, 120) : undefined;
    switch (item.kind) {
      case "note":
        // Une réponse structurée est destinée à Orcheflow, pas au lecteur.
        if (!/^\s*[{[]/.test(item.text)) say("info", excerpt(item.text), provider);
        return;
      case "plan": say("info", t(`Plan de ${name} : `, `${name}’s plan: `) + excerpt(item.text), provider); return;
      case "explore": say("info", t(`${name} parcourt les fichiers du projet.`, `${name} is looking through the project files.`), provider); return;
      case "read":
        if (++reads > maxReadsPerCall) say("info", t(`${name} poursuit la lecture du projet.`, `${name} keeps reading the project.`), provider);
        else if (path) say("info", t(`${name} lit ${path}.`, `${name} is reading ${path}.`), provider);
        return;
      case "retry":
        say("warning", t(
          `Le service de ${provider} ne répond pas correctement. ${name} réessaie${item.attempt ? ` (tentative ${item.attempt})` : ""}.`,
          `${provider}’s service is not responding properly. ${name} is trying again${item.attempt ? ` (attempt ${item.attempt})` : ""}.`), provider);
        return;
      case "write-failed":
        say("warning", path
          ? t(`${name} n’a pas pu modifier ${path}.`, `${name} could not change ${path}.`)
          : t(`${name} n’a pas pu modifier un fichier.`, `${name} could not change a file.`), provider);
        return;
    }
    filesTouched = true;
    if (!path) return;
    const verb = {
      created: t("a créé", "created"), edited: t("a modifié", "edited"),
      written: t("a écrit", "wrote"), deleted: t("a supprimé", "deleted"),
    }[item.kind];
    say("file", `${name} ${verb} ${path}.`, provider);
  }

  function step(item: CheckStep) {
    if (item.type === "check") {
      const name = {
        install: t("L’installation des dépendances", "Installing dependencies"),
        start: t("Le démarrage du produit", "Starting the product"),
        reproduction: t("Le test de reproduction", "The reproduction test"),
        test: t("Les tests du projet", "The project’s tests"),
        typecheck: t("La vérification des types", "Type checking"),
        build: t("La construction du projet", "The project build"),
      }[item.script];
      const { result } = item;
      if (!result) {
        // Chaque série de contrôles est annoncée, même après une correction.
        alreadySaid = new Set();
        say("step", {
          install: t("Orcheflow installe les dépendances (npm install). Cela peut prendre une minute ou plus.", "Orcheflow is installing dependencies (npm install). This can take a minute or more."),
          reproduction: t("Orcheflow lance le test qui reproduit le bug.", "Orcheflow is running the test that reproduces the bug."),
          start: t("Orcheflow démarre le produit pour vérifier qu’il répond.", "Orcheflow is starting the product to check that it responds."),
          test: t("Orcheflow lance les tests du projet.", "Orcheflow is running the project’s tests."),
          typecheck: t("Orcheflow vérifie les types.", "Orcheflow is checking types."),
          build: t("Orcheflow construit le projet.", "Orcheflow is building the project."),
        }[item.script]);
      } else if (result.status === "passed") {
        say("success", `${name}${t(" : réussite en ", ": passed in ")}${duration(result.durationMs)}.`);
        // Sans ce rappel, un démarrage réussi se lit comme la fin du travail.
        if (item.script === "start") say("info", t("Ce n’est pas encore terminé : la réponse finale, avec les instructions de lancement, s’affichera ici.", "Not finished yet: the final answer, with launch instructions, will appear here."));
      } else if (result.status === "failed") {
        say("warning", result.environment
          ? `${name}${t(" : échec dû au poste ou au réseau, pas au projet.", ": failed because of this computer or the network, not the project.")}`
          : `${name}${t(" : échec. Le détail est transmis à la revue.", ": failed. The details go to the review.")}`);
      } else if (result.status === "inconclusive") {
        say("warning", `${name}${t(" : résultat non concluant.", ": inconclusive.")}`);
      } else if (result.status === "timed-out") {
        say("warning", `${name}${t(" : délai dépassé.", ": timed out.")}`);
      }
    }
    if (item.type === "no-checks") {
      say("warning", t("Le projet ne déclare aucun test automatique. La revue s’appuie sur les fichiers.",
        "The project declares no automated checks. The review relies on the files."));
    }
  }

  function failure({ code, provider, timeoutMs }: { code: ErrorCode; provider?: Provider; timeoutMs?: number }) {
    const who = provider ?? t("L’agent", "The agent");
    const kept = filesTouched ? t(" Les fichiers déjà modifiés restent en place.", " Files already changed stay in place.") : "";
    const known: Partial<Record<ErrorCode, string>> = {
      AGENT_TIMEOUT: t(`${who} n’a pas terminé dans le délai prévu${timeoutMs ? ` (${duration(timeoutMs)})` : ""}. L’exécution s’arrête.`,
        `${who} did not finish in the time allowed${timeoutMs ? ` (${duration(timeoutMs)})` : ""}. The run stops.`),
      NETWORK_ERROR: t(`La connexion au service de ${who} est perdue. L’exécution s’arrête.`, `The connection to ${who}’s service was lost. The run stops.`),
      QUOTA_EXHAUSTED: t(`${who} n’a plus de crédits disponibles. L’exécution s’arrête.`, `${who} has no credits left. The run stops.`),
      AUTHENTICATION_ERROR: t(`La connexion au compte de ${who} est refusée. L’exécution s’arrête.`, `Sign-in for ${who} was refused. The run stops.`),
      INVALID_RESPONSE: t(`La réponse de ${who} est inexploitable. L’exécution s’arrête.`, `The response from ${who} could not be used. The run stops.`),
      PROCESS_FAILED: t(`${who} s’est arrêté de façon inattendue. L’exécution s’arrête.`, `${who} stopped unexpectedly. The run stops.`),
      WORKFLOW_CANCELLED: t("L’exécution est annulée.", "The run is cancelled."),
    };
    say("error", (known[code] ?? t("Un problème empêche de continuer. L’exécution s’arrête.", "A problem prevents the run from continuing. It stops here.")) + kept, provider);
  }

  /** Missions d'une équipe de projet. Chaque message vient d'une étape effectivement lancée ou terminée. */
  function team(record: Extract<TeamEvent, { type: `team.${string}` }>) {
    const label = (agent: AgentRef) => excerpt(labelOf(agent), 210);
    const begin = (agent: AgentRef, text: string) => {
      alreadySaid = new Set();
      reads = 0;
      say(speaker === undefined ? "info" : "handoff", text, agent.provider);
      speaker = agent.provider;
    };
    switch (record.type) {
      case "team.analysis":
        begin(record.agent, t(`${label(record.agent)} : j’analyse l’ensemble de votre demande.`, `${label(record.agent)}: analysing your whole request.`));
        return;
      case "team.plan": {
        const count = (...types: string[]) => record.items.filter(({ type }) => types.includes(type)).length;
        const total = record.items.length;
        const questions = count("question");
        const limits = count("constraint", "prohibition", "condition");
        const details = [
          ...(questions ? [t(`${questions} question${questions > 1 ? "s" : ""}`, `${questions} question${questions > 1 ? "s" : ""}`)] : []),
          ...(limits ? [t(`${limits} contrainte${limits > 1 ? "s" : ""} ou condition${limits > 1 ? "s" : ""}`, `${limits} constraint${limits > 1 ? "s" : ""} or condition${limits > 1 ? "s" : ""}`)] : []),
        ].join(t(" et ", " and "));
        if (record.resumed) say("success", t(`Reprise du travail : ${total} élément${total > 1 ? "s" : ""} déjà relevé${total > 1 ? "s" : ""}, sans nouvelle analyse.`, `Resuming the work: ${total} item${total > 1 ? "s" : ""} already listed, no new analysis.`));
        else say("success", t(`${label(record.agent)} : ${total} élément${total > 1 ? "s" : ""} relevé${total > 1 ? "s" : ""} dans votre demande`,
          `${label(record.agent)}: ${total} item${total > 1 ? "s" : ""} found in your request`) + (details ? t(`, dont ${details}.`, `, including ${details}.`) : "."), record.agent.provider);
        const kind = { information: "", analysis: "", build: t("Demande de réalisation : des fichiers seront produits.", "Build request: files will be produced."),
          mixed: t("Demande de réalisation, avec des questions ou des explications à fournir.", "Build request, with questions or explanations to provide."),
          bugfix: t("Bug signalé : recherche de la cause, test qui le reproduit, correction, puis contrôle.", "Bug reported: finding the cause, a test that reproduces it, the fix, then a review.") }[record.requestKind];
        if (kind) say("info", kind);
        const names = [...new Set(record.missions.map(({ agent }) => agent.name))].map((name) => excerpt(name, 60)).join(", ");
        if (record.missions.length) say("info", t(`${record.missions.length} mission${record.missions.length > 1 ? "s" : ""} prévue${record.missions.length > 1 ? "s" : ""}, avec ${names}.`,
          `${record.missions.length} mission${record.missions.length > 1 ? "s" : ""} planned, with ${names}.`));
        if (record.warnings.includes("unknown-agent")) say("warning", t(`Une mission visait un agent absent de l’équipe. ${excerpt(record.agent.name, 60)} la prend en charge.`, `A mission named an agent who is not in the team. ${excerpt(record.agent.name, 60)} takes it.`));
        return;
      }
      case "team.mission": {
        const { agent } = record;
        if (record.status === "started") begin(agent, `${label(agent)}${t(" : ", ": ")}${excerpt(record.title)}`);
        else if (record.status === "done") say("success", `${label(agent)}${t(" : ", ": ")}${excerpt(record.summary) || t("mission terminée.", "mission finished.")}`, agent.provider);
        else say(record.status === "not-applicable" ? "info" : "warning", t(`Mission « ${excerpt(record.title, 100)} » non réalisée. ${excerpt(record.reason)}`, `Mission “${excerpt(record.title, 100)}” not carried out. ${excerpt(record.reason)}`), agent.provider);
        return;
      }
      case "team.permissions": {
        const { write, commands, install } = record.permissions;
        const granted = [...(write ? [t("écrire dans le dossier", "write in the folder")] : []), ...(install ? [t("installer les dépendances", "install dependencies")] : []), ...(commands ? [t("lancer les scripts du projet", "run the project’s scripts")] : [])];
        say("info", t(`Autorisé pour cette demande : ${granted.join(", ")}.`, `Allowed for this request: ${granted.join(", ")}.`));
        return;
      }
      case "team.workspace":
        say("info", t(`Les agents travaillent dans une copie de ${record.fileCount} fichier${record.fileCount > 1 ? "s" : ""}, avec vos modifications en cours. Votre dossier reste intact.`, `Agents work in a copy of ${record.fileCount} file${record.fileCount > 1 ? "s" : ""}, including your current changes. Your folder stays untouched.`));
        return;
      case "team.explore":
        for (const { type, query, path, startLine, endLine, found } of record.results) {
          const name = excerpt(record.agent.name, 60);
          say("info", type === "search"
            ? t(`${name} cherche « ${excerpt(query ?? "", 80)} »${path ? ` dans ${excerpt(path, 80)}` : ""} : ${found} ligne${found > 1 ? "s" : ""}.`, `${name} searches “${excerpt(query ?? "", 80)}”${path ? ` in ${excerpt(path, 80)}` : ""}: ${found} line${found === 1 ? "" : "s"}.`)
            : found ? t(`${name} lit ${excerpt(path ?? "", 120)}, lignes ${startLine} à ${endLine}.`, `${name} reads ${excerpt(path ?? "", 120)}, lines ${startLine} to ${endLine}.`)
              : t(`${name} n’a pas pu lire ${excerpt(path ?? "", 120)}.`, `${name} could not read ${excerpt(path ?? "", 120)}.`), record.agent.provider);
        }
        return;
      case "team.reproduction": {
        const { reproduced, problem, after } = record.reproduction;
        if (after) return;
        if (reproduced) say("success", t("Bug reproduit : le test échoue pour la raison attendue.", "Bug reproduced: the test fails for the expected reason."));
        else say("warning", t("Bug non reproduit par ce test. ", "Bug not reproduced by this test. ") + excerpt(problem ?? ""));
        return;
      }
      case "team.synthesis":
        begin(record.agent, t(`${label(record.agent)} : je rédige la réponse finale.`, `${label(record.agent)}: writing the final answer.`));
        return;
      case "team.agent-failed":
        say("warning", t(`${label(record.agent)} n’a pas pu répondre (${record.errorCode}).`, `${label(record.agent)} could not answer (${record.errorCode}).`) +
          (record.next ? t(` ${label(record.next)} prend le relais.`, ` ${label(record.next)} takes over.`) : ""), record.agent.provider);
        return;
    }
  }

  function observe(record: NarratedRecord) {
    switch (record.type) {
      case "context": {
        const { fileCount: count, filesTruncated, documents } = record;
        const names = documents.slice(0, 3).map(({ path }) => excerpt(path, 80)).join(", ");
        const more = documents.length > 3 ? t(" et d’autres", " and others") : "";
        const total = `${count}${filesTruncated ? "+" : ""}`;
        say("info", t(`Orcheflow a parcouru le projet : ${total} fichier${count > 1 ? "s" : ""} repéré${count > 1 ? "s" : ""}`,
          `Orcheflow scanned the project: ${total} file${count === 1 ? "" : "s"} found`) +
          (names ? t(`, dont ${names}${more} transmis aux agents.`, `, with ${names}${more} shared with the agents.`) : "."));
        return;
      }
      case "agent.call":
        if (record.model) {
          const name = withProvider(record.agent?.name ?? record.provider, record.provider);
          say("info", t(`${name} est lancé avec le modèle ${record.model}.`, `${name} is started with the model ${record.model}.`), record.provider);
        }
        return;
      case "question":
        {
          const name = record.agentName;
          say("info", t(`${name} a besoin d’une précision pour continuer.`, `${name} needs a detail from you to continue.`), record.provider);
        }
        return;
      case "agent.retry": {
        const { provider, retry, maxRetries } = record;
        const wait = duration(record.delayMs);
        // Les messages de la tentative suivante doivent pouvoir réapparaître.
        alreadySaid = new Set();
        reads = 0;
        say("warning", record.errorCode === "AGENT_TIMEOUT"
          ? t(`${provider} n’a pas répondu à temps. Relance ${retry} sur ${maxRetries} dans ${wait}.`, `${provider} did not answer in time. Retry ${retry} of ${maxRetries} in ${wait}.`)
          : t(`La connexion au service de ${provider} est perdue. Relance ${retry} sur ${maxRetries} dans ${wait}.`, `The connection to ${provider}’s service was lost. Retry ${retry} of ${maxRetries} in ${wait}.`), provider);
        return;
      }
      case "question.answered":
        say("info", t("Votre réponse est prise en compte. Le travail reprend.", "Your answer has been taken into account. Work resumes."));
        return;
      case "team.analysis":
      case "team.plan":
      case "team.items":
      case "team.files":
      case "team.permissions":
      case "team.mission":
      case "team.workspace":
      case "team.explore":
      case "team.reproduction":
      case "team.synthesis":
      case "team.agent-failed": team(record); return;
      case "result":
        if (record.result && "stop" in record.result && (record.result.stop as TeamStop).reason !== "done") {
          const { reason, text } = record.result.stop as TeamStop;
          say(reason === "manual-checks" ? "success" : "warning", `${t("Arrêt : ", "Stopped: ")}${text}`);
          return;
        }
        if (record.result && "status" in record.result && record.result.status === "partial") { say("warning", t("La réponse est prête, mais des points obligatoires ne sont pas satisfaits. Elle les signale.", "The answer is ready, but some required points are not met. It lists them.")); return; }
        say("success", t("La réponse finale est prête.", "The final answer is ready.")); return;
      case "error": failure(record.diagnostic); return;
    }
  }

  return { observe, step, activity };
}
