import { modelPattern, parseRole, providers, type AgentRole } from "./agent-role.js";
import { validQuestion, type DialogueQuestion } from "./dialogue.js";
import { isRecord, type Provider } from "./errors.js";

/** Équipe d'un agent, telle que configurée au lancement. Elle sert dans plusieurs projets : rien de propre à un projet n'y figure. */
export interface AgentTeam { id: string; name: string; mission: string; instructions: string; deliverables?: string; successCriteria?: string }

/** Agent d'une équipe, tel que configuré au lancement. Le navigateur conserve les équipes ; une session garde celles qu'elle a utilisées. */
export interface TeamAgent {
  id: string;
  name: string;
  description: string;
  provider: Provider;
  /** Une chaîne vide laisse la CLI choisir son modèle. */
  model: string;
  role: AgentRole;
  roleDescription: string;
  /** Consignes propres à cet agent. */
  instructions: string;
  /** Absente pour l'agent du terminal et les sessions antérieures aux équipes réutilisables. */
  team?: AgentTeam;
}

/** Limites d'une exécution. `untilDone` cycles : seuls le plafond d'appels et l'absence de progrès arrêtent alors les corrections. */
export const runLimits = { minCalls: 2, maxCalls: 30, untilDone: 30 };

/** Le nombre d'agents n'est pas limité : seule la taille de la requête l'est. */
export const teamLimits = { name: 60, description: 300, mission: 600, instructions: 4_000, deliverables: 1_000, successCriteria: 1_000 };

const itemTypes = ["objective", "question", "feature", "quality", "constraint", "prohibition", "condition", "expectation",
  "preference", "deliverable", "acceptance", "explanation", "decision"] as const;
export type ItemType = typeof itemTypes[number];
export type ItemStatus = "todo" | "in-progress" | "answered" | "met" | "partial" | "unmet" | "blocked" | "not-applicable";

/** Avancement réel d'un élément à produire, établi par Orcheflow et non par l'agent. */
export type ItemStage = "proposed" | "implemented" | "verified" | "blocked";

/** Élément important de la demande, suivi jusqu'à la réponse finale. */
export interface TeamItem {
  id: string;
  type: ItemType;
  text: string;
  required: boolean;
  status: ItemStatus;
  /** Agent que l'utilisateur a nommé pour cet élément. */
  requestedAgentId?: string;
  /** Dernier agent à avoir rendu compte de cet élément. */
  agentId?: string;
  evidence?: string;
  note?: string;
  /** Travail fini selon l'agent : ce que seul l'utilisateur peut encore contrôler. L'élément n'est pas satisfait pour autant. */
  manualCheck?: string;
  /** Constaté par un agent qui n'a pas réalisé le travail. */
  verified?: boolean;
  stage?: ItemStage;
}

/** Ce que l'utilisateur accorde pour le dossier de travail. Un rôle n'en accorde aucune. */
export interface TeamPermissions {
  /** Missions de réalisation : lire, créer et modifier les fichiers du dossier. */
  write: boolean;
  /** Orcheflow lance les scripts npm du produit (test, typecheck, build) et vérifie son démarrage. */
  commands: boolean;
  /** Orcheflow lance npm install, seule opération qui utilise le réseau. */
  install: boolean;
}
export function parsePermissions(value: unknown): TeamPermissions | undefined {
  if (value === undefined) return { write: false, commands: false, install: false };
  if (!isRecord(value)) return;
  const { write, commands, install } = value;
  return typeof write === "boolean" && typeof commands === "boolean" && typeof install === "boolean" ? { write, commands, install } : undefined;
}

export const requestKinds = ["information", "analysis", "build", "mixed", "bugfix"] as const;
/** Nature de la demande : réponse, analyse, réalisation, réalisation avec des explications, ou correction d'un défaut signalé. */
export type RequestKind = typeof requestKinds[number];

/** « reproduce » : écrire le test qui échoue à cause du bug, sans rien corriger. */
export type MissionKind = "analysis" | "reproduce" | "write" | "review";
export interface TeamMission {
  id: string;
  agentId: string;
  title: string;
  mission: string;
  kind: MissionKind;
  items: string[];
  dependsOn: string[];
  /** Élément de type « condition » qui doit être rempli avant de commencer. */
  condition?: string;
}

