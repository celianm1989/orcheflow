# Orcheflow — État du projet

Dernière mise à jour le 1er janvier 2027. Version 0.1.0.

## Étape actuelle

**Équipes d’agents par projet, configuration des agents et espaces de travail par projet implémentés** (sections en fin de document). **Historique local et explorateur de projet implémentés.** Les conversations et leur état sont persistés dans le profil navigateur; chaque conversation conserve son dossier et ses réglages. L’interface expose un explorateur rétractable, un fil d’Ariane et des routes serveur confinées au chemin canonique autorisé. L’équipe du projet est désormais le seul mode de collaboration de l’interface (dernière section). Les sections antérieures décrivent parfois des modes retirés.

## Étapes validées

- **1 à 3** · Environnement, échanges entre modèles et connecteurs TypeScript.
- **4** · Orchestration séquentielle Generator–Critic–Reviser validée fonctionnellement. Le premier workflow réel a réussi le 29 décembre 2026 sur un exercice de tests unitaires et d'intégration. L'essai a confirmé la transmission du contexte et des accents. Les réserves de sécurité sont documentées.
- **5.1** · Timeout par agent, 120 s par défaut à l’origine (valeurs actuelles en fin de document). Les tests de référence avaient réussi.
- **5.2 et 5.3** · Annulation et classification implémentées. La suite actuelle confirme les tests simulés de ces étapes, y compris les six tests qui créent des sous-processus. Les comportements Windows en conditions réelles restent détaillés ci-dessous.
- **5.4** · Politique de relance implémentée, vérifiée et validée pour le passage à 5.5.
- **5.5** · Cycle de vie des processus implémenté et validé pour le passage à 5.6. L'arrêt de l'arbre simulé et la réception d'un Ctrl+C natif par Node ont été observés sous Windows.
- **5.6** · Observabilité locale implémentée et validée pour le passage à 5.7.
- **5.7** · Rapport d'exécution implémenté et vérifié avec des agents simulés.

## Fonctionnalités et décisions

- Codex produit et révise. Claude critique. Les appels se font en séquence et les productions intermédiaires sont transmises explicitement.
- Les restrictions des deux CLI, l'authentification existante et le transport UTF-8 sur stdin sont conservés.
- Le gestionnaire de processus mutualise les délais et l'annulation. La CLI traduit `SIGINT` en `WORKFLOW_CANCELLED` et rend le code 130.
- La taxonomie commune conserve la cause en mémoire. Les diagnostics publics affichent des messages prédéfinis et des métadonnées autorisées. Le HTTP 429 ambigu reste `UNKNOWN_ERROR`.
- La politique de relance est désactivée par défaut. `ORCHEFLOW_RETRY_MAX_ATTEMPTS=2` autorise une seconde tentative pour la seule étape en échec, avec une attente fixe, annulable et plafonnée à 5 s. Une relance exige un refus de débit explicite et un code de sortie observé après fermeture locale. Aucun timeout, échec réseau ou échec opaque n'est relancé.
- Après une demande d'arrêt, Orcheflow attend jusqu'à 2,5 s la fermeture du lanceur et conserve un statut structuré de confirmation dans l'erreur. Ce statut ne change pas la politique de relance.
- L'observabilité locale est optionnelle. `onEvent` fournit des événements typés corrélés par `runId`. `ORCHEFLOW_OBSERVABILITY=1` les écrit en JSON sur stderr. Les événements décrivent les étapes et relances sans inclure les prompts, productions ou causes d'erreur brutes.
- `ORCHEFLOW_EXECUTION_REPORT=1` écrit un rapport JSON de fin sur stderr. Il résume l'issue, les durées locales, les étapes atteintes et les appels de connecteurs, en distinguant les relances lancées des relances seulement planifiées.
- Le [POC web local](docs/ui.md) expose la conversation et les rôles sans dépendance de frontend. Les projets sont enregistrés via une liste locale. Les CLI sont lancées sans shell dans le projet choisi pour ce mode.
- Orcheflow lit une sélection bornée du projet choisi et la transmet aux agents. L’épuisement des crédits Codex est signalé par `QUOTA_EXHAUSTED`.
- Le bouton **Choisir un dossier…** ouvre la fenêtre de l’Explorateur (barre d’adresse où coller un chemin) et ajoute le projet à la session locale. Les rôles et modèles sont décrits dans la section « Configuration des agents ».
- Un verrou en mémoire par chemin canonique interdit deux exécutions concurrentes sur le même projet. Les projets distincts restent indépendants. Une erreur de démarrage ou une fermeture confirmée libère le verrou. Un arrêt non confirmé d’un agent autorisé à écrire conserve le verrou jusqu'au redémarrage du serveur et arrête la demande.
## Vérifications

