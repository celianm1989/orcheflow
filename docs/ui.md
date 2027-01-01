# Interface locale Orcheflow

## Accès

`npm.cmd run ui` ouvre le service local sur `http://127.0.0.1:4174/`. Démarrer le service ne lance aucun agent. Une demande envoyée depuis le navigateur peut contacter Codex et Claude avec l'authentification déjà configurée. Le POC vérifie au démarrage les installations npm Windows sous `%APPDATA%\npm`.

Pour essayer l'interface sans fournisseurs de modèles, lancez le mode de démonstration dans une autre session PowerShell.

```powershell
$env:ORCHEFLOW_UI_PORT = '4173'
npm.cmd run ui -- --demo
```

Le projet Orcheflow est proposé par défaut. Pour choisir un dossier, cliquez sur **Choisir un dossier…** et confirmez dans le sélecteur Windows. Il est associé à la conversation indépendante active. Les conversations sauvegardent leur dossier sélectionné; les projets préconfigurés peuvent également venir de `ORCHEFLOW_PROJECTS`.

```powershell
$env:ORCHEFLOW_PROJECTS = (@{
  Orcheflow = (Get-Location).Path
  'Mon projet' = 'C:\Dev\mon-projet'
} | ConvertTo-Json -Compress)
npm.cmd run ui
```

Si un serveur tourne déjà sur ce port, redémarrez-le avec la nouvelle configuration ou lancez la nouvelle instance sur un autre port via `ORCHEFLOW_UI_PORT`.

## Projets

Un projet regroupe des conversations autour d’un même dossier, avec ses instructions, ses fichiers de référence, sa mémoire et ses réglages d’agents. La barre latérale distingue les **Projets**, dépliables, et les **Conversations indépendantes**. Les conversations créées avant cette version restent indépendantes et inchangées.

- **＋** à côté de **Projets** crée un projet. Le nom et le dossier sont obligatoires ; la description, l’icône, la couleur, les instructions et la mémoire se modifient ensuite dans **Paramètres**.
- Cliquer sur un projet ouvre son accueil, avec les rubriques **Conversations**, **Agents**, **Instructions**, **Fichiers**, **Mémoire** et **Paramètres**. Un message envoyé depuis l’accueil démarre une nouvelle conversation, tout comme le **＋** de la ligne du projet.
- Sur l’accueil, le panneau **Équipe d’agents** modifie la configuration par défaut du projet : mode, rôles, modèles, fournisseur de chaque étape et limites. Une conversation du projet suit ces réglages tant qu’elle ne choisit pas les siens (voir **Configuration des agents**).
- Une conversation de projet hérite du dossier principal. Le bouton **Utiliser** du panneau **Fichiers du dossier** choisit un sous-dossier. Le bandeau au-dessus des messages indique le projet, le dossier principal et le dossier courant. Pour utiliser un autre dossier, cliquez sur **Changer de dossier…** (en haut de la page, au-dessus des messages ou sur l’accueil) : toutes les conversations du projet suivent. Le même bouton change le dossier d’une conversation indépendante, sans toucher aux autres.
- **Déplacer**, sous chaque conversation de la liste et au-dessus de ses messages, la rattache à un projet existant ou à un nouveau projet, ou la rend indépendante, et annonce les effets avant de valider.
- **Archiver** range le projet à part et bloque ses exécutions jusqu’à **Restaurer**. **Supprimer** demande une confirmation, efface les données du projet dans Orcheflow et rend ses conversations indépendantes. Le dossier et ses fichiers ne sont jamais supprimés.

### Contexte transmis

À chaque appel d’agent, dans tous les modes, Orcheflow joint les instructions du projet (8 000 caractères au plus), sa mémoire (12 000) et les noms de ses fichiers de référence. Le contenu d’un fichier n’est joint que si la demande ou les messages récents citent son nom, reprennent un mot de ce nom ou partagent au moins deux mots de cinq lettres ou plus avec son texte. Au plus quatre extraits de 8 000 caractères partent. Le panneau **Exécution** indique ce qui a été transmis. Cette sélection compare des mots, pas le sens : si un fichier manque, citez son nom.

