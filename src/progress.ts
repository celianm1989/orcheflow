import type { AgentRole, AgentRoles } from "./agent-role.js";
import type { AgentActivity } from "./connectors/activity.js";
import type { AgentRetry } from "./connection-retry.js";
import type { DialogueEvent } from "./dialogue.js";
import type { ErrorCode, Provider } from "./errors.js";
import type { WorkflowEvent } from "./observability.js";
import type { ProductResult, ProductStatus, ProductStep } from "./product-workflow.js";
import { redact } from "./redact.js";
import type { AgentRef, TeamEvent } from "./team.js";

export type ProgressKind = "info" | "step" | "handoff" | "file" | "success" | "warning" | "error";
export interface ProgressMessage { type: "progress"; kind: ProgressKind; text: string; provider?: Provider }

/** Premier appel réel d'un agent, avec la configuration qui lui est transmise. */
export interface AgentCall { type: "agent.call"; provider: Provider; role?: AgentRole; model?: string; agent?: { id: string; name: string; instructions: string } }

/** Événements déjà diffusés à l'interface et utiles au récit de l'exécution. */
export type NarratedRecord =
  | DialogueEvent
  | TeamEvent
  | AgentRetry
  | AgentCall
  | { type: "context"; fileCount: number; filesTruncated: boolean; documents: { path: string }[] }
  | { type: "event"; event: WorkflowEvent }
  | { type: "product.status"; status: ProductStatus; detail?: string; provider?: Provider }
  | { type: "product.result"; result: ProductResult }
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
export function createNarrator(language: "fr" | "en", emit: (message: ProgressMessage) => void, roles: AgentRoles = {}) {
  const t = (fr: string, en: string) => language === "en" ? en : fr;
  /** « Claude, dans son rôle de Tech Lead, », ou le seul nom de l'agent sans rôle attribué. */
  const who = (provider: Provider, role = roles[provider]?.name) => {
    if (!role) return provider;
    const name = excerpt(role, 60);
    return t(`${provider}, dans son rôle ${/^[aeiouàâéèêîôû]/i.test(name) ? "d’" : "de "}${name},`, `${provider}, as ${name},`);
  };
  let speaker: Provider | undefined;
  let alreadySaid = new Set<string>();
  let reads = 0;
  let changed = new Map<string, "created" | "edited">();
  let filesTouched = false;
  let stoppedEarly = false;

  function say(kind: ProgressKind, text: string, provider?: Provider) {
    if (!text || alreadySaid.has(text)) return;
    alreadySaid.add(text);
    emit({ type: "progress", kind, text, ...(provider ? { provider } : {}) });
  }

  /** Début d'un appel : signale le relais si l'agent change. */
  function startCall(provider: Provider, first: string, relayed?: string) {
    const relay = speaker !== undefined && speaker !== provider;
    if (relay && (!relayed || roles[provider])) relayed = t(`${speaker} passe le relais. ${first}`, `${speaker} hands over. ${first}`);
    speaker = provider;
    alreadySaid = new Set();
    reads = 0;
    changed = new Map();
    say(relay ? "handoff" : "info", relay ? relayed! : first, provider);
  }

  /** `name` : agent d'une équipe. Sinon, le fournisseur désigne l'agent. */
  function activity(provider: Provider, item: AgentActivity, name: string = provider) {
    if (item.kind === "acting") return;
    if (item.kind === "model") {
      say("info", t(`${name} répond avec le modèle ${item.model}.`, `${name} is answering with the model ${item.model}.`), provider);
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
    if (item.kind === "created") changed.set(path, "created");
    else if (item.kind === "deleted") changed.delete(path);
    else if (!changed.has(path)) changed.set(path, "edited");
    const verb = {
      created: t("a créé", "created"), edited: t("a modifié", "edited"),
      written: t("a écrit", "wrote"), deleted: t("a supprimé", "deleted"),
    }[item.kind];
    say("file", `${name} ${verb} ${path}.`, provider);
  }

  function step(item: ProductStep) {
    if (item.type === "brief") {
      const { vision, acceptanceCriteria: { length: count }, assumptions, clarificationQuestions } = item.brief;
      say("success", t(`Cadrage terminé, ${count} critère${count > 1 ? "s" : ""} à satisfaire. Objectif : `,
        `Scope defined, with ${count} ${count > 1 ? "criteria" : "criterion"} to meet. Goal: `) + excerpt(vision), "Codex");
      if (assumptions.length && !clarificationQuestions.length) {
        say("info", t("Choix retenus : ", "Decisions made: ") + excerpt(assumptions.slice(0, 3).join(" ; ")), "Codex");
      }
    }
    if (item.type === "implemented" && changed.size) {
      const created = [...changed.values()].filter((value) => value === "created").length;
      const edited = changed.size - created;
      const parts = [
        ...(created ? [t(`${created} fichier${created > 1 ? "s" : ""} créé${created > 1 ? "s" : ""}`, `${created} file${created > 1 ? "s" : ""} created`)] : []),
        ...(edited ? [t(`${edited} fichier${edited > 1 ? "s" : ""} modifié${edited > 1 ? "s" : ""}`, `${edited} file${edited > 1 ? "s" : ""} edited`)] : []),
      ];
      say("success", t(`Claude a terminé cette étape : ${parts.join(", ")}.`, `Claude finished this step: ${parts.join(", ")}.`), "Claude");
    }
    if (item.type === "check") {
      const name = {
        install: t("L’installation des dépendances", "Installing dependencies"),
        start: t("Le démarrage du produit", "Starting the product"),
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
    if (item.type === "review") {
      const { acceptance, blockingFindings } = item.review;
      const met = acceptance.filter(({ status }) => status === "met").length;
      say(met === acceptance.length && !blockingFindings.length ? "success" : "warning",
        t(`Revue terminée : ${met} critère${met > 1 ? "s" : ""} sur ${acceptance.length} satisfait${met > 1 ? "s" : ""}.`,
          `Review finished: ${met} of ${acceptance.length} criteria met.`), "Codex");
      for (const finding of blockingFindings.slice(0, 3)) {
        say("warning", t("Problème relevé : ", "Issue found: ") + excerpt(finding), "Codex");
      }
      if (blockingFindings.length > 3) {
        const others = blockingFindings.length - 3;
        say("warning", t(`${others} autre${others > 1 ? "s" : ""} problème${others > 1 ? "s" : ""} dans le rapport.`,
          `${others} more issue${others > 1 ? "s" : ""} in the report.`), "Codex");
      }
    }
    if (item.type === "correction") {
      const cycle = t(`correction ${item.cycle} sur ${item.maxCycles} au maximum`, `fix ${item.cycle} of at most ${item.maxCycles}`);
      startCall("Claude", t(`${who("Claude")} corrige les problèmes relevés (${cycle}).`, `${who("Claude")} is fixing the issues found (${cycle}).`),
        t(`Codex passe le relais à Claude pour corriger les problèmes relevés (${cycle}).`,
          `Codex hands over to Claude to fix the issues found (${cycle}).`));
    }
  }

  function productResult({ status, review, limitations }: ProductResult) {
    if (status === "succeeded") say("success", t("Tous les critères sont satisfaits. Le rapport final est prêt.", "All criteria are met. The final report is ready."));
    else if (status === "failed") say("warning", t("Des problèmes restent à résoudre. Le rapport les détaille.", "Some issues remain. The report lists them."));
    else if (!review) say("warning", t("Des précisions sont nécessaires avant de créer des fichiers. Les questions sont dans le rapport.",
      "Some details are needed before any file is created. The questions are in the report."));
    else if (limitations.length) say("warning", t("Aucun blocage relevé, mais certains critères demandent votre vérification.",
      "Nothing is blocking, but some criteria need you to check them."));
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
    const label = ({ name, role }: AgentRef) => excerpt(name.toLowerCase() === role.toLowerCase() ? name : `${name} — ${role}`, 130);
    const begin = (agent: AgentRef, text: string) => {
      alreadySaid = new Set();
      reads = 0;
      changed = new Map();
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
          mixed: t("Demande de réalisation, avec des questions ou des explications à fournir.", "Build request, with questions or explanations to provide.") }[record.requestKind];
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
      case "turn.started": {
        const agent = who(record.provider, record.role);
        startCall(record.provider, speaker === undefined ? t(`${agent} analyse votre demande.`, `${agent} is analysing your request.`)
          : record.isFinal ? t(`${agent} rédige la synthèse finale.`, `${agent} is writing the final summary.`)
            : t(`${agent} poursuit le travail.`, `${agent} carries on.`));
        return;
      }
      case "agent.call":
        if (record.model) {
          const name = record.agent?.name ?? record.provider;
          say("info", t(`${name} est lancé avec le modèle ${record.model}.`, `${name} is started with the model ${record.model}.`), record.provider);
        }
        return;
      case "question":
        {
          const name = "agentName" in record ? record.agentName : record.provider;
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
      case "dialogue.finished-early":
        say("success", t(`Les deux agents confirment que le travail est terminé. Orcheflow s’arrête sans utiliser ${record.skippedCalls > 1 ? `les ${record.skippedCalls} appels restants` : "l’appel restant"}.`,
          `Both agents confirm the work is done. Orcheflow stops without using the ${record.skippedCalls} remaining call${record.skippedCalls > 1 ? "s" : ""}.`));
        return;
      case "question.answered":
        say("info", t("Votre réponse est prise en compte. Le travail reprend.", "Your answer has been taken into account. Work resumes."));
        return;
      case "autonomous.status":
        if (record.status === "complete") say("success", t("Les agents déclarent tous les critères satisfaits.", "The agents report that all criteria are met."));
        if (record.status === "limit-reached" || record.status === "no-progress") stoppedEarly = true;
        if (record.status === "limit-reached") say("warning", t("Le nombre maximal d’appels est atteint. Voici le meilleur résultat obtenu.", "The maximum number of calls is reached. Here is the best result so far."));
        if (record.status === "no-progress") say("warning", t("Les échanges n’avancent plus. Orcheflow arrête le dialogue.", "The exchange is no longer making progress. Orcheflow stops it."));
        return;
      case "event": {
        const { event } = record;
        if (event.type === "stage.started") {
          const { provider } = event;
          const action = {
            Generator: t("prépare une première proposition", "is drafting a first proposal"),
            Critic: t("relit la proposition et cherche ses points faibles", "is reviewing the proposal for weak points"),
            Reviser: t("améliore la proposition à partir de la critique", "is improving the proposal based on the review"),
          }[event.stage];
          startCall(provider, `${who(provider)} ${action}.`, t(`${speaker} passe le relais : ${provider} ${action}.`, `${speaker} hands over: ${provider} ${action}.`));
        }
        if (event.type === "stage.retry_scheduled") {
          say("warning", t(`${event.provider} est momentanément limité. Nouvelle tentative dans ${duration(event.delayMs)}.`,
            `${event.provider} is temporarily limited. Trying again in ${duration(event.delayMs)}.`), event.provider);
        }
        return;
      }
      case "product.status":
        if (record.status === "Cadrage du produit") {
          startCall("Codex", t(`${who("Codex")} analyse votre demande et définit les critères de réussite.`, `${who("Codex")} is analysing your request and setting the success criteria.`));
        } else if (record.status === "Implémentation en cours") {
          startCall("Claude", t(`${who("Claude")} réalise le produit.`, `${who("Claude")} is building the product.`),
            t("Codex passe le relais à Claude, qui réalise le produit.", "Codex hands over to Claude, who builds the product."));
        } else if (record.status === "Vérification du produit" && record.provider) {
          startCall("Codex", t(`${who("Codex")} compare le résultat aux critères.`, `${who("Codex")} is comparing the result with the criteria.`),
            t("Claude passe le relais à Codex, qui compare le résultat aux critères.", "Claude hands over to Codex, who compares the result with the criteria."));
        }
        return;
      case "team.analysis":
      case "team.plan":
      case "team.items":
      case "team.files":
      case "team.permissions":
      case "team.mission":
      case "team.synthesis":
      case "team.agent-failed": team(record); return;
      case "product.result": productResult(record.result); return;
      case "result":
        if (record.result && "status" in record.result && record.result.status === "partial") { say("warning", t("La réponse est prête, mais des points obligatoires ne sont pas satisfaits. Elle les signale.", "The answer is ready, but some required points are not met. It lists them.")); return; }
        if (!stoppedEarly) say("success", t("La réponse finale est prête.", "The final answer is ready.")); return;
      case "error": failure(record.diagnostic); return;
    }
  }

  return { observe, step, activity };
}