- Avant 5.4 · Les **43 tests existants** ont réussi lors d'une exécution autorisée hors sandbox.
- Après 5.4 · **52 tests réussis, 0 échec, 0 test ignoré** hors sandbox, dont neuf nouveaux tests de relance.
- Après 5.5 · **54 tests réussis, 0 échec, 0 test ignoré** hors sandbox. Le test d'intégration Windows a observé l'arrêt des trois PID d'un arbre simulé.
- Après 5.6 · **59 tests réussis, 0 échec, 0 test ignoré** hors sandbox, dont cinq nouveaux tests d'observabilité.
- Après 5.7 · **64 tests réussis, 0 échec, 0 test ignoré** hors sandbox, dont cinq nouveaux tests de rapport.
- Après le POC graphique · **67 tests réussis, 0 échec, 0 test ignoré** hors sandbox. Vérification du lancement natif simulé, de l'origine HTTP, de la sélection du projet et de l'attribution des rôles. Les deux serveurs locaux ont répondu, avec Orcheflow comme projet disponible.
- Après l'ajout du dialogue · **69 tests réussis, 0 échec, 0 test ignoré**. Les nouveaux tests confirment la sélection du projet, l'ordre des quatre appels simulés, la remise du premier message avant la synthèse et l'arrêt avant le tour suivant.
- Après l'ajout du sélecteur et la vérification des rôles · **71 tests réussis, 0 échec, 0 test ignoré** avec les agents simulés.
- Après la transmission du contexte de projet · **76 tests réussis, 0 échec, 0 test ignoré**. Un workflow réel en trois étapes, toutes confiées à Claude, a trouvé depuis le navigateur les deux erreurs placées dans un projet de test hors Git.
- Avant le verrou de projet · `npm.cmd test` exécuté hors sandbox : **78 réussites, 0 échec, 0 test ignoré**. Le typecheck strict était validé. Aucun appel LLM ni aucune écriture de fichier par un agent n'ont été faits.
- Après la correction du cas `not-verifiable` · `npm.cmd test` hors sandbox : **95 réussites, 0 échec, 0 test ignoré**. `npm.cmd run typecheck`, `node --check web/ui.js` et `git diff --check` réussis. Les 9 tests de `demos/autonomous-shopping-list` passent aussi.
- Validation réelle du mode autonome · deux exécutions sur `demos/autonomous-shopping-list`: la seconde a rapporté 7 appels séquentiels (Codex cadrage → Claude implémentation → Codex revue → Claude correction ×2 → Codex revue ×2), 2 cycles, 127 178 ms et 9 tests passés. Aucun retry fournisseur. Aucun blocage technique selon Codex, mais 4 critères non vérifiables sans essai manuel. L’ancienne logique a atteint le plafond; la revue détaillée est désormais lisible. Le premier essai avait 5 appels, 1 cycle et 144 638 ms; sa revue finale est non observable à cause d’une capture PowerShell en octets.
- Produit après revue locale · `npm.cmd run test --prefix demos\autonomous-shopping-list` hors sandbox : **9 réussites, 0 échec**. Le serveur réel a répondu HTTP 200 pour la page et ses modules, et le smoke test a vérifié le formulaire d’ajout et la présence du stockage local. `npm.cmd start` fonctionne avec `PORT=4187`; le port par défaut 4173 était occupé par un processus non identifié. Aucun clic de navigateur ni rendu visuel à 320 px n’a été effectué. Une correction de libellé ARIA a été ajoutée après le premier essai.
- Une console Windows isolée a transmis un événement natif Ctrl+C à la CLI Node compilée sur un workflow fictif. Le code de sortie observé était 130.
- `npm.cmd run typecheck` · réussi en TypeScript strict.
- Dans le sandbox, `npm.cmd test` a rencontré `spawn EPERM`. L'exécution autorisée a permis de vérifier la suite complète.
- Les tests unitaires/intégration Orcheflow sont simulés. Le seul workflow réel du nouveau mode a utilisé les sessions CLI existantes et a modifié uniquement le nouveau dossier de démonstration; aucune authentification n’a été changée et aucun retry automatique n’a été lancé.

## Limites connues

- La transmission d'une frappe Ctrl+C à travers PowerShell et `npm.cmd start` reste à vérifier. L'arrêt de l'arbre simulé ne garantit pas celui de tous les descendants Windows, notamment détachés.
- Une fermeture locale ne démontre pas la fin d'une requête chez le fournisseur. Le mode texte Codex ne fournit pas de refus structuré exploitable pour une relance dans cette configuration.
- L'isolation complète des CLI reste non démontrée. Les politiques et hooks administrés, les hooks indépendants et certaines capacités intégrées peuvent dépendre de l'environnement. Voir [la documentation de sécurité](docs/security.md).
- Un seul workflow réel réussi ne mesure pas la valeur ajoutée systématique du pattern multi-agents.
- Les événements ne mesurent que ce qu'Orcheflow observe localement. Les traces ne sont pas persistées et n'incluent ni télémétrie fournisseur ni coût.
- Le rapport est construit à partir des événements de fin. Un échec avant le démarrage de l'orchestrateur produit un diagnostic sans rapport. Les compteurs du rapport portent sur les appels locaux de connecteurs.
- L'autorisation ponctuelle permet l'écriture directe dans le workspace sans revue fichier par fichier. Le lanceur non interactif ne fournit pas de canal d'approbation pendant le tour; la politique héritée gouverne les opérations hors workspace et leur approbation peut échouer faute de canal interactif. Les permissions effectives du sandbox Windows, les politiques et hooks résiduels restent à vérifier. La réussite réelle d'une écriture par `workspace-write` sous Windows reste non observée. Le dialogue Codex ↔ Claude réel reste à valider : le 30 décembre 2026, Codex a refusé l'appel faute de crédits.
- Le mode autonome a écrit via Claude en conditions réelles. Le deuxième rapport montre aucune anomalie bloquante, mais il manque une vérification navigateur de la persistance, du clavier, du rendu mobile et du lancement documenté. Le produit passe ses tests et sert les fichiers; les interactions visuelles réelles restent non observées. Les scripts npm du projet sont du code arbitraire exécuté par le compte utilisateur; l’expurgation de leur sortie peut être incomplète.

## Notions étudiées

Orchestration séquentielle, moindre privilège, consentement par tour, sandbox en lecture seule et workspace-write, délais d'exécution, annulation coopérative, classification d'erreurs et relance sous conditions. Le backoff exponentiel, le jitter, `Retry-After`, l'idempotence, les effets de duplication et les budgets de requêtes ont été expliqués pour situer les limites d'une attente fixe.

Cycle de vie d'un processus Node.js, différence entre `exit` et `close`, attente bornée et vérification d'un arbre de processus par PID sous Windows. Observabilité par événements structurés, corrélation d'exécutions et mesure locale d'une durée. Agrégation des événements dans un rapport de fin et choix de compteurs observables.

