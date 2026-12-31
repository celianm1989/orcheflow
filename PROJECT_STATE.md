# Orcheflow — État du projet

Dernière mise à jour le 31 décembre 2026. Version 0.1.0.

## Étape actuelle

**Historique local et explorateur de projet implémentés.** Les conversations et leur état sont persistés dans le profil navigateur; chaque conversation conserve son dossier et ses réglages. L’interface expose un explorateur rétractable, un fil d’Ariane et des routes serveur confinées au chemin canonique autorisé. Le mode Produit autonome et le dialogue autonome précédents sont conservés.

## Étapes validées

- **1 à 3** · Environnement, échanges entre modèles et connecteurs TypeScript.
- **4** · Orchestration séquentielle Generator–Critic–Reviser validée fonctionnellement. Le premier workflow réel a réussi le 29 décembre 2026 sur un exercice de tests unitaires et d'intégration. L'essai a confirmé la transmission du contexte et des accents. Les réserves de sécurité sont documentées.
- **5.1** · Timeout par agent, 120 s par défaut. Les tests de référence avaient réussi.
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
- Le mode Dialogue alterne Codex et Claude sur le projet sélectionné. Les titres de rôles sont modifiables, le nombre d'allers-retours est borné et chaque réponse est diffusée à l'interface dès la fin du tour.
- Orcheflow lit une sélection bornée du projet choisi et la transmet aux agents dans ses modes textuels. Claude reste sans outil dans Dialogue et le workflow. Codex peut écrire seulement après autorisation de tour dans Dialogue. L’épuisement des crédits Codex est signalé par `QUOTA_EXHAUSTED`.
- Le bouton **Choisir un dossier…** utilise le sélecteur Windows et ajoute le projet à la session locale. Les missions des rôles **Product Owner** et **Ingénieur développeur** suivent le rôle choisi. Les rôles personnalisés sont conservés par projet dans l'onglet.
- Codex reste en `read-only` par défaut. Une case et une confirmation demandent à l'utilisateur l'autorisation d'écriture pour le premier appel Codex du dialogue sur le projet sélectionné. L'appel utilise `workspace-write` sans ajouter de répertoire; les appels suivants, Claude, et le workflow en trois étapes restent en lecture seule. La consigne du premier appel demande une modification et une liste des fichiers touchés.
- Un verrou en mémoire par chemin canonique interdit deux exécutions concurrentes sur le même projet. Les projets distincts restent indépendants. Une erreur de démarrage ou une fermeture confirmée libère le verrou. Un arrêt Codex autorisé non confirmé conserve le verrou jusqu'au redémarrage du serveur et arrête le dialogue avant Claude.
- Le mode **Produit autonome** demande une seule confirmation d’écriture Claude par exécution. Codex cadre et revoit en lecture seule. Claude utilise `--safe-mode --restricted --strict-mcp-config`, les outils de fichiers `Read,Edit,Write,Glob,Grep` et `acceptEdits`, sans Bash ni outil réseau nommé. `maxCycles` est borné entre 0 et 3 (défaut 2).
- Orcheflow lance uniquement les scripts déjà déclarés `test`, `typecheck`, `build`, séquentiellement, au plus 180 s par script. Pas d’installation de dépendance ni de commande provenant du modèle. La sortie est bornée à 2 000 caractères, avec redaction partielle, et fournie au reviewer. Les scripts npm du workspace peuvent toujours exécuter du code arbitraire sous le compte de l’utilisateur.
- Le workflow produit un cadrage JSON, un rapport structuré de critères et preuves, un total d’appels, les vérifications disponibles et les limites. Il groupe les retours bloquants, ignore les suggestions facultatives, stoppe sur non-progrès et ne relance aucun appel fournisseur automatiquement.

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
