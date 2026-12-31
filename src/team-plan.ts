import { modelPattern, parseRole, providers, type AgentRole } from "./agent-role.js";
import { validQuestion, type DialogueQuestion } from "./dialogue.js";
import { isRecord, type Provider } from "./errors.js";

/** Agent d'un projet, tel que configuré au lancement. Le navigateur conserve l'équipe ; rien n'est gardé ici. */
export interface TeamAgent {
  id: string;
  name: string;
  description: string;
  provider: Provider;
  /** Une chaîne vide laisse la CLI choisir son modèle. */
  model: string;
  role: AgentRole;
  roleDescription: string;
  /** Consignes propres à cet agent dans ce projet. */
  instructions: string;
}

export const teamLimits = { agents: 20, name: 60, description: 300, instructions: 4_000 };

const itemTypes = ["objective", "question", "feature", "quality", "constraint", "prohibition", "condition", "expectation",
  "preference", "deliverable", "acceptance", "explanation", "decision"] as const;
export type ItemType = typeof itemTypes[number];
export type ItemStatus = "todo" | "in-progress" | "answered" | "met" | "partial" | "unmet" | "blocked" | "not-applicable";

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
  /** Constaté par un agent qui n'a pas réalisé le travail. */
  verified?: boolean;
}

export type MissionKind = "analysis" | "write" | "review";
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
export interface ItemReport { id: string; status: ItemStatus; evidence: string }
export interface TeamPlan {
  items: TeamItem[];
  missions: TeamMission[];
  questions: TeamQuestion[];
  /** Réponse directe de l'agent qui a analysé la demande. */
  answer?: string;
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

/** Renvoie undefined si une seule configuration est invalide : aucun agent n'est écarté en silence. */
export function parseTeam(value: unknown): TeamAgent[] | undefined {
  if (!Array.isArray(value) || value.length < 1 || value.length > teamLimits.agents) return;
  const agents: TeamAgent[] = [];
  for (const item of value as unknown[]) {
    if (!isRecord(item)) return;
    const { id, name, provider, model } = item;
    const role = parseRole(item.role);
    const roleDescription = isRecord(item.role) ? text(item.role.description, teamLimits.description) : "";
    if (typeof id !== "string" || !/^[\w-]{1,80}$/.test(id) || agents.some((agent) => agent.id === id) ||
        typeof name !== "string" || !name.trim() || name.length > teamLimits.name || !role ||
        (provider !== providers[0] && provider !== providers[1]) ||
        typeof model !== "string" || (model !== "" && !modelPattern.test(model)) ||
        typeof item.description !== "string" || item.description.length > teamLimits.description ||
        typeof item.instructions !== "string" || item.instructions.length > teamLimits.instructions) return;
    agents.push({ id, name: name.trim(), description: item.description.trim(), provider, model, role, roleDescription, instructions: item.instructions.trim() });
  }
  return agents;
}

export function agentLabel({ name, role }: Pick<TeamAgent, "name" | "role">): string {
  return name.toLocaleLowerCase("fr") === role.name.toLocaleLowerCase("fr") ? name : `${name} — ${role.name}`;
}

/** Questions écrites dans la demande. Elles servent à vérifier que l'analyse n'en oublie aucune. */
export function explicitQuestions(message: string): string[] {
  return message.replace(/```[\s\S]*?(```|$)/g, " ").split(/(?<=[.!?…]["»”)\]*_]*)\s+(?!["»”)\]])|\n+/)
    .map((sentence) => sentence.replace(/^\s*(?:[-*+•>]|\d+[.)])\s+/, "").trim())
    .filter((sentence) => /\p{L}.*\?["»”)\]*_\s]*$/u.test(sentence)).slice(0, 20).map((sentence) => sentence.slice(0, 600));
}

/** Éléments à respecter par toutes les missions, et pas seulement par celle qui les traite. */
export const isShared = ({ type }: Pick<TeamItem, "type">): boolean =>
  ["constraint", "prohibition", "quality", "condition", "expectation", "preference", "decision"].includes(type);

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
    ? [{ id: item.id, status: item.status as ItemStatus, evidence: text(item.evidence, 1_000) }] : []);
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

  const reports = parseReports(value?.itemReports)
    .filter(({ id }) => [undefined, coordinatorId].includes(byId.get(id)?.requestedAgentId));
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
    const target = missions.find(({ condition, kind }) => !condition && kind !== "review") ?? missions[0];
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
  return { items, missions, questions: questions.slice(0, maxQuestions), answer, needsWrite: value?.needsWrite === true || missions.some(({ kind }) => kind === "write"), reports, warnings: [...new Set(warnings)] };
}