## Prochaine action

Effectuer un essai d’interface navigateur sur Windows pour observer le stockage local, le lancement d’Explorer et l’explorateur visuel. Aucun appel LLM réel n’est nécessaire pour cet essai.

## Évolution du dialogue autonome — 31 décembre 2026

- Le dialogue conserve ses allers-retours manuels et propose un rythme autonome, distinct du mode Produit autonome.
- Le dialogue autonome accepte un plafond de 4, 6, 8 ou 12 appels. Il alterne les agents, transmet les échanges et termine sur une déclaration structurée dont tous les critères ont une preuve; sinon, il rend le meilleur résultat et les critères encore non satisfaits au plafond.
- Une question structurée peut être à choix unique/multiple, libre et proposer « Autre ». Le serveur suspend la réponse NDJSON, valide la réponse sur un endpoint local, l’ajoute au contexte comme donnée et reprend l’agent suivant. Ctrl+C / Arrêter reste applicable pendant l’attente.
- Les permissions des connecteurs sont inchangées. Claude ne reçoit pas d’outil supplémentaire; Codex n’écrit que si l’autorisation déjà existante est cochée et confirmée, et seulement au premier appel.
- Tests simulés ajoutés pour arrêt sur critères satisfaits, plafond avec critères non satisfaits, pause/reprise via HTTP, validation de réponse, formats de clarification et annulation pendant une question.
- Le dialogue autonome a été validé avec les tests simulés antérieurs; les vérifications courantes sont récapitulées dans la section ci-dessous.
- Limite : la satisfaction des critères dans ce nouveau mode est auto-déclarée par les agents avec preuves textuelles, non vérifiée indépendamment par les scripts du workspace. Le mode Produit autonome existant garde ses contrôles séparés.
- La validation finale de l’historique/explorateur est documentée juste ci-dessous.

## Historique et explorateur local — 31 décembre 2026

- Les conversations sont sauvegardées dans `localStorage` versionné : titre automatique depuis le premier message, dates, modes, rôles, dossier racine et sous-dossier, échanges, questions/réponses, résultats, rapports, fichiers détectés et état. La barre latérale filtre, renomme, supprime après confirmation et trie par dernière activité. La suppression ne touche pas aux fichiers.
- Après redémarrage, les chemins sont réenregistrés par API locale. Une racine manquante laisse la conversation consultable et bloque l’envoi jusqu’à la sélection d’un dossier. Les tours restés `running` deviennent `interrupted`, sans relance automatique.
- L’explorateur liste les fichiers, charge les dossiers à la demande, permet création/sélection, fil d’Ariane, actualisation et ouverture par Explorer sous Windows. Les snapshots bornés avant/après les appels identifient les fichiers ajoutés ou modifiés.
- Les chemins reçus sont relatifs à la racine enregistrée; le serveur vérifie les chemins canoniques et n’explore pas les liens/jonctions sortants. Les CLI reçoivent le sous-dossier choisi comme répertoire de travail; les autorisations restent inchangées.
- Vérifications finales : `npm.cmd test` **109 réussites, 0 échec**; `npm.cmd run typecheck`, `node --check web/ui.js`, `node --check web/conversation-store.js` et `git diff --check` réussis. Tests de connecteurs simulés; aucun appel LLM réel.
- Limites : persistance propre au profil de navigateur et soumise à son quota; l’ouverture d’Explorer et les interactions visuelles n’ont pas été observées manuellement. La détection des fichiers repose sur taille et date, avec une exploration bornée à 1 500 fichiers et profondeur 8.
- Prochaine action : essai manuel de l’interface et de l’ouverture Windows si souhaité.

## Consoles des agents — 31 décembre 2026

- Ajout de deux consoles dans l’IHM, une par fournisseur. Elles conservent les événements d’appel par conversation : rôle, démarrage, durée, code d’erreur et statut de terminaison du lanceur lorsqu’il est disponible.
- Les consoles n’affichent pas les prompts, sorties brutes du CLI ni causes originales. Les diagnostics HTTP ajoutés contiennent uniquement des champs structurés expurgés.
- Les erreurs de dialogue émettent maintenant `turn.failed`; le dialogue autonome mesure aussi la durée réelle des appels réussis.
- Tests simulés ajoutés pour le timeout, les métadonnées de diagnostic, l’absence de fuite d’une cause sensible et l’absence d’appel à l’agent suivant.
- Vérification de cette modification : non exécutée dans cette session. Aucun appel LLM réel n’a été lancé.

## Délai d’écriture Claude — 31 décembre 2026

- Les appels Claude avec écriture (implémentation et corrections du mode Produit autonome) disposent de 600 000 ms, réglables avec `ORCHEFLOW_CLAUDE_WRITE_TIMEOUT_MS`. Tous les autres appels, y compris l’écriture Codex, gardent 120 000 ms par défaut.
- Ordre de priorité pour une écriture Claude : délai explicite du connecteur, `ORCHEFLOW_CLAUDE_WRITE_TIMEOUT_MS`, `ORCHEFLOW_AGENT_TIMEOUT_MS`, puis 600 000 ms. Une valeur invalide bloque le démarrage du serveur UI.
- Les appels restent annulables et aucun timeout n’est relancé. Un timeout pendant l’écriture laisse en place les fichiers déjà modifiés.
- Vérifications, consoles des agents comprises : 112 tests simulés réussis, 0 échec; typecheck réussi. L’attente d’un test du mode Produit a été alignée sur le statut de revue Codex ajouté avec les consoles. Aucun appel LLM réel.
- Reste à valider : une implémentation réelle avec ce délai, après redémarrage du serveur UI. La cause du timeout initial côté Claude reste inconnue.

## Suivi de l’avancement en temps réel — 31 décembre 2026