Les fichiers de référence sont des copies en texte UTF-8 : Markdown, TXT, JSON et code source. Un projet accepte 20 fichiers, 100 000 caractères par fichier et 400 000 au total. Ajouter un fichier de même nom remplace la copie. Les noms évoquant un secret sont refusés. Modifier le fichier d’origine ne met pas la copie à jour.

### Mémoire partagée

La mémoire est un texte libre, prérempli avec des rubriques : objectifs, décisions, contraintes, avancement, problèmes connus, prochaines étapes. Vous la modifiez dans **Paramètres**. Après chaque exécution qui donne un résultat, Orcheflow ajoute une ligne datée d’environ 300 caractères sous **État d’avancement** et garde les dix dernières, sans appel de modèle. Les autres rubriques ne se remplissent pas seules. Si la mémoire est pleine, votre texte est conservé et la ligne n’est pas ajoutée.

### Isolation

Une demande ne contient que le contexte du projet de sa conversation. Après un déplacement, les échanges réalisés dans l’ancien projet restent visibles mais ne sont plus transmis. Les échanges tenus hors de tout projet suivent la conversation. Deux projets associés au même dossier partagent les fichiers de ce dossier.

## Équipe d’un projet

Un **fournisseur** (Codex ou Claude) exécute un **modèle**. Un **rôle** est un profil réutilisable de la bibliothèque globale. Un **agent** réunit, dans un seul projet, un nom, un fournisseur, un modèle, un rôle et des instructions complémentaires. Une **mission** est le travail confié à un agent pour une demande.

### Agents

La rubrique **Agents** d’un projet permet de créer, modifier, dupliquer, activer, désactiver et supprimer ses agents, 20 au plus. Plusieurs agents peuvent partager un fournisseur, un modèle ou un rôle. Le modèle proposé dépend du fournisseur : si vous changez de fournisseur, un modèle incompatible est remplacé par le modèle par défaut et un message l’indique. Les agents sont enregistrés avec le projet, clé `orcheflow.projects.v1`.

Supprimer un agent conserve les conversations et ses productions. Supprimer un rôle ou un modèle utilisé demande une confirmation et indique les agents concernés.

### Demande à l’équipe

Le mode **Équipe du projet · orchestration autonome** est réservé aux conversations d’un projet. Tous les agents actifs participent, sauf si vous en décochez dans le panneau de droite. **S’adresser à** limite la demande à un seul agent.

1. Un agent analyse la demande. Orcheflow en tire une liste d’éléments : objectifs, questions, exigences, contraintes, interdictions, conditions, attentes, préférences et livrables. Une question écrite avec un point d’interrogation est ajoutée même si l’agent l’oublie. Une demande simple s’arrête à ce premier appel.
2. Les missions s’exécutent l’une après l’autre, selon leurs dépendances. Chaque agent reçoit son profil, les éléments qui le concernent, les contraintes et les résultats dont il dépend.
3. Une décision nécessaire ou un conflit entre exigences donne une question, avec son contexte et la conséquence de chaque choix. Seules les missions qui en dépendent attendent.
4. Les éléments non satisfaits sont repris, dans la limite des cycles de correction et du plafond d’appels. Orcheflow s’arrête si une reprise n’améliore rien.
5. Une réponse finale réunit les résultats. Orcheflow y ajoute lui-même les points non satisfaits et les limites. La demande est alors **partiellement satisfaite**.

**Suivi de la demande** donne le statut de chaque élément. « Contrôlé par » désigne un autre agent que l’auteur du travail. « Selon » désigne l’auteur lui-même : c’est une déclaration, pas une vérification.

Le plafond est de 6 appels par défaut. Une équipe de trois agents ou plus avec des corrections peut demander 8 ou 12 appels.

### Écriture

La rubrique **Permissions** du projet règle trois accords, tous désactivés au départ et confirmés un par un :

- **Créer et modifier les fichiers** du dossier de travail ;
- **Installer les dépendances** avec `npm install` ;
- **Lancer les scripts et vérifier le démarrage** : `test`, `typecheck`, `build`, puis un démarrage réel de quelques instants.

Ils valent pour les prochaines demandes à l’équipe, dans ce seul dossier. Changer de dossier les retire. Le rôle d’un agent n’en accorde aucun. Git, le réseau et les commandes ne sont jamais donnés aux agents : Orcheflow lance lui-même les commandes ci-dessus.

