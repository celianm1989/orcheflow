/**
 * Domaines, métiers et missions du mode guidé. Une mission n'a pas son propre formulaire : elle ouvre l'un des modèles génériques,
 * dont elle précise le nom, les valeurs de départ et les règles. Ajouter un métier ne demande donc qu'une ligne ici.
 */
import { fold } from "./conversation-store.js";

/** `missions` : identifiant de modèle → noms de missions. Un nom `true` reprend celui du modèle. `team` : équipe spécialisée dans les missions nommées, ou une par modèle. */
const job = (name, missions, team) => ({
  name, missions: Object.entries(missions).flatMap(([templateId, names]) => [names].flat().map((item) => {
    const specialist = typeof team === "object" ? team[templateId] : team;
    return { templateId, ...(item === true ? {} : { name: item, ...(specialist ? { team: specialist } : {}) }) };
  })),
});

/** `rules` s'ajoutent aux contraintes de chaque demande du domaine ; `skills` aux compétences recherchées. */
export const domains = [
  { id: "marketing", name: "Marketing et communication", icon: "📣", professions: [
    job("Responsable marketing", { marketing: ["Stratégie marketing", "Lancement de produit"], research: "Étude de marché" }, { research: "market-research" }),
    job("Community Manager", { "linkedin-post": true, content: "Publication sociale", marketing: "Calendrier éditorial" }, "social-media"),
    job("Content Manager", { marketing: "Stratégie de contenu", content: "Rédaction d’article" }),
    job("Copywriter", { content: ["Page de vente", "Texte publicitaire"] }),
    job("Consultant SEO", { marketing: ["Audit SEO", "Stratégie de référencement"] }),
    job("Responsable communication", { marketing: "Plan de communication", content: "Communiqué de presse" }),
    job("Brand Manager", { artistic: "Identité de marque", marketing: "Positionnement" }),
    job("Growth Marketer", { marketing: ["Stratégie d’acquisition", "Plan d’expérimentation"] }),
    job("Chargé de relations presse", { content: "Dossier de presse", event: "Communication événementielle" }),
  ] },
  { id: "hr", name: "Ressources humaines", icon: "🤝", professions: [
    job("Recruteur", { recruitment: ["Offre d’emploi", "Grille d’entretien"] }),
    job("Talent Acquisition Manager", { recruitment: "Stratégie de recrutement" }),
    job("Responsable RH", { automation: ["Politique RH", "Processus internes"] }, "human-resources"),
    job("Responsable formation", { training: ["Plan de formation", "Parcours pédagogique"] }),
    job("Consultant RH", { documents: "Diagnostic organisationnel" }, "human-resources"),
    job("Responsable QVCT", { project: "Plan d’amélioration des conditions de travail" }, "human-resources"),
    job("Gestionnaire RH", { automation: ["Procédure administrative", "Parcours d’intégration"] }, "human-resources"),
    job("Coach professionnel", { training: "Programme d’accompagnement" }),
  ] },
  { id: "education", name: "Enseignement et formation", icon: "🎓", professions: [
    job("Enseignant", { training: ["Cours", "Exercices", "Évaluation"] }),
    job("Formateur", { training: ["Programme de formation", "Atelier pratique", "Quiz d’évaluation"] }),
    job("Ingénieur pédagogique", { training: ["Parcours pédagogique", "Dispositif d’apprentissage"] }),
    job("Concepteur e-learning", { training: ["Module interactif", "Storyboard pédagogique"] }),
    job("Professeur particulier", { training: ["Séance personnalisée", "Exercices adaptés"] }),
    job("Responsable pédagogique", { training: "Programme d’enseignement" }),
    job("Auteur de manuels", { training: ["Chapitre pédagogique", "Support de cours"] }),
  ] },
  { id: "design", name: "Design et création artistique", icon: "🎨", professions: [
    job("Directeur artistique", { artistic: ["Direction artistique", "Moodboard"] }),
    job("Graphiste", { artistic: ["Brief graphique", "Identité visuelle"] }),
    job("Illustrateur", { artistic: ["Brief d’illustration", "Collection artistique"] }),
    job("UX Designer", { product: "Parcours utilisateur", research: "Recherche utilisateur" }, { product: "product-discovery", research: "market-research" }),
    job("UI Designer", { artistic: ["Maquette", "Design system"] }),
    job("Architecte d’intérieur", { artistic: "Concept d’aménagement" }),
    job("Styliste", { artistic: "Concept de collection" }),
    job("Photographe", { artistic: "Brief de shooting" }),
    job("Scénariste", { content: ["Scénario", "Univers narratif"] }),
    job("Game Designer", { product: ["Concept de jeu", "Mécaniques de jeu"] }),
    job("Vidéaste", { artistic: "Storyboard", content: "Scénario vidéo" }),
  ] },
  { id: "business", name: "Entrepreneuriat et stratégie", icon: "🚀", professions: [
    job("Entrepreneur", { company: ["Création d’entreprise", "Business plan"] }),
    job("Consultant en stratégie", { company: ["Analyse stratégique", "Recommandations stratégiques"] }),
    job("Business Developer", { marketing: "Stratégie commerciale" }, "sales-enablement"),
    job("Product Manager", { product: ["Vision produit", "Roadmap"] }),
    job("Product Owner", { product: ["Cadrage fonctionnel", "Backlog"] }),
    job("Responsable innovation", { research: "Étude d’opportunité", product: "Plan d’expérimentation produit" }, { product: "product-discovery", research: "market-research" }),
    job("Consultant en transformation", { project: "Plan de transformation" }),
    job("Directeur des opérations", { automation: "Optimisation des processus" }),
    job("Chef de projet", { project: "Planification et cadrage de projet" }),
  ] },
  { id: "sales", name: "Commerce et relation client", icon: "🛍️", professions: [
    job("Commercial", { content: "Argumentaire commercial" }, "sales-enablement"),
    job("Account Manager", { marketing: "Plan de développement client" }, "sales-enablement"),
    job("Customer Success Manager", { automation: "Parcours d’accompagnement client" }, "customer-experience"),
    job("Responsable service client", { "technical-docs": "Base de connaissances", automation: "Procédures du service client" }, "customer-experience"),
    job("Responsable e-commerce", { content: "Fiche produit", marketing: "Stratégie de vente" }, { marketing: "sales-enablement" }),
    job("Responsable boutique", { marketing: "Plan d’action commercial" }, "sales-enablement"),
    job("Chargé de prospection", { marketing: "Campagne de prospection" }, "sales-enablement"),
    job("Responsable fidélisation", { marketing: "Programme de fidélité" }, "customer-experience"),
  ] },
  { id: "finance", name: "Finance et gestion", icon: "💶", skills: { finance: 3 },
    rules: ["Faire valider les livrables financiers par un professionnel avant toute décision réelle, et l’écrire dans le résultat.", "Indiquer la source et le calcul de chaque chiffre ; signaler les hypothèses."], professions: [
      job("Contrôleur de gestion", { documents: "Analyse budgétaire" }),
      job("Comptable", { documents: "Préparation de rapports", automation: "Procédures comptables" }),
      job("Analyste financier", { documents: "Analyse financière" }),
      job("Directeur financier", { company: ["Prévisions financières", "Scénarios budgétaires"] }),
      job("Auditeur", { documents: ["Plan d’audit", "Rapport d’analyse"] }),
      job("Gestionnaire administratif", { automation: "Organisation administrative" }),
      job("Responsable des achats", { research: "Comparaison de fournisseurs", product: "Cahier des charges" }),
    ] },
  { id: "legal", name: "Juridique et conformité", icon: "⚖️", skills: { legal: 3 },
    rules: ["Préparer et analyser seulement : ne pas présenter le résultat comme un avis juridique.", "Citer chaque source avec sa référence et signaler celles qui n’ont pas pu être vérifiées.", "Prévoir la validation obligatoire d’un professionnel du droit ou de la conformité avant tout usage."], professions: [
      job("Juriste", { documents: [true, "Projet de contrat"] }),
      job("Avocat", { research: "Recherche juridique", documents: "Préparation de dossier" }),
      job("Responsable conformité", { documents: "Analyse des exigences réglementaires" }, "compliance-risk"),
      job("DPO", { documents: "Analyse des traitements de données" }, "compliance-risk"),
      job("Responsable des risques", { documents: "Cartographie des risques" }, "compliance-risk"),
      job("Consultant RGPD", { documents: "Préparation d’audit de conformité" }, "compliance-risk"),
    ] },
  { id: "research", name: "Recherche et sciences humaines", icon: "🔬", professions: [
    job("Chercheur", { research: ["Revue de littérature", "Protocole de recherche"] }),
    job("Sociologue", { research: ["Enquête", "Guide d’entretien sociologique"] }),
    job("Psychosociologue", { documents: "Analyse organisationnelle" }),
    job("Analyste", { research: "Rapport d’analyse" }),
    job("Statisticien", { "data-analysis": "Plan d’analyse statistique" }),
    job("Étudiant", { research: ["Travail de recherche", "Plan de mémoire"] }),
    job("Documentaliste", { documents: "Synthèse documentaire" }),
    job("Journaliste", { research: "Enquête journalistique", content: "Préparation d’article" }),
  ] },
  { id: "events", name: "Événementiel et tourisme", icon: "🎪", professions: [
    job("Organisateur d’événements", { event: "Conception d’événement" }),
    job("Wedding Planner", { event: "Organisation de mariage" }),
    job("Responsable événementiel", { event: ["Planning d’événement", "Budget d’événement", "Plan de communication d’événement"] }),
    job("Agent de voyages", { event: "Conception d’itinéraire" }, "travel-planning"),
    job("Travel Planner", { event: "Programme de séjour" }, "travel-planning"),
    job("Responsable culturel", { event: "Programmation culturelle" }),
    job("Restaurateur", { company: "Concept de restaurant", product: "Conception de menu" }),
  ] },
  { id: "health", name: "Santé et accompagnement", icon: "🩺",
    rules: ["Ne poser aucun diagnostic et ne recommander aucun traitement individuel.", "Faire valider le résultat par les professionnels concernés avant tout usage, et l’écrire dans le résultat.", "Ne reprendre aucune donnée permettant d’identifier une personne accompagnée."], professions: [
      job("Professionnel de santé", { content: "Support d’information et de prévention" }),
      job("Responsable d’établissement", { automation: "Organisation des processus" }),
      job("Diététicien", { training: "Supports pédagogiques" }),
      job("Éducateur spécialisé", { project: "Projet d’accompagnement" }),
      job("Travailleur social", { project: "Conception d’action sociale" }),
      job("Coordinateur de soins", { automation: "Documentation organisationnelle" }),
    ] },
  { id: "industry", name: "Immobilier, industrie et logistique", icon: "🏗️", professions: [
    job("Agent immobilier", { content: "Annonce immobilière", research: "Étude comparative" }),
    job("Gestionnaire immobilier", { automation: "Procédures de gestion" }),
    job("Architecte", { project: "Programme architectural" }),
    job("Responsable logistique", { automation: "Optimisation des flux" }),
    job("Responsable qualité", { documents: "Audit qualité", project: "Plan d’amélioration" }),
    job("Responsable production", { automation: "Analyse de processus" }),
    job("Responsable maintenance", { project: "Plan de maintenance" }),
    job("Consultant environnemental", { project: "Plan d’action environnemental" }),
  ] },
  { id: "software", name: "Numérique et logiciel", icon: "💻", professions: [
    job("Développeur", { "web-app": true, "mobile-app": true, "bug-fix": true, refactoring: true }),
    job("Ingénieur IA", { "ai-product": true, "ai-agent": true, "multi-agent": true }),
    job("Responsable technique", { "technical-audit": true, refactoring: true, automation: "Automatisation d’une tâche technique" }),
    job("Responsable qualité logicielle", { "quality-tests": true, "bug-fix": true }),
    job("Data Analyst", { "data-analysis": true }),
    job("Rédacteur technique", { "technical-docs": true }),
  ] },
];