- Le fil de conversation affiche des messages d’avancement pendant l’exécution, dans tous les modes. Le déroulé se replie quand le résultat arrive, reste ouvert après un échec et est conservé dans l’historique local.
- `src/connectors/activity.ts` lit les flux structurés des CLI, `src/progress.ts` traduit les événements en phrases (français ou anglais), `src/ui/server.ts` les diffuse dans le flux NDJSON existant. Aucun appel de modèle supplémentaire.
- Depuis l’IHM, Claude utilise `stream-json --verbose` et Codex `--json`. La CLI Orcheflow garde ses formats précédents. Permissions, délais, annulation et relances sont inchangés.
- Corrigé au passage : le panneau **Exécution** n’indique plus « Exécution interrompue » après un mode Produit réussi, et une question en attente n’est plus affichée deux fois dans sa carte.
- Vérifications : 122 tests simulés réussis, 0 échec; typecheck réussi. Essai dans le navigateur avec des CLI simulées : mode Produit avec correction, question interactive, échec, arrêt, dialogue, rechargement de la page.
- Reste à valider : le format réel des flux avec Claude Code 2.1.358 et codex-cli 0.180.0. Les options sont acceptées par les deux CLI installées et le format suit leur documentation, mais aucun appel LLM réel n’a été lancé.

## Relais entre agents — 31 décembre 2026

- Le mode Produit autonome enregistre un relais JSON par exécution dans `.orcheflow/runs/<id>.json` du dossier de travail, exclu de Git. `src/run-relay.ts` l’écrit; Orcheflow reste seul à transmettre les informations aux agents.
- Codex relit désormais en priorité les fichiers réellement modifiés, y compris ceux créés par Claude. Les corrections ne transmettent à Claude que les points bloquants.
- Le relais ne contient ni demande, ni prompt, ni sortie brute. Aucun appel de modèle supplémentaire; permissions, délais et annulation inchangés.
- Vérifications : 128 tests simulés réussis, 0 échec; typecheck réussi. Aucun appel LLM réel.
- Limites : pas de reprise automatique d’une exécution interrompue, pas de nettoyage automatique des anciens relais.

## Délais des agents relevés — 31 décembre 2026

- Un appel Codex « Product Owner » a dépassé 120 s à 15:11. Aucune régression trouvée dans la lecture des flux : la vraie CLI 0.180.0, face à un faux fournisseur local et sans identifiants, se termine normalement avec ou sans `--json`, et la réponse est lue. La raison de la lenteur (modèle ou réseau) n’est pas établie.
- Valeurs portées à 300 000 ms par appel et 600 000 ms avec écriture, puis à 600 000 ms pour tous (section suivante). `ORCHEFLOW_WRITE_TIMEOUT_MS` remplace `ORCHEFLOW_CLAUDE_WRITE_TIMEOUT_MS`.
- Les reconnexions annoncées par Codex apparaissent dans l’avancement, sans leur détail, pour distinguer un incident de service d’un traitement long.
- Toujours aucune relance après un timeout.

## Consoles de debug et reconnexion Codex — 31 décembre 2026

- Mesure avec la vraie CLI Codex 0.180.0 face à un faux service local muet : elle attend 300 s sans donnée, puis annonce une reconnexion. Un délai Orcheflow de 120 s ou 300 s la coupait avant toute reprise. Délai par défaut actuel : 600 000 ms pour tous les appels.
- Les consoles indiquent l’exécution affichée et contiennent un **Debug** par agent (`src/connectors/debug.ts`), avec copie du diagnostic. Aucun prompt, réponse ni message brut n’est transmis.
- Vérifications : 132 tests simulés réussis, 0 échec; typecheck réussi; essai dans le navigateur avec des CLI simulées. Aucun appel LLM réel.
- Reste à établir : pourquoi le service de Codex interrompt ou suspend ses réponses. Le Debug d’une prochaine exécution donnera la catégorie.

## Arrêt du dialogue quand le travail est terminé — 31 décembre 2026

- Le dialogue manuel utilisait toujours tous ses allers-retours, même après la fin du travail. Il s’arrête maintenant quand les deux agents le confirment à la suite, par une dernière ligne réservée retirée de l’affichage (`src/dialogue.ts`).
- Le contexte du projet est relu après l’appel de Codex autorisé à écrire : auparavant, les tours suivants recevaient la liste de fichiers d’avant l’écriture.
- Le dialogue autonome accepte une réponse JSON entourée d’un bloc de code. Le mode Produit et le workflow avaient déjà une fin définie.
- Le Debug distingue un service surchargé et affiche le code HTTP annoncé par Codex.
- Vérifications : 136 tests simulés réussis, 0 échec; typecheck réussi; essai dans le navigateur avec des agents simulés. Aucun appel LLM réel : le respect de la ligne de fin par les vrais agents reste à constater.
- Reste à établir : la cause de l’erreur du service Codex. Elle survient pendant un tour supplémentaire dans la trace de 15:46, sans preuve que ce tour la provoque.
- Limite observée sur un PC saturé : l’arrêt de l’arborescence Windows peut dépasser son délai de 2 s et laisser des processus enfants actifs. Deux tests de cycle de vie échouent alors par intermittence.

## Blocage de Codex et relances progressives — 31 décembre 2026

- Cause très probable du blocage : le transport WebSocket de Codex. Reproduit avec la vraie CLI 0.180.0 face à un faux service local : la première coupure est masquée, « Reconnecting... 2/5 » s’affiche, puis la CLI reste muette, comme dans la trace de 15:46. Signalements publics semblables : openai/codex#43045 et #27625.
- Codex passe désormais par HTTPS (`src/connectors/codex.ts`). Avec la vraie CLI, la destination reste chatgpt.com. Reste à confirmer lors d’une exécution réelle.
- À la demande de Celia, trois relances après 30 s, 1 min et 1 min 30 remplacent la règle « aucune relance après un timeout », uniquement si aucun outil d’écriture n’a démarré et si l’arrêt précédent est confirmé.
- Une coupure suivie de 2 min de silence arrête l’appel sans attendre 10 min.
- Vérifications : 144 tests simulés réussis, 0 échec; typecheck réussi. Aucun appel LLM réel.