Si une demande de réalisation exige une permission absente, Orcheflow pose la question pendant l’exécution. La réponse ne vaut que pour cette demande. Vous pouvez aussi choisir des propositions, sans fichier.

### État du produit et reprise

Pour une réalisation, un texte ne suffit pas : sans fichier créé ou modifié, un élément reste **Proposé**. Il devient **Implémenté**, puis **Vérifié** quand les commandes ont réussi et qu’un autre agent que l’auteur l’a contrôlé après la dernière modification. Un échec d’installation, de script ou de démarrage est transmis à l’agent, qui corrige dans la limite des cycles.

La réponse finale porte l’un de ces titres : **Produit livré, vérifications réussies**, **Produit créé, non vérifié par une exécution**, **Réalisation inachevée** ou **Aucun fichier créé**. Orcheflow y ajoute le dossier, les prérequis, les commandes, l’adresse, les variables d’environnement et les vérifications exécutées, d’après les fichiers réels.

Si le budget est épuisé, si une permission manque ou si l’exécution est interrompue, les fichiers restent en place. **Reprendre le travail** relance la demande à partir des éléments restants, sans nouvelle analyse, avec un nouveau plafond d’appels. Lancez Orcheflow depuis un terminal ordinaire. Lancé depuis une session Claude Code, il peut en hériter des permissions plus strictes : Claude refuse alors toute écriture, et un avertissement s’affiche au démarrage.

L’interaction dans la page n’est pas testée automatiquement : seul son chargement l’est.

### Projets existants

Au premier chargement, chaque projet reçoit deux agents, **Codex** et **Claude**, avec ses rôles et modèles actuels. Les conversations déjà commencées gardent leur mode, les nouvelles utilisent l’équipe. Un mode choisi auparavant pour le projet ou dans **Général** est conservé. Les conversations indépendantes ne changent pas. Un serveur plus ancien ne propose pas les équipes : redémarrez-le.

## Configuration des agents

Le bouton **⚙ Configuration**, en bas de la barre latérale, ouvre trois rubriques : **Général** (rôles, mode et limites par défaut), **Rôles** et **Modèles**. Tout est enregistré dans `localStorage`, clé `orcheflow.config.v1`.

### Rôles

Un rôle contient un nom, une catégorie, une description courte et des instructions en Markdown. Il ne dépend d’aucun fournisseur : Codex et Claude peuvent prendre le même. Orcheflow fournit 22 rôles, tous modifiables. La rubrique permet de rechercher, filtrer par catégorie, créer, modifier, dupliquer et supprimer. Deux rôles ne peuvent pas porter le même nom. Un rôle supprimé ne revient pas au démarrage. Si un rôle est utilisé, Orcheflow liste ses usages et demande un rôle de remplacement.

Les profils fournis suivent tous le même plan : mission, expertises, responsabilités, informations nécessaires, méthode de travail, livrables, critères de qualité et limites. Dans la fiche d’un rôle, **Aperçu** affiche les titres, les listes, le gras et le code en ligne ; les autres marques Markdown restent en texte.

Quand Orcheflow améliore un profil fourni, votre bibliothèque le reçoit seulement si vous n’avez jamais modifié ce rôle. Sinon, votre version reste en place. **Restaurer les instructions d’origine** apparaît alors dans sa fiche et demande une confirmation. Le nom, la catégorie et la description que vous avez choisis sont conservés.

Orcheflow ajoute lui-même à chaque agent des instructions communes : autonomie, collaboration, communication, qualité, simplicité et sécurité. Elles se trouvent dans `src/agent-role.ts` et ne sont pas répétées dans les profils.

### Ordre des instructions transmises

1. Contraintes et outils autorisés pour l’appel.
2. Instructions communes, puis règle qui subordonne le rôle à ces contraintes.
3. Règle d’emploi des consignes du projet.
4. Mission de l’étape et format de réponse attendu.
5. Données en JSON : profil du rôle, consignes et contexte du projet, demande avec les échanges utiles, critères d’acceptation s’il y en a, puis productions des autres agents.

Les rôles saisis en texte libre dans les versions précédentes sont repris une fois. « Ingénieur développeur » devient **Développeur Full Stack** ; les autres textes inconnus deviennent des rôles personnalisés.

### Modèles

La liste est locale, et son contenu ne prouve pas que votre abonnement donne accès à un modèle. Un modèle refusé par le fournisseur fait échouer l’exécution.