export type TeamQuestion = Omit<DialogueQuestion, "id"> & { blocks: string[]; conflict?: string[] };
export interface ItemReport { id: string; status: ItemStatus; evidence: string; manualCheck?: string }
export interface TeamPlan {
  items: TeamItem[];
  missions: TeamMission[];
  questions: TeamQuestion[];
  /** Réponse directe de l'agent qui a analysé la demande. */
  answer?: string;
  requestKind: RequestKind;
  /** La demande exige de créer ou de modifier des fichiers, et pas seulement une proposition. */
  needsWrite: boolean;
  reports: ItemReport[];
  warnings: string[];
}

const maxItems = 40;
const maxMissions = 12;
export const maxQuestions = 3;

const text = (value: unknown, max: number): string => typeof value === "string" ? value.trim().slice(0, max) : "";
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const strings = (value: unknown): string[] => list(value).filter((item): item is string => typeof item === "string");

const validId = (id: unknown): id is string => typeof id === "string" && /^[\w-]{1,80}$/.test(id);

function parseTeams(value: unknown): Map<string, AgentTeam> | undefined {
  const teams = new Map<string, AgentTeam>();
  if (value === undefined) return teams;
  if (!Array.isArray(value)) return;
  for (const item of value as unknown[]) {
    if (!isRecord(item) || !validId(item.id) || teams.has(item.id) || typeof item.name !== "string" || !item.name.trim() || item.name.length > teamLimits.name ||
        typeof item.mission !== "string" || item.mission.length > teamLimits.mission ||
        typeof item.instructions !== "string" || item.instructions.length > teamLimits.instructions) return;
    const team: AgentTeam = { id: item.id, name: item.name.trim(), mission: item.mission.trim(), instructions: item.instructions.trim() };
    for (const field of ["deliverables", "successCriteria"] as const) {
      const value = item[field];
      if (value === undefined) continue;
      if (typeof value !== "string" || value.length > teamLimits[field]) return;
      if (value.trim()) team[field] = value.trim();
    }
    teams.set(item.id, team);
  }
  return teams;
}

/** Renvoie undefined si une seule configuration est invalide : aucun agent n'est écarté en silence. */
export function parseTeam(value: unknown, teamList?: unknown): TeamAgent[] | undefined {
  const teams = parseTeams(teamList);
  if (!teams || !Array.isArray(value) || value.length < 1) return;
  const agents: TeamAgent[] = [];
  for (const item of value as unknown[]) {
    if (!isRecord(item)) return;
    const { id, name, provider, model } = item;
    const role = parseRole(item.role);
    const roleDescription = isRecord(item.role) ? text(item.role.description, teamLimits.description) : "";
    const team = typeof item.teamId === "string" ? teams.get(item.teamId) : undefined;
    if (!validId(id) || agents.some((agent) => agent.id === id) || (item.teamId !== undefined && !team) ||
        typeof name !== "string" || !name.trim() || name.length > teamLimits.name || !role ||
        (provider !== providers[0] && provider !== providers[1]) ||
        typeof model !== "string" || (model !== "" && !modelPattern.test(model)) ||
        typeof item.description !== "string" || item.description.length > teamLimits.description ||
        typeof item.instructions !== "string" || item.instructions.length > teamLimits.instructions) return;
    agents.push({ id, name: name.trim(), description: item.description.trim(), provider, model, role, roleDescription, instructions: item.instructions.trim(), ...(team ? { team } : {}) });
  }
  return agents;
}

/** « Arthur — Software Engineering — Product Owner ». Un rôle identique au nom n'est pas répété. */
export function labelOf({ name, team, role }: { name: string; team?: string; role: string }): string {
  return [name, team, name.toLocaleLowerCase("fr") === role.toLocaleLowerCase("fr") ? undefined : role].filter(Boolean).join(" — ");
}
export const agentLabel = ({ name, role, team }: Pick<TeamAgent, "name" | "role" | "team">): string => labelOf({ name, team: team?.name, role: role.name });