## Espaces de travail par projet — 31 décembre 2026

- Projets avec nom, description, icône, couleur, dossier, instructions, mémoire, fichiers de référence et configuration d’agents par défaut. Création, modification, archivage et suppression depuis l’interface (`web/ui.js`).
- Persistance dans `localStorage`, clé `orcheflow.projects.v1`, à côté des conversations. Une conversation porte `spaceId`; sans cette valeur, elle est indépendante. Aucune migration des conversations existantes.
- Dans le code, « space » désigne ce projet; `project` désigne toujours le dossier de travail.
- `src/project-space.ts` valide le contexte reçu, choisit les fichiers utiles par comparaison de mots et fournit les consignes de priorité aux quatre modes. Le serveur ne conserve rien.
- La mémoire est modifiable et reçoit une ligne par résultat, sans appel de modèle. Les tours d’un autre projet ne sont jamais retransmis.
- Vérifications : 158 tests simulés réussis, 0 échec; typecheck réussi; parcours vérifié dans le navigateur avec des agents simulés. Aucun appel LLM réel.
- Limites : copies de fichiers non synchronisées avec les originaux; quota du navigateur partagé avec les conversations.

## Configuration des agents — 31 décembre 2026

- Fenêtre **Configuration** (Général, Rôles, Modèles) et choix du rôle et du modèle par conversation ou par projet, pour tous les modes. Priorité : conversation, projet, Orcheflow, fournisseur.
- `src/default-roles.ts` contient les 22 rôles initiaux, copiés une seule fois dans `localStorage` (clé `orcheflow.config.v1`). La logique de configuration est dans `web/conversation-store.js`.
- `src/agent-role.ts` valide les rôles et les identifiants de modèles et fournit la règle de subordination. Les connecteurs passent `-m` ou `--model`.
- `src/connectors/codex-models.ts` lit le catalogue de la CLI Codex sans génération. La liste Claude contient des alias documentés.
- Chaque tour conserve le rôle, ses instructions, le modèle demandé et le modèle utilisé quand la CLI le communique.
- Vérifications : 174 tests simulés réussis, 0 échec; typecheck réussi; parcours vérifié dans le navigateur avec des agents simulés. Le catalogue Codex a été lu avec la vraie CLI. Aucun appel LLM réel.
- Limites : accès de l’abonnement aux modèles non vérifié; `codex exec --json` ne communique pas le modèle utilisé; le choix d’un modèle n’a pas été essayé avec un agent réel.

## Profils des 22 rôles — 31 décembre 2026

- Les 22 rôles prédéfinis ont un profil Markdown en huit rubriques (`src/default-roles.ts`). Les identifiants ne changent pas.
- `commonInstructions` (`src/agent-role.ts`) est ajouté une fois à chaque prompt, dans tous les modes. Ordre : contraintes, instructions communes, rôle, projet, mission, données.
- Le mode Produit ne donne plus d’identité fixe aux agents (« Tu es Product Owner… ») : seule la mission de l’étape est imposée, le rôle vient de la bibliothèque.
- Au chargement, un rôle prédéfini jamais modifié (`createdAt` égal à `updatedAt`) reçoit le nouveau profil. Les rôles modifiés, personnalisés ou supprimés ne changent pas.
- Aperçu Markdown et restauration des instructions d’origine dans la fiche d’un rôle.
- Vérifications : 176 tests simulés, typecheck et parcours navigateur avec des agents simulés. Le test de fermeture des processus Windows peut échouer quand le PC est chargé. Aucun appel LLM réel.
- Limite : l’effet des profils sur la qualité des réponses n’a pas été mesuré avec de vrais agents.

## Équipes d’agents par projet — 31 décembre 2026

- Chaque projet a sa propre équipe d’agents (nom, fournisseur, modèle, rôle, instructions, couleur, état). Les rôles restent dans la bibliothèque globale.
- Nouveau mode `team` : `src/team-plan.ts` valide l’équipe et le plan, `src/team.ts` exécute les missions en séquence, reprend les éléments non satisfaits et compose la réponse finale. Les modes existants ne changent pas.
- Orcheflow, et non un modèle, garantit que les questions explicites sont suivies, que les éléments obligatoires sont confiés à un agent et que les points non satisfaits figurent dans la réponse finale.
- Écriture : une confirmation par demande, pour les missions de réalisation et de correction, Codex compris. Sinon, lecture seule.
- Migration : deux agents Codex et Claude par projet existant. Historique et modes des conversations commencées conservés.
- Vérifications : 211 tests simulés, typecheck et parcours navigateur avec des agents simulés. Aucun appel LLM réel.
- Limites : qualité de l’analyse non mesurée avec de vrais agents ; missions séquentielles ; preuves déclarées par les agents hors scripts npm ; pas de fichier de relais dans ce mode ; historique soumis au quota de `localStorage`.

## Orchestration orientée produit fini — 1er janvier 2027

