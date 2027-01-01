import type { Provider } from "./errors.js";

/** Équipe proposée une fois. Le navigateur en garde ensuite sa propre copie, modifiable et supprimable. */
export interface DefaultTeam {
  id: string; name: string; description: string; mission: string; category: string; icon: string; color: string;
  /** Rôles de la bibliothèque. Le fournisseur est un point de départ : s'il est absent du poste, l'autre le remplace. */
  agents: { roleId: string; provider: Provider }[];
}

export const defaultTeams: DefaultTeam[] = [
  { id: "software-engineering", name: "Software Engineering", category: "Ingénierie", icon: "💻", color: "#8fb4d9",
    description: "Une équipe produit complète, du cadrage aux vérifications.",
    mission: "Concevoir, développer, tester et livrer des produits logiciels fonctionnels.",
    agents: [{ roleId: "product-owner", provider: "Codex" }, { roleId: "tech-lead", provider: "Codex" }, { roleId: "developpeur-full-stack", provider: "Claude" }, { roleId: "qa-engineer", provider: "Codex" }] },
  { id: "ai-engineering", name: "AI Engineering", category: "Intelligence artificielle", icon: "💡", color: "#b5a3e0",
    description: "Des systèmes d’IA conçus, mesurés et prêts pour la production.",
    mission: "Concevoir, développer, évaluer et industrialiser des systèmes d’intelligence artificielle.",
    agents: [{ roleId: "ai-engineer", provider: "Claude" }, { roleId: "prompt-engineer", provider: "Claude" }, { roleId: "architecte-logiciel", provider: "Codex" }, { roleId: "ai-evaluator", provider: "Codex" }] },
  { id: "product-management", name: "Product Management", category: "Produit", icon: "📊", color: "#d8c56f",
    description: "La vision, les besoins et les priorités avant la réalisation.",
    mission: "Définir la vision produit, analyser les besoins et construire une stratégie fonctionnelle cohérente.",
    agents: [{ roleId: "product-manager", provider: "Codex" }, { roleId: "product-owner", provider: "Codex" }, { roleId: "business-analyst", provider: "Claude" }] },
  { id: "product-design", name: "Product Design", category: "Design", icon: "🎨", color: "#d69ac3",
    description: "L’expérience, l’interface et la direction visuelle.",
    mission: "Concevoir des expériences utilisateur accessibles, intuitives et visuellement cohérentes.",
    agents: [{ roleId: "directeur-artistique", provider: "Codex" }, { roleId: "ux-designer", provider: "Codex" }, { roleId: "ui-designer", provider: "Claude" }] },
  { id: "quality-engineering", name: "Quality Engineering", category: "Qualité", icon: "🧪", color: "#93bc8f",
    description: "Les risques, les tests et la relecture du code.",
    mission: "Maîtriser les risques logiciels et vérifier la qualité des produits livrés.",
    agents: [{ roleId: "qa-engineer", provider: "Codex" }, { roleId: "qa-automation-engineer", provider: "Claude" }, { roleId: "code-reviewer", provider: "Codex" }] },
  { id: "learning-education", name: "Learning & Education", category: "Pédagogie", icon: "🎓", color: "#dfab83",
    description: "Des parcours d’apprentissage, du contenu à l’interface.",
    mission: "Concevoir des expériences pédagogiques progressives, interactives et adaptées aux apprenants.",
    agents: [{ roleId: "ingenieur-pedagogique", provider: "Codex" }, { roleId: "enseignant", provider: "Codex" }, { roleId: "ui-designer", provider: "Claude" }] },
  { id: "security-architecture", name: "Security & Architecture", category: "Sécurité", icon: "🔧", color: "#e08c8c",
    description: "La robustesse, la sécurité et la maintenabilité.",
    mission: "Concevoir et vérifier des architectures robustes, sécurisées et maintenables.",
    agents: [{ roleId: "security-engineer", provider: "Codex" }, { roleId: "architecte-logiciel", provider: "Codex" }, { roleId: "tech-lead", provider: "Claude" }] },
  { id: "technical-documentation", name: "Technical Documentation", category: "Documentation", icon: "📚", color: "#7cc7bb",
    description: "Une documentation vérifiée contre le produit.",
    mission: "Produire une documentation claire, exacte, exploitable et cohérente avec le produit réel.",
    agents: [{ roleId: "technical-writer", provider: "Claude" }, { roleId: "business-analyst", provider: "Codex" }, { roleId: "tech-lead", provider: "Codex" }] },
];