/** Questions écrites dans la demande. Elles servent à vérifier que l'analyse n'en oublie aucune. */
export function explicitQuestions(message: string): string[] {
  return message.replace(/```[\s\S]*?(```|$)/g, " ").split(/(?<=[.!?…]["»”)\]*_]*)\s+(?!["»”)\]])|\n+/)
    .map((sentence) => sentence.replace(/^\s*(?:[-*+•>]|\d+[.)])\s+/, "").trim())
    .filter((sentence) => /\p{L}.*\?["»”)\]*_\s]*$/u.test(sentence)).slice(0, 20).map((sentence) => sentence.slice(0, 600));
}

/** Éléments à respecter par toutes les missions, et pas seulement par celle qui les traite. */
export const isShared = ({ type }: Pick<TeamItem, "type">): boolean =>
  ["constraint", "prohibition", "quality", "condition", "expectation", "preference", "decision"].includes(type);

/** Éléments qu'une réalisation doit produire. Une déclaration d'agent ne suffit pas à les satisfaire. */
export const isAction = ({ type }: Pick<TeamItem, "type">): boolean => ["objective", "feature", "deliverable", "acceptance"].includes(type);

const buildRequest = new RegExp([
  // Un ordre en début de phrase ou de proposition : « Explique comment on crée un projet » n'en est pas un.
  String.raw`(?:^|[.!?;:,\n]\s*|(?<!\p{L})(?:et|puis|and|then|please|(?:peux|pourrais|pouvez|pourriez)[ -](?:tu|vous)|can you|je veux(?: que tu)?|tu peux|vous pouvez|il faut)\s+)`,
  String.raw`(?:(?:re)?cré(?:e|er|ez|es)|développe[rz]?|réalise[rz]?|implémente[rz]?|construi(?:s|re|sez)|code[rz]?|corrige[rz]?|ajoute[rz]?|modifie[rz]?|génère|générer|create|build|develop|implement|fix|add|write|make)(?:[- ]moi)?\s+`,
  String.raw`(?:un|une|le|la|les|l['’]|des|ce|cet|cette|ces|mon|ma|mes|a|an|the|this|these|my|some)\s*`,
  String.raw`(?:(?!(?:plan|liste|proposition|exemple|résumé|synthèse|analyse|description|documentation|list|summary|proposal|example)(?!\p{L}))[\p{L}\p{N}.-]+\s+){0,2}`,
  String.raw`(?:projet|application|appli|app|site|page|composant|fichier|fonctionnalité|bug|test|jeu|outil|script|serveur|api|interface|formulaire|project|website|component|file|feature|game|tool|server|form)s?(?!\p{L})`,
].join(""), "iu");
/** Ordre explicite de réaliser un produit. Rattrape une analyse qui le traiterait comme une simple question. */
export const requestsBuild = (message: string): boolean => buildRequest.test(message.normalize("NFC").replace(/```[\s\S]*?(```|$)/g, " "));

/** Agent à qui confier une écriture. Le rôle oriente le choix, il n'accorde aucun droit. */
export function chooseBuilder(agents: readonly TeamAgent[]): TeamAgent | undefined {
  return agents.find(({ role }) => /développeu|developer|full.?stack|front.?end|back.?end/i.test(role.name)) ??
    agents.find(({ role }) => /ingénieur|engineer|tech lead|architecte/i.test(role.name) && !/qa|test/i.test(role.name)) ??
    agents.find(({ provider }) => provider === "Claude") ??
    agents.find(({ role }) => !/product|business|scrum|chef de projet/i.test(role.name)) ?? agents[0];
}

/** Agent qui contrôle le travail d'un autre : de préférence un rôle de contrôle, quelle que soit son équipe. */
export function chooseReviewer(agents: readonly TeamAgent[], authorId: string): TeamAgent | undefined {
  const others = agents.filter(({ id }) => id !== authorId);
  return others.find(({ role }) => /qa|review|test/i.test(role.name)) ?? others[0];
}

/** Un bloc de code autour du JSON est accepté. */
export function parseJsonObject(raw: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
    return isRecord(value) ? value : undefined;
  } catch { return undefined; }
}

const statuses = ["todo", "answered", "met", "partial", "unmet", "blocked", "not-applicable"];
export function parseReports(value: unknown): ItemReport[] {
  return list(value).flatMap((item) => isRecord(item) && typeof item.id === "string" && statuses.includes(String(item.status))
    ? [{ id: item.id, status: item.status as ItemStatus, evidence: text(item.evidence, 1_000), ...(text(item.manualCheck, 600) ? { manualCheck: text(item.manualCheck, 600) } : {}) }] : []);
}