- Cause corrigée : sans la case d’écriture, tous les agents étaient en lecture seule, un élément bloqué était définitif et une déclaration textuelle suffisait à satisfaire une exigence. Rien n’installait ni ne démarrait le produit.
- `team` : demande classée (information, analyse, réalisation, mixte), permissions `write`, `install`, `commands` par projet et par dossier, question en cours d’exécution si l’une manque. `allowTeamWrite` est supprimé.
- `src/project-checks.ts` installe, construit et démarre le produit. `src/launch-guide.ts` rédige les instructions de lancement d’après les fichiers réels.
- États Proposé, Implémenté, Vérifié, Bloqué. Reprise explicite sans nouvelle analyse.
- Essai réel du 1er janvier 2027, arrêté après 3 appels : Codex a bien analysé la demande et la question de permission a fonctionné, mais Claude n’a rien pu écrire. Cause, reproduite avec une fausse API locale : Orcheflow avait été lancé depuis une session Claude Code, dont l’environnement ramène `acceptEdits` à `default`. Un avertissement s’affiche désormais au démarrage, et le contrôle attend qu’un fichier existe. Second essai le même jour, lancé par Celia depuis son terminal : les vrais agents ont livré une application Next.js ; installation, tests, typecheck, build et démarrage réussissent sur une copie contrôlée séparément.
- Vérifications : 228 tests simulés réussis, 0 échec ; typecheck réussi. Essai dans le navigateur avec des agents simulés et un vrai projet Next.js 16.5.3 hors OneDrive : question de permission, installation, build en échec, correction, build et démarrage réussis en 5 appels ; saisie testée dans l’application ; refus d’écriture puis reprise.
- Limites : qualité avec de vrais agents constatée sur une seule demande ; interactions dans la page non testées automatiquement ; seuls les projets npm sont installés et démarrés ; les scripts ne sont pas isolés ; `npm install` peut échouer sous OneDrive (une relance, puis un conseil) ; le mode Produit autonome n’installe et ne démarre toujours rien.

## Correction de bug vérifiée et application choisie (jalon 1) — 1er janvier 2027

- Parcours : symptôme sans nom de fichier, recherche en lecture seule, test qui échoue pour la raison attendue, correction, même test relancé, scripts du projet, revue, puis diff à appliquer fichier par fichier ou à refuser.
- `src/isolated-workspace.ts` : copie du dépôt dans `%TEMP%`, diff, détection de conflit, application. `/api/proposal` : décisions, enregistrées depuis le jalon 2.
- `src/project-context.ts` : recherche et lecture bornées. `src/project-checks.ts` : test ciblé et garde-fous d’exécution, avec `src/network-guard.cjs`.
- Un seul abonnement suffit au mode Équipe (`ORCHEFLOW_PROVIDERS`, ou une seule CLI installée).
- `demos/persistence-bug` crée une copie défectueuse de la démo, sans toucher à l’originale.
- Essai réel avec Codex seul : bug reproduit et corrigé en 7 appels et 95 s, les deux fichiers appliqués, puis 11 tests réussis dans le dossier. Essai réel avec Claude seul, lancé depuis une session Claude Code : cause trouvée, mais toute écriture refusée par les permissions héritées. À refaire depuis un terminal ordinaire.
- Limites : garde-fous et non bac à sable (navigateur et `npm install` non confinés) ; projets Next.js ou Vite non essayés avec les nouveaux garde-fous ; vitest et jest pris en charge mais non essayés.

## Reprise entre le web et le terminal (jalon 2) — 1er janvier 2027

- Une demande d’équipe est une session durable, commune au web et au terminal. Son identifiant est aussi celui de sa proposition.
- `src/session-store.ts` : stockage dans `~/.orcheflow`, rapprochement avec l’état réel du dossier, application et refus. `src/project-lock.ts` : verrou entre processus par canal nommé Windows. `src/team-session.ts` : exécution et reprise, utilisées par les deux interfaces. `src/agents-setup.ts` : CLI ou agents simulés.
- `src/team-cli.ts` : `npm.cmd run team -- <commande>`. `npm start` garde son comportement.
- `--demo-bug` : agents simulés qui écrivent de vrais fichiers dans la copie créée par `demos/persistence-bug/prepare.js`.
- Vérifications : 260 tests simulés réussis, 0 échec ; typecheck réussi. `src/ui/session-handoff.test.ts` lance le vrai serveur et le vrai terminal dans des processus séparés et les tue entre les étapes. Parcours web → terminal → web et ouverture d’une session du terminal vérifiés dans un navigateur. Aucun appel LLM réel.
- Limites : aucune suppression automatique des sessions ; dépendances npm réinstallées à la reprise ; verrou non testé hors de Windows ; une modification faite dans l’instant qui précède l’écriture d’un fichier n’est pas détectée ; passage d’une interface à l’autre non essayé avec de vrais agents.

## Un seul mode de collaboration — 1er janvier 2027

- L’interface ne propose plus que **Équipe du projet · orchestration autonome**. Le serveur refuse les anciens modes avant tout appel.
- Retirés avec leur code : Dialogue, Dialogue autonome, Proposition, critique et révision dans le web, Produit autonome et son fichier de relais, rôles et modèles par conversation, autorisation d’écriture pour un tour. `src/product-workflow.ts` et `src/run-relay.ts` sont supprimés ; `src/file-snapshot.ts` garde le relevé des fichiers utilisé par l’équipe.
- Les conversations des anciens modes restent lisibles. Une conversation indépendante rejoint, à l’envoi, le projet de son dossier, créé au besoin sans permission d’écriture.
- `npm start` (Generator–Critic–Reviser) et `npm run team` ne changent pas.
- Vérifications : 218 tests simulés réussis, 0 échec ; typecheck réussi. Les tests propres aux modes retirés ont été supprimés. Dans un navigateur, avec des agents simulés : lecture d’une conversation de chaque ancien mode, puis envoi depuis deux conversations indépendantes. Aucun appel LLM réel.

## Rôle Rédacteur LinkedIn — 1er janvier 2027