- **Codex** : la CLI fournit son catalogue avec `codex debug models`, sans génération. Orcheflow l’importe une fois, puis sur demande avec **Actualiser depuis la CLI**. Le réglage initial reste `gpt-6.2-sol`.
- **Claude** : la CLI ne fournit pas de liste. Orcheflow propose les alias documentés `opus`, `sonnet`, `haiku` et `fable`. Vous pouvez ajouter un identifiant complet. Le réglage initial est le modèle par défaut du fournisseur.
- **Modèle par défaut du fournisseur** : Orcheflow ne passe aucun modèle à la CLI.

Ajouter, modifier ou retirer un modèle ne change rien chez le fournisseur ni dans la configuration globale des CLI.

### Priorité

Le panneau **Équipe d’agents** règle le rôle et le modèle de chaque agent, pour tous les modes. Les champs acceptent la saisie, les flèches, Entrée et Échap. Le premier réglage trouvé s’applique :

1. la conversation ;
2. son projet ;
3. la configuration d’Orcheflow ;
4. le modèle par défaut du fournisseur.

L’option **Par défaut : …** revient au réglage hérité. Modifier une conversation ne touche pas les autres.

### Historique

Chaque exécution garde, dans le bloc **Agents**, le rôle de chaque agent appelé, ses instructions telles qu’envoyées, le modèle demandé et le modèle utilisé. La CLI Claude indique le modèle utilisé ; `codex exec --json` ne le communique pas, et Orcheflow l’écrit. Modifier un rôle ne change pas les exécutions passées.

## Travail dans un projet

Chaque conversation garde son dossier et ses rôles. En mode **Dialogue Codex ↔ Claude**, le rôle initial de Codex est **Product Owner**, celui de Claude **Développeur Full Stack**. Les instructions du rôle choisi sont transmises à l’agent, même si les rôles sont inversés. Choisissez entre un et trois allers-retours manuels ou le mode autonome. Chaque intervention reçue reste dans la conversation après un arrêt ou un échec.

Le nombre d’allers-retours est un maximum. Si les deux agents confirment l’un après l’autre que la demande est entièrement traitée, le dialogue s’arrête et les tours restants sont indiqués **Non nécessaire**. L’avis d’un seul agent ne suffit pas. Après l’appel de Codex autorisé à écrire, Orcheflow relit le projet pour que les tours suivants voient les fichiers créés.

Le mode **Proposition, critique et révision** permet toujours de choisir le fournisseur et la consigne de chacune des trois étapes. Dans **Dialogue Codex ↔ Claude**, le réglage **Rythme du dialogue** conserve les allers-retours manuels et ajoute **Autonome · critères et questions**. Le mode autonome exige que les agents rendent des objets JSON structurés pour annoncer une action, demander une clarification ou déclarer des critères satisfaits. Il s’arrête lorsque chaque critère a une preuve, ou au plafond choisi (4, 6, 8 ou 12 appels). Au plafond, le meilleur résultat et les critères encore non satisfaits restent affichés. Les échanges ne montrent que les actions, décisions et résultats utiles.

Une question structurée apparaît pendant le flux. L’interface prend en charge les choix uniques, multiples, l’option **Autre** et les réponses libres. Une réponse est validée par le serveur, ajoutée au contexte comme donnée, puis le dialogue reprend à l’agent suivant sans rejouer les appels déjà effectués. **Arrêter** fonctionne également pendant cette attente. Le mode de dialogue autonome ne change pas les permissions : les agents n’obtiennent aucun outil de plus; l’autorisation d’écriture Codex reste ponctuelle, explicite et limitée à son premier appel si l’utilisateur la confirme.

### Suivi de l’avancement

Pendant une exécution, le fil de conversation affiche des messages courts au fur et à mesure : analyse, plan, relais entre agents, fichiers lus, créés ou modifiés, vérifications, problèmes, corrections et résultat. Les avertissements et les erreurs ont une couleur distincte. Une fois le résultat affiché, le déroulé se replie sous **Déroulé de l’exécution** ; après un échec ou un arrêt, il reste ouvert. Il est conservé dans l’historique local, avec au plus 300 messages par demande.