/** Les options peuvent porter leur conséquence. Le libellé seul est renvoyé au serveur avec la réponse. */
export function parseTeamQuestion(value: unknown): Omit<DialogueQuestion, "id"> | undefined {
  if (!isRecord(value)) return;
  const options = list(value.options).map((option) => isRecord(option)
    ? { label: text(option.label, 160), consequence: text(option.consequence, 300) } : { label: text(option, 160), consequence: "" })
    .filter(({ label }, index, all) => label && all.findIndex((other) => other.label === label) === index);
  const question = validQuestion({ ...value, options: options.map(({ label }) => label) });
  if (!question) return;
  return {
    ...question,
    ...(text(value.context, 800) ? { context: text(value.context, 800) } : {}),
    ...(options.some(({ consequence }) => consequence) ? { consequences: options.map(({ consequence }) => consequence) } : {}),
  };
}

export const investigationText = "Localise dans le code la cause du comportement signalé. Explore le projet, lis les passages concernés et suis les données jusqu’à l’origine du défaut. Cite chaque passage utile sous la forme chemin:ligne, explique la cause et indique la correction minimale. Les passages que tu lis sont transmis à l’agent qui corrige.";
export const reproductionText = "Écris le test automatisé qui reproduit le comportement signalé. Ne corrige rien.";

/** Un bug suit toujours le même parcours : cause, test qui échoue, correction, contrôle. Un seul agent peut tout faire. */
function completeBugfix(items: TeamItem[], missions: TeamMission[], agents: readonly TeamAgent[], coordinatorId: string, newId: () => string) {
  const actions = new Set(items.filter((item) => isAction(item) && !item.requestedAgentId).map(({ id }) => id));
  if (!missions.some(({ kind }) => kind === "analysis")) {
    missions.unshift({ id: newId(), agentId: coordinatorId, title: "Localiser la cause", mission: investigationText, kind: "analysis", items: [], dependsOn: [] });
  }
  const investigations = missions.filter(({ kind }) => kind === "analysis");
  // Comprendre le bug ne le corrige pas : seule l'écriture rend compte du résultat.
  for (const mission of investigations) mission.items = mission.items.filter((id) => !actions.has(id));
  const writes = missions.filter(({ kind }) => kind === "write");
  for (const id of actions) if (!writes.some(({ items: held }) => held.includes(id))) writes[0].items.push(id);
  const reproduce: TeamMission = { id: newId(), agentId: writes[0].agentId, title: "Reproduire le bug par un test", mission: reproductionText, kind: "reproduce", items: [],
    dependsOn: investigations.map(({ id }) => id) };
  missions.splice(missions.indexOf(writes[0]), 0, reproduce);
  for (const write of writes) write.dependsOn.push(...reproduce.dependsOn, reproduce.id);
  const reviews = missions.filter(({ kind }) => kind === "review");
  if (!reviews.length) {
    const reviewer = chooseReviewer(agents, writes[0].agentId) ?? agents[0];
    missions.push({ id: newId(), agentId: reviewer.id, title: "Contrôler la correction", kind: "review", items: [...actions], dependsOn: writes.map(({ id }) => id),
      mission: "Contrôle que la correction traite la cause, sans effet indésirable, à partir du diff et des exécutions du test avant et après." });
  } else for (const review of reviews) review.dependsOn.push(...writes.map(({ id }) => id));
}

/**
 * Transforme la réponse de l'agent qui analyse en plan exécutable. Les règles qui comptent sont appliquées ici, pas
 * laissées au modèle : aucune question oubliée, attribution explicite respectée, élément obligatoire toujours confié.
 */