- 23e rôle prédéfini, `redacteur-linkedin`. Il rédige un post à copier ; Orcheflow ne publie rien sur LinkedIn.
- La bibliothèque retient les rôles prédéfinis déjà reçus (`presetIds`). Un nouveau rôle s’ajoute donc une fois à une bibliothèque existante ; un rôle supprimé ne revient pas.
- Vérifications : 221 tests simulés et typecheck réussis ; un test de fermeture de processus Windows a échoué sous charge, puis réussi seul. Ajout à une bibliothèque déjà enregistrée vérifié dans un navigateur. Aucun appel LLM réel.
- Limites : qualité des posts non essayée avec de vrais agents. Une demande comme « Crée le post du projet X » est prise pour une réalisation de fichiers ; « Rédige un post… » ne l’est pas.

## Rôle AI Architect — 1er janvier 2027

- 24e rôle prédéfini, `ai-architect`, sans lien avec un projet particulier. Il s’ajoute une fois aux bibliothèques existantes, comme le rédacteur LinkedIn.
- Sans Product Owner, Product Manager ni Business Analyst dans l’équipe, il peut prendre l’analyse de la demande, comme Tech Lead et Architecte logiciel.
- Vérifications : 221 tests simulés, lancés fichier par fichier, et typecheck réussis. Aucun appel LLM réel ; profil non essayé avec de vrais agents.

## Équipes réutilisables — 1er janvier 2027

- Les équipes quittent les projets pour une bibliothèque commune (`orcheflow.teams.v1`), gérée dans Configuration › Équipes. Un projet garde les identifiants de ses équipes et son équipe par défaut ; une conversation, ceux qu’elle a choisis.
- Huit équipes prédéfinies dans `src/default-teams.ts`, avec les rôles existants. Comme les rôles, elles sont proposées une seule fois.
- Migration : une équipe par ancien projet, à l’identifiant `projet-<id du projet>`, avec les mêmes agents. Un démarrage interrompu se reprend sans double. `space.agents` reste en place sans être lu.
- L’agent qui analyse la demande voit les équipes et leurs missions, et choisit les agents utiles. Chaque agent reçoit les instructions de sa seule équipe. Les messages d’avancement, les sessions et le terminal nomment l’équipe.
- La limite de 20 agents est retirée. Les permissions, les budgets et les connecteurs n’ont pas changé.
- Les conversations gardent une copie des équipes et agents utilisés à chaque demande.
- Vérifications : 228 tests simulés et typecheck réussis ; migration, second démarrage, création, association, demande à deux équipes, renommage pendant une exécution, suppression et échec d’enregistrement essayés dans un navigateur avec des agents simulés. Aucun appel LLM réel.
- Limites : le choix des agents entre plusieurs équipes dépend du modèle et n’a pas été essayé avec de vrais agents. Les équipes restent dans le navigateur : la commande `team` lance toujours un seul agent, mais reprend une session web avec ses équipes. Deux onglets ouverts en même temps peuvent écraser leurs modifications de configuration, comme avant.

## 15 équipes professionnelles — 1er janvier 2027

- `src/default-teams.ts` contient 15 équipes et 62 agents, chacun avec ses instructions. Les principes communs sont recopiés dans chaque équipe, pour rester visibles et modifiables.
- Une équipe gagne un nom français, des livrables et des critères de réussite. Livrables et critères sont validés par le serveur, transmis aux agents comme des repères et gardés dans l’historique.
- Huit équipes remplacent celles de la première bibliothèque (`replaces`) : mise à jour sur place si l’ancienne est intacte, ajout à côté si elle a été modifiée, rien si elle a été supprimée.
- Les icônes demandées sont représentées par des emojis, comme dans le reste de l’interface.
- Vérifications : 229 tests simulés et typecheck réussis ; mise à jour, rechargement, cartes, recherche, filtre et demande essayés dans un navigateur avec des agents simulés. Aucun appel LLM réel.
- Limite : les instructions collectives ajoutent environ 1 600 caractères à chaque appel d’agent.

## Tech Team — 1er janvier 2027

- 16e équipe prédéfinie : six agents polyvalents pour créer des logiciels de qualité, avec ou sans IA. D’abord nommée Semantic Chunking Team ; une équipe chargée sous ce nom et non modifiée est mise à jour sur place.
- Vérifications : 229 tests simulés et typecheck réussis. Aucun appel LLM réel.

## Assigner une équipe à un projet — 1er janvier 2027

- L’action existait dans la rubrique Équipes du projet, mais se voyait mal. Elle est maintenant aussi sur chaque carte d’équipe, en haut de la fiche d’une équipe (cases à cocher, enregistrées tout de suite) et à la création d’un projet.
- La recherche d’un choix place d’abord les noms qui commencent par le texte saisi.
- Vérifications : 229 tests simulés et typecheck réussis ; les trois parcours, le retrait et le rechargement essayés dans un navigateur.

## Tech Team complétée — 1er janvier 2027

- Quatre agents de plus : Software Architect, UX/UI Designer, Code Reviewer et Release Manager. Seul le rôle Release Manager manquait : c’est le 25e rôle prédéfini. UX/UI Designer utilise le rôle UX Designer, avec des consignes qui couvrent l’interface visuelle.
- Software Engineer n’est pas ajouté : Full Stack Engineer fait déjà ce travail.
- Les ajouts rejoignent une fois l’équipe déjà chargée (`added` dans `src/default-teams.ts`), sans toucher au reste.
- Vérifications : 230 tests simulés et typecheck réussis. Aucun appel LLM réel.

## Consoles et activité dans le suivi — 2 janvier 2027

- Les consoles Codex et Claude quittent le panneau de droite pour le suivi de chaque demande, y compris les demandes passées. Un indicateur tourne pendant l’exécution.
- Le suivi ajoute l’heure des messages, la mission en cours et le dernier signe reçu de la CLI. Les consoles reprennent les événements techniques utiles, jusqu’ici visibles seulement dans Debug. Tout est calculé dans le navigateur, à partir des événements déjà transmis.
- Vérifications : 232 tests simulés et typecheck réussis ; exécution, arrêt, rechargement et petite largeur essayés dans un navigateur avec des agents simulés. Aucun appel LLM réel.