Chaque message correspond à un événement réel : un événement du workflow, une vérification lancée par Orcheflow ou une ligne du flux structuré des CLI (`claude --output-format stream-json --verbose`, `codex exec --json`). Un fichier n’est annoncé comme créé ou modifié qu’après confirmation par la CLI. Quand une CLI n’envoie rien pendant un appel, seul le temps écoulé avance. Aucun appel de modèle n’est ajouté. En lecture seule, les agents n’ont pas d’outil de fichiers : les messages se limitent alors surtout aux relais et aux résultats.

Les phrases intermédiaires écrites par un agent avant une action sont reprises en extrait de 220 caractères au plus. Les raisonnements, prompts, commandes, contenus de fichiers et sorties brutes ne sont pas repris. Les messages d’Orcheflow sont en anglais si la demande est en anglais, en français sinon.

Si un agent dépasse son délai ou perd la connexion à son service, Orcheflow relance l’appel au plus trois fois, après 30 s, 1 min puis 1 min 30. L’attente apparaît dans le déroulé et **Arrêter** l’interrompt. Un appel qui a commencé à modifier des fichiers n’est pas relancé.

Le panneau **Consoles des agents** conserve pour chaque tour les événements utiles à l’exploitation : démarrage, réponse reçue, durée, code d’erreur et, lorsqu’il est connu, résultat de la demande d’arrêt du processus. Les consoles n’affichent pas les prompts, sorties brutes du CLI, secrets ou causes originales des erreurs. Les événements restent associés à la conversation dans le stockage local du navigateur.

Le titre des consoles indique l’exécution affichée (date, mode, état). Sous chaque agent, **Debug** détaille l’appel : démarrage du processus, accès, délai, taille du prompt, événements de la CLI, absence de sortie par tranches de 30 secondes, reconnexions, leur cause classée et le code HTTP éventuel, motif d’arrêt et code de fermeture. **Copier le diagnostic** copie les consoles et le debug de cette exécution. Seuls des mesures et des libellés connus y figurent, jamais les prompts, réponses ou messages d’erreur bruts.

Le mode **Produit autonome** enchaîne cadrage Codex, implémentation Claude, contrôles du projet et revue Codex. Si des informations métier indispensables manquent, il regroupe les questions et s’arrête avant l’écriture. Les décisions secondaires deviennent des hypothèses documentées. Le dialogue et le workflow précédents restent disponibles.

En mode Produit autonome, Codex cadre les critères en lecture seule. Claude dispose de l’écriture dans le workspace sélectionné pour l’implémentation et les corrections regroupées. Le plafond de cycles se choisit entre 0 et 3 (2 par défaut). Orcheflow lance, dans cet ordre, les scripts `npm run test`, `npm run typecheck`, puis `npm run build` lorsqu’ils sont présents dans `package.json`; il s’arrête au premier échec et n’installe aucun package. Les erreurs de ces scripts et des extraits bornés du projet sont transmis aux agents pour la revue. Les scripts npm sont du code du projet et s’exécutent sous votre compte Windows : utilisez ce mode seulement avec un workspace de confiance.

Chaque appel d’agent dispose de 10 minutes. Au dépassement, l’appel est relancé seulement s’il n’a pas commencé à modifier le projet. Sinon, l’exécution s’arrête et les fichiers déjà modifiés restent en place. Pour changer le délai des appels avec écriture, par exemple à 15 minutes, définissez la variable avant de démarrer le serveur. Une valeur invalide empêche son démarrage.

```powershell
$env:ORCHEFLOW_WRITE_TIMEOUT_MS = '900000'
npm.cmd run ui
```

La revue donne un statut et une preuve pour chaque critère. Les anomalies bloquantes et échecs de vérification sont regroupés dans un retour à Claude. Les suggestions facultatives ne déclenchent pas de correction. La boucle s’arrête au plafond choisi ou si la même revue revient sans progrès. Si aucun blocage ne reste mais qu’un critère est déclaré non vérifiable, Orcheflow demande une seule phase de vérification manuelle et ne relance pas Claude inutilement. Le rapport affiche le cadrage, les hypothèses, les vérifications réelles, la revue, les cycles et les appels. Sans script reconnu, aucun test automatisé n’est annoncé; l’évaluation du reviewer se limite aux extraits fournis.

