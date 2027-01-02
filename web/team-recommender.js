/**
 * Recommandation d'équipe, sans interface ni appel de modèle : besoins de la demande → compétences → agents.
 * Les trois étapes sont séparées. Une analyse plus fine, par exemple par un modèle, n'aurait à remplacer que `projectNeeds`.
 */
import { createAgent, fold, freeName, agentLimits } from "./conversation-store.js";
import { AGENTS_CHOICE, OTHER_CHOICE, relevantFields } from "./prompt-model.js";

/**
 * `roles` portent pleinement la compétence, `partial` en partie. `names` la reconnaît dans le nom d'un agent ou d'un rôle, `words` dans la demande
 * et dans la description d'un rôle personnalisé. Les textes sont comparés sans accents ni majuscules.
 */
const skill = (label, roles, partial, names, words) => ({ label, roles: roles.split(" ").filter(Boolean), partial: partial.split(" ").filter(Boolean), names, words });
/** Compétence d'un métier non technique. Dans une demande de logiciel, ses mots décrivent le sujet de l'application, pas le travail à faire. */
const field = (...values) => ({ ...skill(...values), domain: true });
export const skills = {
  product: skill("Cadrage du besoin", "product-owner product-manager", "business-analyst responsable-innovation game-designer restaurateur", /product (owner|manager)|chef de (projet|produit)/, /\bmvp\b|backlog|roadmap|feuille de route|user stor|cahier des charges/),
  business: skill("Analyse métier", "business-analyst", "product-owner commercial account-manager customer-success-manager responsable-boutique", /(business|process|functional) analyst|analyste (metier|fonctionnel)/, /processus|regles? (de gestion|metier)|\berp\b|\bcrm\b/),
  architecture: skill("Architecture logicielle", "architecte-logiciel tech-lead", "", /(software|solution|technical|modernization) architect|architecte (logiciel|technique)|tech(nical)? lead/, /architecture|microservices?|montee en charge|haute disponibilite|scalab/),
  frontend: skill("Développement de l’interface", "developpeur-frontend developpeur-full-stack", "", /front-?end|full.?stack|software engineer|web developer/, /front-?end|\breact\b(?! native)|next\.?js|vue\.?js|angular|svelte|\bcss\b|(interface|site|application|page)s? web/),
  backend: skill("Développement du serveur et des données", "developpeur-backend developpeur-full-stack", "", /back-?end|full.?stack|software engineer/, /back-?end|node\.?js|\bpython\b|\.net\b|\bjava\b|\bphp\b|\bapi\b|base de donnees|postgres|sqlite|mysql|mongodb/),
  mobile: skill("Développement mobile", "", "developpeur-frontend developpeur-full-stack", /mobile|\bios\b|android|flutter/, /application mobile|\bios\b|android|flutter|react native|swift|kotlin|play store|app store/),
  design: skill("Design et expérience utilisateur", "ux-designer ui-designer", "directeur-artistique graphiste", /\bu[xi]\b|(interface|product|experience) designer/, /\bu[xi]\b|maquette|wireframe|ergonom|parcours utilisateur|accessibilite|responsive|design/),
  branding: skill("Direction artistique", "directeur-artistique graphiste", "ui-designer strategiste-creatif chercheur-visuel illustrateur photographe videaste styliste architecte-interieur brand-manager", /(art|creative) director|visual designer|graphi(ste|c)/, /identite visuelle|\blogo\b|charte graphique|direction artistique|illustration/),
  aiArchitecture: skill("Architecture IA", "ai-architect", "ai-engineer", /\bai architect|architecte ia/, /\brag\b|embedding|base vectorielle|fine-?tuning|recherche dans des documents/),
  aiEngineering: skill("Développement IA", "ai-engineer", "ai-architect", /\b(ai|ia) (engineer|developer)|ingenieur ia/, /\bia\b|intelligence artificielle|\bllm\b|chatbot|assistant conversationnel|machine learning|modeles? de langage/),
  agents: skill("Conception d’agents IA", "", "ai-engineer ai-architect", /\bagent (architect|developer|designer)|multi-?agents?/, /agents? (ia|autonomes?)|multi-?agents?|\bmcp\b/),
  prompts: skill("Rédaction de prompts", "prompt-engineer", "ai-engineer", /prompt/, /\bprompts?\b/),
  aiEvaluation: skill("Évaluation de l’IA", "ai-evaluator", "", /evaluation engineer|evaluator|evaluateur/, /hallucination|evaluation (de l'ia|des reponses|du modele)|jeu d'evaluation/),
  automation: skill("Automatisation de processus", "", "ai-engineer developpeur-full-stack developpeur-backend", /(?<!test )(?<!qa )automation (architect|developer|engineer)|automatisation/, /automatis(er|ation)|\bscripts?\b|\bn8n\b|zapier|power automate/),
  data: skill("Analyse de données", "statisticien", "business-analyst ai-engineer", /\bdata\b|donnees|statisti/, /analyse (de|des) donnees|tableaux? de bord|statisti|dashboard|\bcsv\b|power bi/),
  research: skill("Recherche et synthèse", "analyste-recherche documentaliste sociologue psychosociologue", "business-analyst product-manager tech-lead journaliste statisticien chercheur-visuel responsable-innovation", /research|recherche|veille/, /etat de l'art|comparatif|benchmark|etude de marche|\bveille\b/),
  testing: skill("Tests et validation", "qa-engineer qa-automation-engineer", "", /\bqa\b|quality engineer|testeur|regression engineer/, /\btests?\b|non-regression|qualite logicielle/),
  testAutomation: skill("Automatisation des tests", "qa-automation-engineer", "qa-engineer developpeur-full-stack", /(test|qa) automation/, /tests? (automatises?|unitaires?|d'integration|end-to-end|e2e)|playwright|cypress|\bjest\b|vitest|pytest|integration continue/),
  review: skill("Relecture du code", "code-reviewer", "tech-lead", /code reviewer|relecteur de code/, /relecture (de|du) code|revue de code|maintenab|refactor|dette technique|qualite du code/),
  security: skill("Sécurité", "security-engineer", "code-reviewer", /security|securite/, /securi(te|se)|authentification|\brgpd\b|donnees (personnelles|sensibles|de sante)|chiffrement|owasp|(?<!clauses? de )confidentialite|mots? de passe|paiement/),
  documentation: skill("Documentation", "technical-writer", "", /technical writer|documentation|redacteur technique/, /documentation|\breadme\b|guide (utilisateur|d'installation)|manuel|mode d'emploi/),
  release: skill("Livraison et mise en service", "release-manager", "developpeur-full-stack", /release|devops/, /deploiement|deployer|mise en (production|ligne|service)|hebergement|installation et de lancement|notes de version|docker/),
  writing: skill("Rédaction éditoriale", "redacteur-contenu redacteur-linkedin copywriter", "technical-writer community-manager journaliste scenariste responsable-communication redacteur-pedagogique", /copywriter|redact(eur|rice)(?! technique)|content (writer|strategist)/, /linkedin|\barticles?\b|newsletter|\bblog\b/),
  proofreading: skill("Relecture du document", "relecteur-documents", "technical-writer evaluateur-pedagogique", /proofread|editorial reviewer|correct(eur|rice)/, /orthographe|relecture(?! (de|du) code)/),
  pedagogy: skill("Conception pédagogique", "ingenieur-pedagogique concepteur-e-learning", "enseignant evaluateur-pedagogique coach-professionnel", /learning experience|instructional|pedagogi/, /\bformation\b|pedagog|apprenants?|\batelier\b/),
  teaching: skill("Contenu et exercices", "enseignant redacteur-pedagogique evaluateur-pedagogique", "ingenieur-pedagogique dieteticien", /instructor|teacher|enseignant|formateur/, /\bexercices?\b|\bquiz\b/),
  expertise: skill("Expertise du sujet", "expert-metier", "enseignant analyste-juridique analyste-financier specialiste-prevention-sante dieteticien educateur-specialise travailleur-social coordinateur-soins restaurateur agent-immobilier architecte-batiment consultant-environnemental responsable-rh", /subject matter|expert (metier|du sujet)|domain expert/, /(?!)/),
  marketing: field("Marketing", "stratege-marketing growth-marketer", "product-manager community-manager consultant-seo responsable-communication brand-manager business-developer responsable-e-commerce", /marketing|marketeur/, /marketing|\bseo\b|acquisition (de )?clients?|strategie de contenu/),
  strategy: field("Stratégie d’entreprise", "stratege-entreprise", "product-manager business-developer responsable-innovation", /business strateg|stratege d'entreprise|corporate strateg/, /business ?plan|modele economique|strategie (d'entreprise|commerciale)/),
  finance: field("Analyse financière", "analyste-financier", "stratege-entreprise comptable auditeur responsable-achats", /financ|comptab|controleur de gestion/, /analyse (financiere|budgetaire)|previsions? financieres?|tresorerie|comptab/),
  recruitment: field("Recrutement", "specialiste-recrutement", "responsable-rh", /recruteur|recruiter|talent acquisition|recrutement/, /recrut|offre d'emploi|entretien d'embauche|fiche de poste/),
  legal: field("Analyse juridique", "analyste-juridique", "responsable-conformite dpo responsable-risques", /juri(ste|dique)|\blegal\b|avocat|compliance|conformite|\bdpo\b/, /juridi|\bcontrats?\b|reglementa|conformite|clauses?\b/),
  events: field("Organisation d’événements", "organisateur-evenements travel-planner", "programmateur-culturel", /\bevents?\b|evenement|wedding/, /evenement|mariage|seminaire|festival/),
  planning: field("Planification de projet", "chef-de-projet", "product-owner organisateur-evenements travel-planner responsable-qvct community-manager", /project manager|chef de projet|\bpmo\b/, /\bplanning\b|retroplanning|gestion de projet|plan d'action/),
  process: field("Organisation et procédures", "consultant-organisation", "business-analyst responsable-rh responsable-qvct responsable-service-client gestionnaire-administratif responsable-logistique responsable-qualite responsable-production responsable-maintenance gestionnaire-immobilier", /operations|organisation/, /\bprocedures?\b|processus internes?|optimisation des (flux|processus)/),
};
export const skillIds = Object.keys(skills);
const knownRoles = new Set(Object.values(skills).flatMap(({ roles, partial }) => [...roles, ...partial]));
const building = ["frontend", "backend", "mobile", "aiEngineering", "agents", "automation"];

const plain = (text) => fold(text).replace(/’/g, "'");
/** « sans paiement » ou « pas de base de données » écartent une compétence au lieu de la demander. La longueur du texte est gardée. */
const ignoreNegations = (text) => text.replace(/\b(?:sans|aucune?|ni|pas (?:de |d'|besoin )|hors)\s*[^\s,.;:()]+(?: (?:de|du|des|d'|en|a)\s?[^\s,.;:()]+)?/g, (part) => " ".repeat(part.length));
const declined = (value) => /^(aucune?|non|rien|sans)\b/.test(plain(value));

/** Mot de la demande qui a fait retenir la compétence, tel qu'il a été écrit. */
function foundWord(text, pattern) {
  const original = String(text).normalize("NFC").replace(/\s+/g, " ").trim();
  const searched = ignoreNegations(plain(original));
  const match = pattern.exec(searched);
  if (!match) return undefined;
  const end = match.index + match[0].length + (/^[\p{L}\d]*/u.exec(searched.slice(match.index + match[0].length))[0].length);
  return (searched.length === original.length ? original : searched).slice(match.index, end);
}

/** Réponses utiles à l'analyse. Une valeur laissée par défaut pèse moins qu'une réponse choisie. */
function answerEntries({ template, values }) {
  return relevantFields(template, values).filter(({ hint }) => hint !== false).flatMap((field) => {
    const value = values[field.id];
    if (value === undefined || value === AGENTS_CHOICE || value === OTHER_CHOICE || value === false || value === "") return [];
    const initial = JSON.stringify(value) === JSON.stringify(field.default);
    return [value].flat().filter((item) => item === true || String(item).trim()).map((item) => ({ field, text: item === true ? field.label : String(item), initial }));
  });
}

/** Type de projet reconnu dans une demande libre : le premier nommé, car la suite décrit souvent le sujet. */
export function detectTemplate(templates, text) {
  const searched = ignoreNegations(plain(text));
  let best;
  for (const template of templates) {
    if (!template.detect) continue;
    const index = searched.search(new RegExp(template.detect));
    if (index >= 0 && index < (best?.index ?? Infinity)) best = { template, index };
  }
  return best?.template;
}

function complexityOf(entries, needs) {
  const text = entries.map((entry) => entry.text).join(" ");
  const items = entries.filter(({ field, initial }) => field?.type === "list" && !initial).length;
  const points = (items >= 4) + (items >= 9) + (text.length > 900) + (text.length > 2_500) + (Object.keys(needs).length >= 9) +
    /temps reel|multi-?(utilisateurs|locataires|tenant)|montee en charge|microservices|haute disponibilite|synchronis/.test(ignoreNegations(plain(text)));
  return points >= 4 ? "élevée" : points >= 2 ? "moyenne" : "simple";
}

/**
 * Compétences utiles à la demande. `template` et `values` viennent du formulaire ; `text` du mode libre ou d'un prompt modifié à la main.
 * Poids : 3 indispensable, 2 utile, 1 secondaire. Chaque besoin garde ses raisons.
 */
export function projectNeeds({ template, values, text = "", templates = [] }) {
  const detected = template ? undefined : detectTemplate(templates, text);
  const type = template ?? detected;
  const entries = [...(template ? answerEntries({ template, values }) : []), ...(text.trim() ? [{ text }] : [])];
  const needs = {};
  const add = (id, weight, reason) => {
    const need = needs[id] ??= { id, weight: 0, reasons: [] };
    need.weight = Math.max(need.weight, weight);
    if (reason && !need.reasons.includes(reason)) need.reasons.push(reason);
  };
  // Une réponse peut changer la nature du travail, et donc les compétences du type.
  const outcome = template && relevantFields(template, values).find(({ id, needs: byAnswer }) => byAnswer?.[values[id]]);
  const typeSkills = outcome ? { ...outcome.needs[values[outcome.id]], ...Object.fromEntries(Object.entries(type.skills).filter(([id]) => skills[id]?.domain)) } : type?.skills ?? {};
  for (const [id, weight] of Object.entries(typeSkills)) if (skills[id]) add(id, weight, "type de projet");
  const mentioned = {};
  for (const entry of entries) {
    for (const id of skillIds) {
      const word = foundWord(entry.text, skills[id].words);
      if (word) { const item = mentioned[id] ??= { count: 0, words: [], weight: 1 }; item.count++; if (!item.words.includes(word)) item.words.push(word); if (!entry.initial) item.weight = 2; }
    }
    // Un choix technique compte même si sa valeur n'est pas un mot connu.
    if (skills[entry.field?.skill] && !declined(entry.text)) { const item = mentioned[entry.field.skill] ??= { count: 1, words: [], weight: 2 }; if (!item.words.length) item.words.push(/^oui$/i.test(entry.text) ? entry.field.label : entry.text); item.weight = 2; }
  }
  if (type && !type.subject) for (const id of Object.keys(mentioned)) if (skills[id].domain && !needs[id]) delete mentioned[id];
  // Un expert du sujet, déjà prévu par le type, s'adapte au sujet : aucune autre compétence n'est demandée pour lui.
  if (type?.subject && needs.expertise) {
    const topics = Object.keys(mentioned).filter((id) => !needs[id]).map((id) => { const [word] = mentioned[id].words; delete mentioned[id]; return word; });
    for (const word of topics.filter((item) => !topics.some((other) => other !== item && other.includes(item))).slice(0, 3)) add("expertise", 1, `« ${word} »`);
  }
  // Un post sur la sécurité demande d'abord un rédacteur : le sujet n'apporte qu'un expert, le plus cité.
  const subjects = type?.subject ? Object.keys(mentioned).filter((id) => !needs[id]).sort((a, b) => mentioned[b].count - mentioned[a].count) : [];
  for (const [id, { words, weight }] of Object.entries(mentioned)) {
    if (subjects.includes(id) && id !== subjects[0]) continue;
    add(id, subjects.includes(id) ? 1 : weight, words.slice(0, 3).map((word) => `« ${word.length > 40 ? `${word.slice(0, 39)}…` : word} »`).join(", "));
  }
  for (const { field, text: value } of entries) if (field?.skill && declined(value)) delete needs[field.skill];

  const complexity = complexityOf(entries, needs);
  // Un projet complexe a besoin de cadrage, d'architecture et de relecture ; une demande simple s'en passe.
  if (complexity === "élevée" && building.some((id) => needs[id])) for (const id of ["product", "architecture", "review"]) add(id, Math.min(3, (needs[id]?.weight ?? 1) + 1), "complexité du projet");
  return { needs: Object.values(needs).sort((a, b) => b.weight - a.weight), complexity, type, detected: Boolean(detected) };
}

/** Compétences d'un agent : 1 si elle est son métier, 0,5 s'il peut s'en charger en partie. */
export function agentSkills(config, agent) {
  const role = config.roles.find(({ id }) => id === agent.roleId);
  const names = plain(`${agent.name ?? ""} · ${role?.name ?? ""}`);
  // « Financial Reviewer » relit des finances : pour un métier, un rôle connu compte plus que le nom de l'agent.
  const known = knownRoles.has(role?.id);
  const custom = role && !known ? plain(`${role.description} ${agent.description ?? ""}`) : "";
  const levels = {};
  for (const [id, item] of Object.entries(skills)) {
    const level = item.roles.includes(role?.id) || (!(item.domain && known) && item.names.test(names)) ? 1 : item.partial.includes(role?.id) || (custom && item.words.test(custom)) ? 0.5 : 0;
    if (level) levels[id] = level;
  }
  return levels;
}

/** Ce qu'un groupe d'agents couvre des besoins. Un agent est utile s'il est le mieux placé pour au moins un besoin. */
export function assess(config, agents, needs) {
  const levels = new Map(agents.map((agent) => [agent, agentSkills(config, agent)]));
  const contributions = new Map(agents.map((agent) => [agent, []]));
  const total = needs.reduce((sum, { weight }) => sum + weight, 0);
  let points = 0;
  const coverage = needs.map((need) => {
    const level = Math.max(0, ...agents.map((agent) => levels.get(agent)[need.id] ?? 0));
    const who = level ? agents.filter((agent) => levels.get(agent)[need.id] === level) : [];
    for (const agent of who) contributions.get(agent).push(need.id);
    points += need.weight * level;
    return { ...need, level, agents: who };
  });
  return {
    coverage, contributions, ratio: total ? points / total : 0,
    missing: coverage.filter(({ level }) => !level), partial: coverage.filter(({ level }) => level === 0.5),
    useful: agents.filter((agent) => contributions.get(agent).length),
  };
}

/** Fournisseur d'un agent à créer : préférence réglée, sinon habitude de l'utilisateur pour ce rôle, sinon celui qui équilibre l'équipe. */
export function providerFor(config, library, agent, others) {
  const levels = agentSkills(config, agent);
  const preferred = skillIds.filter((id) => levels[id] === 1).map((id) => config.skillProviders?.[id]).find(Boolean);
  if (preferred) return preferred;
  const count = (agents, provider) => agents.filter((item) => item.provider === provider).length;
  const same = library.teams.flatMap((team) => team.agents.filter(({ roleId }) => roleId === agent.roleId));
  const lead = count(same, "Codex") - count(same, "Claude") || count(others, "Claude") - count(others, "Codex");
  return lead > 0 ? "Codex" : "Claude";
}

/**
 * Compose une équipe sans double : à chaque étape, l'agent qui couvre le plus de besoins restants.
 * Les agents existants passent avant un agent à créer depuis un rôle. Rien n'est enregistré.
 */
export function composeTeam({ config, library, needs, start = [], projectTeamIds = [] }) {
  const members = start.map((agent) => ({ ...agent }));
  const existing = library.teams.flatMap((team) => team.agents.filter((agent) => agent.active).map((agent) => ({ ...agent, team })));
  const roles = config.roles.filter((role) => !existing.some((agent) => agent.roleId === role.id));
  const candidates = [...existing, ...roles.map((role) => ({ name: role.name, roleId: role.id, fromRole: true }))].map((agent) => ({ agent, levels: agentSkills(config, agent) }));
  const reached = Object.fromEntries(needs.map(({ id }) => [id, Math.max(0, ...members.map((agent) => agentSkills(config, agent)[id] ?? 0))]));
  for (;;) {
    let best;
    for (const { agent, levels } of candidates) {
      const gain = needs.reduce((sum, { id, weight }) => sum + weight * Math.max(0, (levels[id] ?? 0) - reached[id]), 0);
      if (gain < 1 || members.some(({ id }) => id !== undefined && id === agent.id)) continue;
      const wished = needs.some(({ id }) => levels[id] === 1 && !agent.fromRole && config.skillProviders?.[id] === agent.provider);
      const others = members.filter(({ provider }) => provider !== agent.provider).length - members.filter(({ provider }) => provider === agent.provider).length;
      const unused = Object.keys(levels).filter((id) => levels[id] === 1 && !(id in reached)).length;
      const score = gain * 100 + (wished ? 12 : 0) + (projectTeamIds.includes(agent.team?.id) ? 5 : 0) + (agent.fromRole ? -10 : Math.sign(others) * 3) - unused * 4;
      if (!best || score > best.score) best = { agent, levels, score };
    }
    if (!best) break;
    const { agent, levels } = best;
    members.push({ ...agent });
    for (const id of Object.keys(reached)) reached[id] = Math.max(reached[id], levels[id] ?? 0);
  }
  // Les agents à créer en dernier, pour équilibrer avec ceux dont le fournisseur est déjà réglé.
  for (const agent of members) if (agent.fromRole) agent.provider ??= providerFor(config, library, agent, members);
  return members;
}

/**
 * Classe les équipes, de la plus adaptée à la moins adaptée. Les agents sans utilité pour la demande font baisser le résultat ;
 * à résultat proche, l'équipe déjà utilisée, associée au projet ou habituelle pour ce type de demande passe devant.
 */
export function rankTeams({ config, library, needs, projectTeamIds = [], currentTeamIds = [], usualTeamId, missionTeamId }) {
  return library.teams.flatMap((team) => {
    const agents = team.agents.filter(({ active }) => active);
    if (!agents.length) return [];
    const result = assess(config, agents, needs);
    const wished = result.useful.filter((agent) => result.contributions.get(agent).some((id) => config.skillProviders?.[id] === agent.provider)).length;
    const score = result.ratio - 0.15 * (agents.length - result.useful.length) / agents.length + 0.03 * wished / agents.length +
      (projectTeamIds.includes(team.id) ? 0.04 : 0) + (currentTeamIds.includes(team.id) ? 0.03 : 0) + (team.id === usualTeamId ? 0.03 : 0) + (missionTeamId && fitsWell(result) && [missionTeamId, ...projectTeamIds, ...currentTeamIds].includes(team.id) ? 0.35 : 0);
    return [{ team, agents, ...result, score }];
  }).sort((a, b) => b.score - a.score || a.agents.length - b.agents.length || a.team.name.localeCompare(b.team.name, "fr"));
}

/** Une équipe convient si elle couvre l'essentiel et qu'aucune compétence indispensable ne manque. */
export const fitsWell = ({ ratio, missing }) => ratio >= 0.7 && !missing.some(({ weight }) => weight >= 3);

/** Équipe spécialisée dans la mission choisie, ou dans le sujet nommé par une demande libre. Elle ne passe devant que si elle couvre l'essentiel, et jamais devant une équipe du projet qui convient mieux. */
function missionTeam(type, { text = "" }) {
  return type?.missionTeam ?? type?.specialties?.find(({ words }) => new RegExp(words).test(ignoreNegations(plain(text))))?.team;
}

/** `kind` : `team` (équipe existante), `custom` (composition proposée, non enregistrée) ou `none` si la demande ne dit encore rien d'exploitable. */
export function recommendTeam({ config, library, request, projectTeamIds = [], currentTeamIds = [] }) {
  const analysis = projectNeeds(request);
  const { needs } = analysis;
  if (!needs.length) return { ...analysis, kind: "none", ranking: [] };
  const specialist = missionTeam(analysis.type, request);
  const ranking = rankTeams({ config, library, needs, projectTeamIds, currentTeamIds, usualTeamId: analysis.type?.team, missionTeamId: specialist });
  const [best] = ranking;
  if (best && fitsWell(best)) {
    // Dans l'équipe spécialisée, chaque agent connaît cette mission : aucun n'est décoché d'office.
    if (specialist && best.team.id === specialist) best.useful = best.agents;
    return { ...analysis, kind: "team", best, ranking, specialist };
  }
  const members = composeTeam({ config, library, needs, projectTeamIds });
  const custom = assess(config, members, needs);
  if (members.length && custom.ratio > (best?.ratio ?? 0) + 0.1) return { ...analysis, kind: "custom", members, custom, best, ranking };
  return best?.ratio ? { ...analysis, kind: "team", best, ranking } : { ...analysis, kind: "none", ranking };
}

/** Agents d'une nouvelle équipe : copies indépendantes des agents choisis, et agents créés depuis un rôle. Les équipes d'origine ne changent pas. */
export function teamAgents(config, members, now, newId) {
  const team = { agents: [] };
  for (const { team: _team, fromRole, id: _id, createdAt: _created, updatedAt: _updated, color: _color, ...values } of members) {
    const taken = team.agents.some(({ name }) => fold(name) === fold(values.name));
    const name = taken ? freeName(team.agents, values.name, agentLimits.name, (index) => ` (${index + 1})`) : values.name;
    team.agents.push(createAgent(team, { ...values, name, active: true, ...(fromRole ? { model: config.defaults.models[values.provider] ?? "" } : {}) }, now, newId()));
  }
  return team.agents;
}