## Fournisseur remplacé rendu visible — 2 janvier 2027

- Un serveur lancé sans Codex, ou sans Claude, confie tous les agents au fournisseur restant. L’interface affichait pourtant le fournisseur configuré. Elle indique désormais le remplacement sous le nom de chaque agent concerné et au-dessus de la saisie, avec la façon de rétablir les deux.
- Cas rencontré : `ORCHEFLOW_PROVIDERS = "Claude"`, posée pour un essai, restait active dans le terminal. Le serveur la nomme maintenant au démarrage.
- Vérifications : 234 tests simulés et typecheck réussis, dont un essai de chaque agent de Tech Team vers son fournisseur ; affichage contrôlé dans un navigateur. Aucun appel LLM réel.

## Construire une demande pas à pas — 2 janvier 2027

- La saisie propose un mode Libre et un mode Guidé. `web/prompt-templates.js` définit 25 types de projet ; `web/prompt-model.js` valide les réponses et écrit le prompt sans appel de modèle ; `web/prompt-builder.js` affiche le formulaire, l’aperçu et la gestion des modèles. Aucune dépendance ajoutée.
- Le prompt obtenu part par le même chemin qu’un message libre. Le serveur ne fait que servir les trois fichiers.
- Les réponses durables sont reproposées dans le projet. Une valeur reprise des instructions ou de la mémoire n’est pas recopiée, pour suivre leurs modifications.
- Vérifications : 245 tests simulés, dont 11 nouveaux, et typecheck réussis ; saisie, modification du prompt, envoi, réutilisation, préremplissage, modèles personnels, rechargement et petite largeur essayés dans un navigateur avec des agents simulés. Aucun appel LLM réel.
- Limites : l’affichage du formulaire n’a pas de test automatisé. L’effet des prompts sur de vrais agents n’a pas été essayé. Un serveur déjà lancé doit être redémarré pour proposer le mode Guidé.

## Recommander une équipe — 2 janvier 2027

- `web/team-recommender.js` tire de la demande des compétences pondérées, classe toutes les équipes et compose au besoin une équipe sur mesure. Le calcul est déterministe, sans appel de modèle. `web/team-advisor.js` affiche le bandeau et la fenêtre de choix.
- Les compétences (`skills`) relient les rôles, les mots de la demande et les modèles de formulaire, qui portent leurs besoins (`skills`) et leurs mots de reconnaissance (`detect`).
- Une équipe convient si elle couvre au moins 70 % du besoin et toutes les compétences indispensables. Sinon, une composition est proposée. Aucune équipe ni aucun agent n’est créé ou modifié sans action de l’utilisateur.
- Les préférences de fournisseur par compétence (`config.skillProviders`) sont vides au départ et ne modifient aucun agent existant.
- Une équipe choisie dans une conversation indépendante est gardée dans `plannedTeam`, puis associée au projet lors de l’envoi.
- Vérifications : tests du moteur, 255 tests réussis au total, parcours complet dans le navigateur avec des agents simulés.
- Limites : l’affichage n’a pas de test automatisé. Aucun essai avec de vrais agents. Un serveur déjà lancé doit être redémarré.

## Assistant multimétier — 2 janvier 2027

- Le mode Guidé demande le domaine, le métier (facultatif), puis la mission. `web/professions.js` relie 13 domaines et leurs métiers à 25 modèles génériques ; aucun métier n’a son propre formulaire.
- Huit modèles ajoutés : produit, projet, marketing, création artistique, entreprise, recrutement, analyse documentaire, événement. Contenu, LinkedIn, recherche, formation et automatisation ont été complétés.
- Douze rôles polyvalents (`src/business-roles.ts`), 58 rôles de métier (`src/profession-roles.ts`) et dix-neuf équipes ajoutés, soit 95 rôles et 35 équipes. Un métier sans rôle propre est couvert par un rôle existant ; la correspondance est vérifiée dans `src/ui/professions.test.js`. Ils rejoignent une fois les bibliothèques déjà enregistrées, sans toucher aux modifications de l’utilisateur.
- Les règles de finance, juridique, santé, recrutement et création (`rules`) sont écrites dans chaque demande concernée. Ce sont des consignes, pas un contrôle.
- Vérifié : typecheck, 22 fichiers de tests sans échec, parcours dans le navigateur avec des agents simulés. Aucun essai avec de vrais agents.
- Corrigé : dans une fenêtre basse, le formulaire guidé était écrasé et l’aperçu débordait sur le bouton d’envoi. Il garde maintenant une hauteur minimale et la page défile.
- Une mission peut désigner une équipe spécialisée (`team` dans `web/professions.js`). Elle passe devant les autres si elle couvre l’essentiel du besoin.

## Point d’étape et definition of done — 2 janvier 2027

- `runStatus` (`web/conversation-store.js`) calcule ce qui est fait, ce qui reste et la raison de l’arrêt ; `web/ui.js` l’affiche en permanence. Le résultat porte `stop` (raison et phrase publique), enregistré dans la session et affiché aussi dans le terminal.
- Constat sur une demande réelle : 19 éléments sur 22 satisfaits, trois restant « partiels » faute d’un contrôle humain. Chaque reprise les confiait de nouveau à un agent. Un agent peut maintenant les déclarer `manualCheck` : ils ne sont ni repris, ni présentés comme satisfaits.
- Les cycles de correction vont par défaut jusqu’à la definition of done, dans la limite du plafond d’appels, porté à 30 au plus (10 par défaut).
- Vérifié avec des agents simulés, dans les tests et le navigateur. Limites : l’usage de `manualCheck` par de vrais agents n’a pas été essayé ; l’affichage n’a pas de test automatisé ; un serveur déjà lancé doit être redémarré.