Dans les modes Dialogue et workflow, un nouveau message transmet un résumé borné des trois derniers tours de la conversation active. Les productions intermédiaires restent consultables localement, mais ne sont pas toutes renvoyées aux agents. Le panneau **Exécution** suit la progression et **Arrêter** demande l'annulation.

Le bandeau affiche le chemin complet. Le navigateur envoie l’identifiant du projet et le chemin relatif du sous-dossier sélectionné. Le serveur résout et vérifie le chemin canonique avant de lancer les CLI dans ce dossier. Le serveur écoute uniquement sur 127.0.0.1 et contrôle l’origine des demandes de sélection, de fichier et d’exécution. Les restrictions CLI et le transport UTF-8 sur stdin restent actifs. Enregistrez uniquement des dépôts de confiance, car les réserves sur les politiques et hooks continuent de s’appliquer.

### Fichier de relais

En mode Produit autonome, Orcheflow enregistre le passage de relais entre Codex et Claude dans `.orcheflow/runs/<id>.json`, au sein du dossier de travail. Le fichier est créé après le cadrage, juste avant la première écriture de Claude, puis mis à jour à chaque étape : cadrage et hypothèses, fichiers créés ou modifiés, état des vérifications, critères non satisfaits, anomalies bloquantes, cycles et code d’erreur éventuel. Aucun fichier n’est créé si le cadrage demande une clarification.

Orcheflow est le seul à gérer ce fichier et transmet lui-même les informations utiles à chaque agent. Codex reçoit la liste des fichiers modifiés et ses extraits de relecture les privilégient. Pour une correction, Claude reçoit le cadrage, les fichiers déjà modifiés et les seuls points bloquants. Le rapport final indique le chemin du fichier.

Après un échec ou un arrêt, le statut `interrupted` et les fichiers déjà modifiés restent consultables. Si le serveur s’arrête brutalement, le dernier statut enregistré reste affiché. La reprise automatique d’une exécution n’est pas implémentée. Les fichiers ne sont pas supprimés automatiquement; vous pouvez effacer `.orcheflow` quand aucune exécution n’est en cours.

Les fichiers modifiés sont repérés par taille et date pendant les appels d’écriture, avec les exclusions décrites plus bas et au plus 5 000 fichiers examinés. Une modification faite par un autre programme pendant un appel y figure donc aussi.

## Autorisation d'écriture Codex

Par défaut, Codex utilise le sandbox `read-only`. Pour autoriser une modification, cochez **Autoriser Codex à modifier ce projet pour ce tour**, puis confirmez le nom du projet dans la boîte de dialogue. L'autorisation est transmise par le serveur avec l'identifiant du projet et s'applique au premier appel Codex uniquement. Elle est consommée au lancement de l'appel. Tous les appels suivants, dont la synthèse, reviennent en `read-only`; Claude conserve ses restrictions sans outil. Le mode **Proposition, critique et révision** n'accepte pas cette autorisation et le mode de démonstration n'offre aucune écriture.

Pour ce seul appel, le connecteur passe `--sandbox workspace-write` et démarre dans la racine canonique du projet choisi. Aucun `--add-dir` n'est fourni. Le prompt demande d'effectuer la modification même avec le rôle Product Owner, puis d'indiquer les fichiers touchés. Le sandbox autorise directement les modifications dans son workspace : la confirmation de l'IHM constitue l'autorisation humaine pour cet appel, et Codex ne demande pas une validation séparée pour chaque fichier modifié. Les tentatives qui sortent de la portée autorisée restent régies par la politique d'approbation héritée. Le lanceur non interactif ne fournit pas de canal d'approbation manuelle pendant l'exécution; une action qui requiert une approbation peut donc échouer au lieu d'afficher une demande.

Le serveur garde un verrou par chemin réel de projet. Une autre exécution du même projet est refusée avant tout appel; les exécutions sur des projets distincts peuvent continuer. Si un processus d’écriture n’a jamais démarré ou si sa fermeture est confirmée, le verrou est libéré. Si la fermeture reste incertaine, le projet demeure verrouillé jusqu'au redémarrage du serveur Orcheflow. Le verrou est en mémoire et ne survit pas à un redémarrage.

## Contenu transmis aux agents

À chaque demande, Orcheflow lit le projet et transmet aux deux fournisseurs, dans les deux modes :

