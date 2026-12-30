# Orcheflow — État du projet

Dernière mise à jour le 30 décembre 2026. Version 0.1.0.

## Étape actuelle

**5.7 — Execution Report implémentée et vérifiée avec des agents simulés.** En attente de validation avant 5.8.

## Étapes validées

- **1 à 3** · Environnement, échanges entre modèles et connecteurs TypeScript.
- **4** · Orchestration séquentielle Generator–Critic–Reviser validée fonctionnellement. Le premier workflow réel a réussi le 29 décembre 2026 sur un exercice de tests unitaires et d'intégration. L'essai a confirmé la transmission du contexte et des accents. Les réserves de sécurité sont documentées.
- **5.1** · Timeout par agent, 120 s par défaut. Les tests de référence avaient réussi.
- **5.2 et 5.3** · Annulation et classification implémentées. La suite actuelle confirme les tests simulés de ces étapes, y compris les six tests qui créent des sous-processus. Les comportements Windows en conditions réelles restent détaillés ci-dessous.
- **5.4** · Politique de relance implémentée, vérifiée et validée pour le passage à 5.5.
- **5.5** · Cycle de vie des processus implémenté et validé pour le passage à 5.6. L'arrêt de l'arbre simulé et la réception d'un Ctrl+C natif par Node ont été observés sous Windows.
- **5.6** · Observabilité locale implémentée et validée pour le passage à 5.7.

## Fonctionnalités et décisions

- Codex produit et révise. Claude critique. Les appels se font en séquence et les productions intermédiaires sont transmises explicitement.
- Les restrictions des deux CLI, l'authentification existante et le transport UTF-8 sur stdin sont conservés.
- Le gestionnaire de processus mutualise les délais et l'annulation. La CLI traduit `SIGINT` en `WORKFLOW_CANCELLED` et rend le code 130.
- La taxonomie commune conserve la cause en mémoire. Les diagnostics publics affichent des messages prédéfinis et des métadonnées autorisées. Le HTTP 429 ambigu reste `UNKNOWN_ERROR`.
- La politique de relance est désactivée par défaut. `ORCHEFLOW_RETRY_MAX_ATTEMPTS=2` autorise une seconde tentative pour la seule étape en échec, avec une attente fixe, annulable et plafonnée à 5 s. Une relance exige un refus de débit explicite et un code de sortie observé après fermeture locale. Aucun timeout, échec réseau ou échec opaque n'est relancé.
- Après une demande d'arrêt, Orcheflow attend jusqu'à 2,5 s la fermeture du lanceur et conserve un statut structuré de confirmation dans l'erreur. Ce statut ne change pas la politique de relance.
- L'observabilité locale est optionnelle. `onEvent` fournit des événements typés corrélés par `runId`. `ORCHEFLOW_OBSERVABILITY=1` les écrit en JSON sur stderr. Les événements décrivent les étapes et relances sans inclure les prompts, productions ou causes d'erreur brutes.
- `ORCHEFLOW_EXECUTION_REPORT=1` écrit un rapport JSON de fin sur stderr. Il résume l'issue, les durées locales, les étapes atteintes et les appels de connecteurs, en distinguant les relances lancées des relances seulement planifiées.

## Vérifications

- Avant 5.4 · Les **43 tests existants** ont réussi lors d'une exécution autorisée hors sandbox.
- Après 5.4 · **52 tests réussis, 0 échec, 0 test ignoré** hors sandbox, dont neuf nouveaux tests de relance.
- Après 5.5 · **54 tests réussis, 0 échec, 0 test ignoré** hors sandbox. Le test d'intégration Windows a observé l'arrêt des trois PID d'un arbre simulé.
- Après 5.6 · **59 tests réussis, 0 échec, 0 test ignoré** hors sandbox, dont cinq nouveaux tests d'observabilité.
- Après 5.7 · **64 tests réussis, 0 échec, 0 test ignoré** hors sandbox, dont cinq nouveaux tests de rapport.
- Une console Windows isolée a transmis un événement natif Ctrl+C à la CLI Node compilée sur un workflow fictif. Le code de sortie observé était 130.
- `npm.cmd run typecheck` · réussi en TypeScript strict.
- Dans le sandbox, `npm.cmd test` a rencontré `spawn EPERM`. L'exécution autorisée a permis de vérifier la suite complète.
- Aucun appel à un LLM, aucune relance fournisseur réelle et aucun changement d'authentification pour 5.4 à 5.7.

## Limites connues

- La transmission d'une frappe Ctrl+C à travers PowerShell et `npm.cmd start` reste à vérifier. L'arrêt de l'arbre simulé ne garantit pas celui de tous les descendants Windows, notamment détachés.
- Une fermeture locale ne démontre pas la fin d'une requête chez le fournisseur. Le mode texte Codex ne fournit pas de refus structuré exploitable pour une relance dans cette configuration.
- L'isolation complète des CLI reste non démontrée. Les politiques et hooks administrés, les hooks indépendants et certaines capacités intégrées peuvent dépendre de l'environnement. Voir [la documentation de sécurité](docs/security.md).
- Un seul workflow réel réussi ne mesure pas la valeur ajoutée systématique du pattern multi-agents.
- Les événements ne mesurent que ce qu'Orcheflow observe localement. Les traces ne sont pas persistées et n'incluent ni télémétrie fournisseur ni coût.
- Le rapport est construit à partir des événements de fin. Un échec avant le démarrage de l'orchestrateur produit un diagnostic sans rapport. Les compteurs du rapport portent sur les appels locaux de connecteurs.

## Notions étudiées

Orchestration séquentielle, moindre privilège, délais d'exécution, annulation coopérative, classification d'erreurs et relance sous conditions. Le backoff exponentiel, le jitter, `Retry-After`, l'idempotence, les effets de duplication et les budgets de requêtes ont été expliqués pour situer les limites d'une attente fixe.

Cycle de vie d'un processus Node.js, différence entre `exit` et `close`, attente bornée et vérification d'un arbre de processus par PID sous Windows. Observabilité par événements structurés, corrélation d'exécutions et mesure locale d'une durée. Agrégation des événements dans un rapport de fin et choix de compteurs observables.

## Prochaine action

Après validation de 5.7, commencer **5.8 — Tests de résilience** et vérifier les interactions à risque entre timeout, annulation, relance et terminaison des processus.
