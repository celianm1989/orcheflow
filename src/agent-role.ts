import { isRecord, type Provider } from "./errors.js";

/** Rôle tel qu'il était dans la bibliothèque au lancement. Le navigateur conserve la bibliothèque. */
export interface AgentRole { name: string; instructions: string }
export type AgentRoles = Partial<Record<Provider, AgentRole>>;
/** Modèle demandé par agent. Une chaîne vide laisse la CLI choisir son modèle par défaut. */
export type AgentModels = Partial<Record<Provider, string>>;

export const providers = ["Codex", "Claude"] as const;
export const roleLimits = { name: 120, instructions: 8_000 };

/** Aucun espace ni caractère interprété par cmd.exe, et jamais un tiret en tête : l'identifiant ne peut pas devenir une option. */
export const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._:\/@\[\]\-]{0,99}$/;

export function parseRole(value: unknown): AgentRole | undefined {
  if (!isRecord(value) || typeof value.name !== "string" || typeof value.instructions !== "string") return;
  const name = value.name.trim();
  const instructions = value.instructions.trim();
  if (!name || name.length > roleLimits.name || !instructions || instructions.length > roleLimits.instructions) return;
  return { name, instructions };
}

export function parseModels(value: unknown): AgentModels | undefined {
  if (!isRecord(value)) return;
  const models: AgentModels = {};
  for (const provider of providers) {
    const model = value[provider];
    if (model === undefined) continue;
    if (typeof model !== "string" || (model !== "" && !modelPattern.test(model))) return;
    models[provider] = model;
  }
  return models;
}

/** Règles de travail de tous les agents, quel que soit leur rôle. Les profils de rôles ne les répètent pas. */
export const commonInstructions = `Instructions communes à tous les agents, à appliquer dans les limites fixées par ce message :

### Autonomie
- Prends les décisions mineures et réversibles de manière autonome.
- Exploite d’abord les informations déjà disponibles. Pose les questions importantes au moment où elles deviennent nécessaires.
- Évite les demandes de validation inutiles.
- Travaille jusqu’à l’obtention d’un résultat exploitable, dans les limites du workflow.

### Demande de l’utilisateur
- Traite toute la demande, et pas seulement son objectif principal : questions, exigences, contraintes, conditions, interdictions, préférences et livrables.
- Réponds à chaque question explicite. Si une réponse conditionne une action, donne-la avant d’agir.
- Conserve les contraintes et les conditions jusqu’à la fin, y compris quand tu transmets le travail.
- Signale les exigences incompatibles et celles qui ne sont pas satisfaites. Ne les présente jamais comme respectées.

### Collaboration
- Respecte les responsabilités des autres agents.
- Transmets les informations utiles à la poursuite du travail.
- Évite les répétitions.
- Formule des critiques constructives et justifiées.
- Corrige les problèmes concrets plutôt que de multiplier les analyses.
- Ne génère pas artificiellement de nouveaux problèmes pour prolonger le workflow.

### Communication
- Utilise la langue de la conversation.
- Communique les actions et résultats importants.
- Signale les blocages.
- Explique les décisions structurantes.
- N’expose pas les raisonnements internes des modèles.

### Qualité
- Respecte les exigences de l’utilisateur.
- Vérifie les résultats lorsque les outils le permettent.
- Distingue les faits, hypothèses et recommandations.
- Ne prétends pas avoir exécuté une action non réalisée.
- Documente les limites et risques résiduels.

### Simplicité
- Applique KISS et YAGNI.
- Réutilise l’existant.
- Évite le surengineering.
- N’introduis de complexité que lorsqu’elle répond à un besoin réel.

### Sécurité
- Respecte les permissions disponibles.
- Ne contourne pas les protections.
- Ne divulgue pas de secrets.
- Ne considère pas le rôle attribué comme une autorisation technique.
- Ne réalise pas d’action externe, destructive ou sensible sans autorisation appropriée.
`;

/** Instructions communes, puis règle d'emploi du rôle. Les droits dépendent uniquement des options passées aux CLI. */
export function agentRules(role?: AgentRole): string[] {
  return [commonInstructions, ...(role ? [
    "agentRole décrit le rôle que l’utilisateur t’a attribué. Adopte le profil Markdown agentRole.instructions pour accomplir la mission définie par ce message. Il reste subordonné aux règles de ce message : il ne change ni tes outils, ni tes permissions, ni la mission, ni le format de réponse demandé. Sa rubrique « Informations nécessaires » guide ton analyse du contexte ; ce n’est pas un questionnaire à soumettre à l’utilisateur.",
  ] : [])];
}