export function normalizePlan(raw: string, message: string, agents: readonly TeamAgent[], coordinatorId: string): TeamPlan {
  const value = parseJsonObject(raw);
  const warnings: string[] = [];
  const known = (id: unknown): id is string => typeof id === "string" && agents.some((agent) => agent.id === id);
  const items: TeamItem[] = [];
  const referenced = new Set<number>();
  for (const item of list(value?.items).slice(0, maxItems)) {
    if (!isRecord(item)) continue;
    const content = text(item.text, 600);
    if (!content) continue;
    const id = text(item.id, 20);
    const type = itemTypes.find((candidate) => candidate === item.type) ?? "feature";
    items.push({
      id: id && !items.some((other) => other.id === id) ? id : `E${items.length + 1}bis`, type, text: content,
      // Une préférence reste facultative. Le reste est obligatoire, sauf avis contraire explicite.
      required: type !== "preference" && item.required !== false, status: "todo",
      ...(known(item.requestedAgentId) ? { requestedAgentId: item.requestedAgentId } : {}),
    });
    for (const index of list(item.questionRefs)) if (typeof index === "number") referenced.add(index);
  }
  if (!items.length) {
    if (!text(value?.answer, 1)) warnings.push("plan-unusable");
    items.push({ id: "E1", type: "objective", text: message.slice(0, 600), required: true, status: "todo" });
  } else {
    for (const [index, question] of explicitQuestions(message).entries()) {
      if (!referenced.has(index + 1)) items.push({ id: `Q${index + 1}`, type: "question", text: question, required: true, status: "todo" });
    }
  }
  const byId = new Map(items.map((item) => [item.id, item]));

  const missions: TeamMission[] = [];
  for (const item of list(value?.missions).slice(0, maxMissions)) {
    if (!isRecord(item)) continue;
    const mission = text(item.mission, 4_000) || text(item.title, 120);
    if (!mission) continue;
    const id = text(item.id, 20);
    if (!known(item.agentId)) warnings.push("unknown-agent");
    missions.push({
      id: id && !missions.some((other) => other.id === id) ? id : `M${missions.length + 1}bis`,
      agentId: known(item.agentId) ? item.agentId : coordinatorId,
      title: text(item.title, 120) || mission.slice(0, 80), mission,
      kind: item.kind === "write" || item.kind === "review" ? item.kind : "analysis",
      items: [...new Set(strings(item.items))].filter((itemId) => byId.has(itemId)),
      dependsOn: strings(item.dependsOn),
      ...(typeof item.condition === "string" && byId.get(item.condition)?.type === "condition" ? { condition: item.condition } : {}),
    });
  }
  const answer = text(value?.answer, 60_000) || undefined;
  if (!missions.length && !answer) {
    missions.push({ id: "M1", agentId: coordinatorId, title: "Traiter la demande", mission: "Traite l’intégralité de la demande de l’utilisateur.",
      kind: "analysis", items: items.map(({ id }) => id), dependsOn: [] });
  }

  const newId = () => { let index = missions.length + 1; while (missions.some(({ id }) => id === `M${index}`)) index++; return `M${index}`; };
  const holders = (itemId: string) => missions.filter((mission) => mission.items.includes(itemId));
  // Un agent nommé par l'utilisateur traite lui-même ce qui lui est demandé.
  for (const { id, text: content, requestedAgentId } of items) {
    if (!requestedAgentId || holders(id).some(({ agentId }) => agentId === requestedAgentId)) continue;
    const holder = holders(id)[0];
    if (!holder && requestedAgentId === coordinatorId && answer) continue;
    if (holder && holder.items.every((itemId) => byId.get(itemId)!.requestedAgentId === requestedAgentId)) {
      holder.agentId = requestedAgentId;
      continue;
    }
    if (holder) holder.items = holder.items.filter((itemId) => itemId !== id);
    missions.push({ id: newId(), agentId: requestedAgentId, title: content.slice(0, 120), mission: content, kind: holder?.kind ?? "analysis",
      items: [id], dependsOn: [], ...(holder?.condition ? { condition: holder.condition } : {}) });
  }

  const declared = requestKinds.find((kind) => kind === value?.requestKind);
  const needsWrite = declared === "build" || declared === "mixed" || declared === "bugfix" || missions.some(({ kind }) => kind === "write") || requestsBuild(message);
  if (needsWrite && !missions.some(({ kind }) => kind === "write")) {
    // Une réalisation ne doit pas finir en simple texte parce que l'analyse a oublié la mission d'écriture.
    const actions = items.filter(isAction).map(({ id }) => id);
    const builds = missions.findLast(({ kind, items: held }) => kind === "analysis" && held.some((id) => actions.includes(id)));
    if (builds) builds.kind = "write";
    else {
      const id = newId();
      for (const mission of missions) if (mission.kind === "review") mission.dependsOn.push(id);
      missions.push({ id, agentId: chooseBuilder(agents)!.id, title: "Réaliser la demande", mission: `Réalise dans les fichiers ce que l’utilisateur demande : ${message}`.slice(0, 4_000),
      kind: "write", items: actions, dependsOn: missions.filter(({ kind }) => kind === "analysis").map(({ id }) => id) });
    }
  }
  if (declared === "bugfix") completeBugfix(items, missions, agents, coordinatorId, newId);
  // Sans fichier produit, l'analyse ne peut pas déclarer une réalisation satisfaite.
  const reports = parseReports(value?.itemReports)
    .filter(({ id }) => [undefined, coordinatorId].includes(byId.get(id)?.requestedAgentId) && !(needsWrite && byId.has(id) && isAction(byId.get(id)!)));
  const reported = new Set(reports.filter(({ status }) => status !== "todo").map(({ id }) => id));
  // Une condition doit être évaluée avant les missions qui en dépendent.
  for (const mission of [...missions]) {
    const { condition } = mission;
    if (!condition || reported.has(condition)) continue;
    let judge = missions.find((other) => other.condition !== condition && other.items.includes(condition));
    if (!judge) {
      const item = byId.get(condition)!;
      judge = { id: newId(), agentId: item.requestedAgentId ?? coordinatorId, title: `Vérifier la condition : ${item.text}`.slice(0, 120),
        mission: `Détermine si cette condition est remplie, preuves à l’appui : ${item.text}`, kind: "analysis", items: [condition], dependsOn: [] };
      missions.unshift(judge);
    }
    mission.dependsOn.push(judge.id);
  }
  const uncovered = items.filter((item) => !isShared(item) && !reported.has(item.id) && !holders(item.id).length);
  if (missions.length) {
    const target = missions.find(({ condition, kind }) => !condition && kind !== "review" && kind !== "reproduce") ?? missions[0];
    for (const { id } of uncovered) target.items.push(id);
  }
  for (const mission of missions) {
    mission.dependsOn = [...new Set(mission.dependsOn)].filter((id) => id !== mission.id && missions.some((other) => other.id === id));
  }

  const missionIds = missions.map(({ id }) => id);
  const questions: TeamQuestion[] = [];
  for (const conflict of list(value?.conflicts)) {
    if (!isRecord(conflict)) continue;
    const ids = [...new Set(strings(conflict.items))].filter((id) => byId.has(id)).slice(0, 6);
    const description = text(conflict.text, 800);
    if (!description || ids.length < 2) continue;
    const options = ids.map((id) => `${id} · ${byId.get(id)!.text}`.slice(0, 160));
    const touched = missions.filter((mission) => mission.items.some((id) => ids.includes(id))).map(({ id }) => id);
    questions.push({
      text: "Ces exigences sont incompatibles. Laquelle doit l’emporter ?", context: description, kind: "single", options,
      consequences: ids.map((id) => `Ne sera pas appliqué : ${ids.filter((other) => other !== id).map((other) => byId.get(other)!.text).join(" ; ")}`.slice(0, 300)),
      allowOther: true, conflict: ids, blocks: touched.length ? touched : missionIds,
    });
  }
  for (const item of list(value?.questions)) {
    const question = parseTeamQuestion(item);
    if (!question || !isRecord(item)) continue;
    const blocks = strings(item.blocks).filter((id) => missionIds.includes(id));
    questions.push({ ...question, blocks: blocks.length ? blocks : missionIds });
  }
  return { items, missions, questions: questions.slice(0, maxQuestions), answer, needsWrite, reports,
    requestKind: !needsWrite ? declared ?? "information" : declared === "bugfix" ? "bugfix" : declared === "mixed" || items.some(({ type }) => type === "question" || type === "explanation") ? "mixed" : "build", warnings: [...new Set(warnings)] };
}