- la liste des fichiers, limitée à 300 noms ;
- les documents de présentation à la racine, par exemple `README.md`, `PROJECT_STATE.md` ou `package.json` ;
- les fichiers dont le nom apparaît dans vos messages, par exemple « relis `src/panier.ts` ».

Au plus 8 extraits sont envoyés, avec 8 000 caractères par fichier et 32 000 au total. Le panneau **Exécution** affiche les extraits transmis. Dans Dialogue, Claude n’a aucun outil et Codex reste en lecture seule sauf autorisation explicite. En mode Produit autonome, Claude a accès aux outils de fichiers limités au workspace. S'il lui manque un fichier en lecture seule, nommez-le dans le message suivant.

Les fichiers commençant par un point, les dépendances, les dossiers de build, les liens symboliques et les noms évoquant un secret (`password`, `token`, `credential`, `.pem`, etc.) sont exclus. Ce filtre porte sur les noms. Un secret écrit dans un fichier ordinaire n'est pas détecté, et `.gitignore` n'est pas lu.

Sans autorisation d’écriture, Dialogue et le workflow produisent une réponse ou une proposition. Choisir un projet seul ne donne pas de permission d’écriture, et un message ou l’historique ne peut pas l’activer. Pour Produit autonome, l’utilisateur coche et confirme l’autorisation. Claude reçoit `--restricted`, `--safe-mode`, `--strict-mcp-config`, les outils `Read,Edit,Write,Glob,Grep` et `--permission-mode acceptEdits`; aucun outil de commande ou réseau n’est nommé. Cette permission vaut pour l’implémentation et les corrections de cette exécution seulement. Orcheflow ne montre pas encore de diff. Les politiques administrées, limites Windows et capacités résiduelles restent applicables ou non observables selon l’installation.

## Conversations enregistrées et dossiers

Les conversations et les projets sont automatiquement conservés dans `localStorage` du navigateur sur cette machine, sous des clés distinctes de la configuration. Chaque entrée garde son titre (dérivé de la première demande, sans appel de modèle), ses dates, son mode et ses réglages, son dossier, ses tours, les réponses et productions intermédiaires reçues, les questions/réponses, les résultats et les états d’exécution. La liste est triée par dernière activité et peut être filtrée. Les titres s’affichent sur deux lignes au plus, sans marques Markdown; les boutons ✎ et ✕ à droite de chaque titre renomment ou suppriment la conversation. Supprimer une conversation ne touche jamais au dossier de projet. Le stockage est propre au profil du navigateur; vider les données du site ou une limite de quota peut le supprimer ou empêcher de nouvelles sauvegardes. Aucun secret d’authentification n’est stocké.

Après un redémarrage, les dossiers associés sont réenregistrés par leur chemin local. Si un dossier n’existe plus, la conversation reste consultable, son envoi est bloqué et l’interface propose de choisir un dossier accessible. Une exécution sauvegardée comme active au moment de la fermeture devient **interrompue** au prochain chargement; elle n’est jamais relancée automatiquement. Les échanges précédents sont réutilisés sous forme bornée (jusqu’aux trois derniers tours); les productions intermédiaires restent consultables dans la conversation, sans être toutes répétées aux agents.

Le bandeau affiche le chemin complet de travail de la conversation. Le panneau **Fichiers du dossier** liste les dossiers et fichiers, développe les sous-dossiers à la demande, fournit le fil d’Ariane, et peut changer le dossier courant vers un sous-dossier. **Nouveau dossier** ne crée qu’un seul sous-dossier au niveau courant. **Ouvrir le dossier** lance l’Explorateur Windows. Le panneau peut être replié. Une comparaison bornée de l’arborescence avant et après chaque exécution affiche les fichiers ajoutés ou dont la taille/date a changé; une modification système externe se voit avec **Actualiser**.

Les API de fichiers n’acceptent que des chemins relatifs à la racine enregistrée. Le serveur résout les chemins canoniques et refuse les sorties de cette racine, y compris via un lien symbolique ou une jonction; les liens ne sont pas parcourus dans l’arborescence. Les noms de dossiers créés sont validés pour Windows. Les CLI reçoivent comme répertoire de travail le dossier courant de la conversation. Le changement de dossier ne modifie pas les autorisations des agents : la case et confirmation d’écriture existantes restent nécessaires pour Codex, et le mode Produit autonome conserve son consentement existant pour Claude.