export const domainOf = (id) => domains.find((domain) => domain.id === id);

/** Missions d'un métier, ou de tout le domaine si aucun métier n'est choisi. */
export function missionsOf(domainId, profession) {
  const domain = domainOf(domainId);
  const chosen = domain?.professions.filter(({ name }) => !profession || name === profession) ?? [];
  const seen = new Set();
  return chosen.flatMap(({ missions }) => missions).filter(({ templateId, name = "" }) => { const key = `${templateId}/${name}`; return !seen.has(key) && seen.add(key); });
}

/** Modèle adapté au domaine, au métier et à la mission du brouillon. Son identifiant, et donc les réponses déjà saisies, ne changent pas. */
export function missionTemplate(template, { domainId, profession, mission } = {}) {
  const domain = domainOf(domainId);
  if (!template || !domain) return template;
  const known = mission && missionsOf(domainId).find(({ templateId, name }) => templateId === template.id && name === mission);
  const adapted = {
    ...template, skills: { ...template.skills, ...domain.skills }, rules: [...domain.rules ?? [], ...template.rules ?? []],
    requester: profession ? `${profession} (${domain.name})` : domain.name,
    choice: { domainId, ...(profession ? { profession } : {}), ...(known ? { mission } : {}) },
  };
  if (!known) return adapted;
  const software = domain.id === "software";
  return {
    ...adapted, name: mission, ...(known.team ? { missionTeam: known.team } : {}),
    fields: template.fields.map((field) => {
      if (field.missionDefault && !software) return { ...field, default: field.missionDefault };
      if (!field.fromMission) return field;
      const option = field.options.find((item) => fold(item) === fold(mission)) ?? (field.fromMission === "match" ? undefined : mission);
      return option ? { ...field, default: field.type === "multiselect" ? [option] : option } : field;
    }),
  };
}