/** État d'une exécution inachevée, conservé par la session ou, à défaut, par le navigateur. */
export interface TeamResume { requestKind: RequestKind; items: TeamItem[]; changedFiles: string[]; decisions: { question: string; answer: string }[]; /** Copie de travail à poursuivre. */ proposalId?: string }

const resumable = ["answered", "met", "not-applicable"];
export function parseResume(value: unknown, agents: readonly TeamAgent[]): TeamResume | undefined {
  if (!isRecord(value) || !Array.isArray(value.items) || !value.items.length || value.items.length > maxItems + 20) return;
  const known = (id: unknown) => typeof id === "string" && agents.some((agent) => agent.id === id) ? id : undefined;
  const items: TeamItem[] = [];
  for (const item of value.items as unknown[]) {
    if (!isRecord(item)) return;
    const id = text(item.id, 20);
    const type = itemTypes.find((candidate) => candidate === item.type);
    const content = text(item.text, 600);
    if (!id || !type || !content || items.some((other) => other.id === id)) return;
    // Un contrôle qui revient à l'utilisateur n'est pas un travail à refaire.
    const manualCheck = item.status === "partial" ? text(item.manualCheck, 600) : "";
    const done = resumable.includes(String(item.status)) || Boolean(manualCheck);
    const agentId = known(item.agentId);
    const requestedAgentId = known(item.requestedAgentId);
    items.push({ id, type, text: content, required: item.required !== false, status: done ? item.status as ItemStatus : "todo",
      evidence: text(item.evidence, 1_000) || undefined, note: done ? undefined : text(item.note, 600) || undefined,
      ...(manualCheck ? { manualCheck } : {}), ...(done && item.verified === true ? { verified: true } : {}), ...(agentId ? { agentId } : {}), ...(requestedAgentId ? { requestedAgentId } : {}) });
  }
  // Des chemins relatifs, sans remontée : ils désignent le produit dans le dossier de travail.
  const changedFiles = strings(value.changedFiles).slice(0, 500);
  if (changedFiles.some((path) => !path || path.length > 500 || /^([\\/]|[a-z]:)|(^|[\\/])\.\.([\\/]|$)|\0/i.test(path))) return;
  const requestKind = requestKinds.find((kind) => kind === value.requestKind);
  if (!requestKind) return;
  const decisions = list(value.decisions).slice(0, 10).flatMap((item) => isRecord(item) ? [{ question: text(item.question, 1_200), answer: text(item.answer, 1_200) }] : []);
  if (value.proposalId !== undefined && (typeof value.proposalId !== "string" || !/^[\w-]{1,80}$/.test(value.proposalId))) return;
  return { requestKind, items, changedFiles, decisions, ...(typeof value.proposalId === "string" ? { proposalId: value.proposalId } : {}) };
}

/** Reprise sans nouvelle analyse : ce qui manque est confié à un agent, puis contrôlé par un autre s'il existe. */
export function resumePlan({ items, requestKind }: TeamResume, agents: readonly TeamAgent[]): TeamPlan {
  const bugfix = requestKind === "bugfix";
  const needsWrite = bugfix || requestKind === "build" || requestKind === "mixed";
  const open = items.filter(({ status }) => status === "todo").map(({ id }) => id);
  const builder = chooseBuilder(agents)!;
  const reviewer = chooseReviewer(agents, builder.id) ?? (bugfix ? builder : undefined);
  const missions: TeamMission[] = !open.length ? [] : [
    ...(bugfix ? [{ id: "M0", agentId: builder.id, title: "Reproduire le bug par un test", mission: reproductionText, kind: "reproduce" as const, items: [], dependsOn: [] }] : []),
    { id: "M1", agentId: builder.id, title: "Terminer le travail", kind: needsWrite ? "write" : "analysis", items: open, dependsOn: bugfix ? ["M0"] : [],
      mission: "Reprends un travail inachevé. Pars des fichiers présents, conserve ce qui fonctionne et termine tous les éléments de items, dont la note indique ce qui manquait. Corrige aussi les échecs de checks." },
    ...(needsWrite && reviewer ? [{ id: "M2", agentId: reviewer.id, title: "Contrôler le résultat", kind: "review" as const, items: open, dependsOn: ["M1"],
      mission: "Contrôle que chaque élément est réellement satisfait dans les fichiers et les vérifications." }] : []),
  ];
  return { items, missions, questions: [], reports: [], warnings: [], requestKind, needsWrite };
}
