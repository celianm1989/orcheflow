# Interface locale Orcheflow

## Accès

`npm.cmd run ui` ouvre le service local sur `http://127.0.0.1:4174/`. Démarrer le service ne lance aucun agent. Une demande envoyée depuis le navigateur peut contacter Codex et Claude avec l'authentification déjà configurée. Le POC vérifie au démarrage les installations npm Windows sous `%APPDATA%\npm`.

Pour essayer l'interface sans fournisseurs de modèles, lancez le mode de démonstration dans une autre session PowerShell.

```powershell
$env:ORCHEFLOW_UI_PORT = '4173'
npm.cmd run ui -- --demo
```

Le projet Orcheflow est proposé par défaut. Pour choisir un dossier, cliquez sur **Choisir un dossier…** et confirmez dans la fenêtre Windows. C’est celle de l’Explorateur : vous pouvez coller un chemin dans la barre d’adresse, appuyer sur Entrée, puis cliquer sur **Sélectionner un dossier**. La même fenêtre s’ouvre depuis **Nouveau projet** et **Changer de dossier…**. Le dossier est associé à la conversation indépendante active. Les conversations sauvegardent leur dossier sélectionné; les projets préconfigurés peuvent également venir de `ORCHEFLOW_PROJECTS`.

```powershell
$env:ORCHEFLOW_PROJECTS = (@{
  Orcheflow = (Get-Location).Path
  'Mon projet' = 'C:\Dev\mon-projet'
} | ConvertTo-Json -Compress)
npm.cmd run ui
```

Si un serveur tourne déjà sur ce port, redémarrez-le avec la nouvelle configuration ou lancez la nouvelle instance sur un autre port via `ORCHEFLOW_UI_PORT`.

## Projets

Un projet regroupe des conversations autour d’un même dossier, avec ses instructions, ses fichiers de référence, sa mémoire et les équipes qui lui sont associées. La barre latérale distingue les **Projets**, dépliables, et les **Conversations indépendantes**. Une conversation indépendante rejoint un projet à sa prochaine demande (voir **Demande à l’équipe**).

- **＋** à côté de **Projets** crée un projet. Le nom et le dossier sont obligatoires ; la description, l’icône, la couleur, les instructions et la mémoire se modifient ensuite dans **Paramètres**.
- Cliquer sur un projet ouvre son accueil, avec les rubriques **Conversations**, **Équipes**, **Permissions**, **Instructions**, **Fichiers**, **Mémoire** et **Paramètres**. Un message envoyé depuis l’accueil démarre une nouvelle conversation, tout comme le **＋** de la ligne du projet.
- Sur l’accueil, le panneau de droite modifie la configuration par défaut du projet : plafond d’appels et cycles de correction. Une conversation du projet suit ces réglages tant qu’elle ne choisit pas les siens (voir **Configuration des agents**).
- Une conversation de projet hérite du dossier principal. Le bouton **Utiliser** du panneau **Fichiers du dossier** choisit un sous-dossier. Le bandeau au-dessus des messages indique le projet, le dossier principal et le dossier courant. Pour utiliser un autre dossier, cliquez sur **Changer de dossier…** (en haut de la page, au-dessus des messages ou sur l’accueil) : toutes les conversations du projet suivent. Le même bouton change le dossier d’une conversation indépendante, sans toucher aux autres.
- **Déplacer**, sous chaque conversation de la liste et au-dessus de ses messages, la rattache à un projet existant ou à un nouveau projet, ou la rend indépendante, et annonce les effets avant de valider.
- **Archiver** range le projet à part et bloque ses exécutions jusqu’à **Restaurer**. **Supprimer** demande une confirmation, efface les données du projet dans Orcheflow et rend ses conversations indépendantes. Le dossier et ses fichiers ne sont jamais supprimés.

### Contexte transmis

À chaque appel d’agent, Orcheflow joint les instructions du projet (8 000 caractères au plus), sa mémoire (12 000) et les noms de ses fichiers de référence. Le contenu d’un fichier n’est joint que si la demande ou les messages récents citent son nom, reprennent un mot de ce nom ou partagent au moins deux mots de cinq lettres ou plus avec son texte. Au plus quatre extraits de 8 000 caractères partent. Le panneau **Exécution** indique ce qui a été transmis. Cette sélection compare des mots, pas le sens : si un fichier manque, citez son nom.

Les fichiers de référence sont des copies en texte UTF-8 : Markdown, TXT, JSON et code source. Un projet accepte 20 fichiers, 100 000 caractères par fichier et 400 000 au total. Ajouter un fichier de même nom remplace la copie. Les noms évoquant un secret sont refusés. Modifier le fichier d’origine ne met pas la copie à jour.

### Mémoire partagée

La mémoire est un texte libre, prérempli avec des rubriques : objectifs, décisions, contraintes, avancement, problèmes connus, prochaines étapes. Vous la modifiez dans **Paramètres**. Après chaque exécution qui donne un résultat, Orcheflow ajoute une ligne datée d’environ 300 caractères sous **État d’avancement** et garde les dix dernières, sans appel de modèle. Les autres rubriques ne se remplissent pas seules. Si la mémoire est pleine, votre texte est conservé et la ligne n’est pas ajoutée.

### Isolation

Une demande ne contient que le contexte du projet de sa conversation. Après un déplacement, les échanges réalisés dans l’ancien projet restent visibles mais ne sont plus transmis. Les échanges tenus hors de tout projet suivent la conversation. Deux projets associés au même dossier partagent les fichiers de ce dossier.

## Équipes

Un **fournisseur** (Codex ou Claude) exécute un **modèle**. Un **rôle** est un profil réutilisable. Un **agent** réunit un nom, un fournisseur, un modèle, un rôle et des instructions complémentaires. Une **équipe** réunit des agents autour d’une mission collective. Une **mission** est le travail confié à un agent pour une demande.

Les équipes forment une bibliothèque commune, dans **⚙ Configuration › Équipes**. Un projet peut en utiliser plusieurs, et une équipe peut servir dans plusieurs projets. L’association est une référence : l’équipe n’est pas copiée.

### Bibliothèque

La rubrique permet de rechercher, filtrer par catégorie, créer, ouvrir, modifier, dupliquer et supprimer une équipe. La fiche d’une équipe contient son nom, son nom français, sa description, sa mission, sa catégorie, son icône, sa couleur, ses livrables attendus, ses critères de réussite, ses instructions collectives en Markdown, ses projets et ses agents. Deux équipes ne peuvent pas porter le même nom.

Orcheflow fournit 35 équipes. Dix-neuf servent des métiers non techniques : Editorial, Marketing Strategy, Learning Design, Talent Acquisition, Business Strategy, Financial Analysis, Research & Analysis, Legal Research, Operations Excellence, Project Management, Event Planning, Social Media, Human Resources, Market Research, Sales Enablement, Customer Experience, Compliance & Risk, Travel Planning et Product Discovery. Les seize autres : Software Delivery, AI Engineering, Product Strategy, Digital Product Design, Quality Engineering, Architecture & Security, Learning Experience, Creative Studio, Technical Documentation, AI Agent Development, Rapid Prototyping, Software Modernization, Full Product Delivery, Technical Advisory, Business Process Automation et Tech Team. Leurs agents utilisent les rôles de votre bibliothèque, vos modèles par défaut, dont l’accès n’est pas vérifié, et des instructions propres à leur mission. Ces équipes se modifient, se dupliquent et se suppriment ; une équipe supprimée ne revient pas.

Huit d’entre elles remplacent les équipes de la première bibliothèque. Au chargement, une ancienne équipe intacte est mise à jour sur place : ses projets et ses conversations restent associés. Une ancienne équipe que vous avez modifiée n’est pas touchée, et la nouvelle s’ajoute à côté. Si vous aviez supprimé l’ancienne, la nouvelle n’est pas ajoutée.

Quand Orcheflow complète une équipe fournie, comme Tech Team, les nouveaux agents rejoignent une fois celle que vous avez déjà, même modifiée. Un agent dont le rôle ou le nom est déjà présent n’est pas ajouté.

Les livrables et les critères de réussite sont transmis aux agents comme des repères : une équipe ne produit que ce que la demande exige.

### Agents

La fiche d’une équipe permet d’ajouter, modifier, dupliquer, activer, désactiver et supprimer ses agents. Leur nombre n’est pas limité ; seule la taille d’une demande l’est, à 2 Mo. Plusieurs agents peuvent partager un fournisseur, un modèle ou un rôle. Si vous changez de fournisseur, un modèle incompatible est remplacé par le modèle par défaut et un message l’indique.

### Modifier ou supprimer une équipe partagée

Une modification vaut pour les prochaines exécutions de tous les projets associés, dont la fiche donne la liste. L’exécution en cours et l’historique ne changent pas. Pour une variante propre à un projet, dupliquez l’équipe et associez la copie.

Avant une suppression, Orcheflow indique les projets, les équipes par défaut et les conversations concernés, puis demande une confirmation. Les projets, les conversations, les fichiers, les productions et l’historique sont conservés. Supprimer un rôle ou un modèle utilisé indique aussi les agents concernés.

### Équipes d’un projet

Une équipe s’assigne à un projet de trois façons :

- depuis le projet : cliquez sur son nom, puis **Équipes**, et choisissez l’équipe dans **Assigner une équipe à ce projet** ;
- depuis la bibliothèque : **⚙ Configuration › Équipes**, puis **Assigner à un projet** sur la carte de l’équipe, et cochez un ou plusieurs projets ;
- à la création d’un projet, avec **Équipe assignée**.

La première équipe assignée devient l’équipe par défaut. Une équipe ajoutée ensuite ne la remplace pas : utilisez **Utiliser par défaut**, ou ajoutez-la dans une conversation.

La rubrique **Équipes** d’un projet permet aussi d’en créer une, de choisir l’équipe par défaut et de retirer une équipe sans la supprimer de la bibliothèque. Un nouveau projet reçoit l’équipe choisie dans **Général**, Software Delivery Team au départ.

### Construire une demande

La zone de saisie propose deux modes. **Libre** est le champ de texte habituel. **Guidé** affiche un formulaire selon votre mission, parmi 25 modèles. Passer de l’un à l’autre ne perd rien : chaque mode garde son contenu. Le brouillon guidé est enregistré avec la conversation ou l’accueil du projet ; le texte libre non envoyé ne survit pas au rechargement de la page.

- Les champs utiles sont affichés, les autres sont sous **Options avancées**. Seuls les champs marqués « obligatoire » doivent être remplis.
- Pour un choix technique, **Laisser les agents choisir** le place dans la section « Décisions laissées aux agents » du prompt. Un choix fait par vous y figure comme imposé.
- Le prompt se met à jour pendant la saisie, sans appel de modèle. Une section sans réponse n’apparaît pas.
- Le texte est modifiable jusqu’à l’envoi. Dès qu’il l’est, le formulaire ne le remplace plus sans votre accord. Le texte modifié est envoyé tel quel.
- Un prompt compte 8 000 caractères au plus.
- Dans la conversation, **Réutiliser ce formulaire** rouvre une demande passée avec ses réponses.

Des réponses sont proposées à partir du projet, et leur origine est indiquée sous le champ. Orcheflow cherche, dans l’ordre : vos réponses à la dernière demande guidée, les instructions, la mémoire, puis le nom et la description du projet. Dans les instructions et la mémoire, il reconnaît une ligne `Ton : direct et sobre` ou une section `## Expressions à éviter`. Il n’interprète pas le reste du texte, que les agents reçoivent de toute façon.

La demande suit ensuite le chemin habituel : mêmes équipes, mêmes permissions, mêmes limites. Le niveau d’autonomie choisi dans le formulaire est une consigne ; il n’accorde aucune permission.

### Domaine, métier et mission

Trois choix mènent au formulaire : le **domaine**, le **métier** (facultatif), puis la **mission**. Un entrepreneur peut donc préparer une publication LinkedIn sans se dire Community Manager. Les autres missions restent toujours dans la liste, et les réponses déjà saisies sont gardées.

Les métiers n’ont pas chacun leur formulaire. Une mission ouvre l’un des modèles génériques, avec son nom, ses livrables et ses règles. Par exemple, « Grille d’entretien » ouvre le modèle Recrutement. Pour « Automatisation d’un processus », les missions des métiers non techniques proposent d’abord un processus décrit par écrit ; vous pouvez demander une automatisation à la place.

Certaines règles sont toujours ajoutées à la demande. Elles sont listées en haut du formulaire :

- Finance : validation par un professionnel avant toute décision réelle.
- Juridique : préparation et analyse seulement, sources citées, validation humaine obligatoire.
- Santé : aucun diagnostic, validation par les professionnels concernés.
- Recrutement : critères liés au poste, évaluation finale par une personne.
- Création artistique : aucune image ni vidéo promise sans outil capable de la produire.

Ces règles sont des consignes données aux agents, pas un contrôle du résultat : relisez-le. Un texte modifié à la main peut les retirer. Les agents n’ont pas accès à Internet : ajoutez au projet les documents et les chiffres nécessaires. Les missions sont définies dans `web/professions.js`.

### Modèles de formulaire

**Gérer les modèles**, ou **Configuration > Formulaires**, liste les modèles. Ceux d’Orcheflow ne se modifient pas : dupliquez-les pour les adapter. Dans vos modèles, vous pouvez ajouter, retirer et ordonner les champs, et choisir leur type, leurs options, leur valeur par défaut, leur exemple et leur section dans le prompt. Vos modèles servent dans tous vos projets et restent dans ce navigateur.

### Équipe recommandée

Sous la saisie, en mode Guidé comme en mode Libre, Orcheflow recommande une équipe et la met à jour pendant que vous écrivez. Le calcul se fait dans le navigateur, sans appel de modèle. Vous pouvez l’ignorer ou la masquer : l’envoi ne dépend pas d’elle. Dans une conversation commencée, un simple lien reste affiché.

La recommandation part du type de projet, puis des mots de vos réponses : technologies, contraintes, sécurité, qualité, livrables. Elle en tire les compétences utiles et les compare aux rôles des agents actifs de toutes vos équipes, celles du projet comprises. L’équipe la plus adaptée passe devant la plus grande. Pour certaines missions, Orcheflow préfère une équipe spécialisée, comme Social Media ou Travel Planning, si elle couvre l’essentiel du besoin ; une équipe de votre projet qui convient garde la même priorité.

**Voir et adapter** ouvre trois façons de choisir :

- **Recommandation** : compétences couvertes, en partie ou manquantes, raison de chacune, agents avec leur rôle, leur fournisseur et leurs responsabilités. Les agents sans utilité repérée sont décochés. Décocher un agent ne change que la conversation.
- **Équipe existante** : toutes les équipes, de la plus à la moins adaptée.
- **Composition personnalisée** : ajoutez ou retirez des agents et des rôles, puis enregistrez une nouvelle équipe. Ses agents sont des copies, les équipes d’origine ne changent pas. Sans équipe adaptée, Orcheflow propose lui-même une composition ici ; rien n’est créé avant votre enregistrement.

Utiliser une équipe l’associe au projet de la conversation, sans ajouter de permission. Une case en fait aussi l’équipe par défaut du projet. Pour une conversation indépendante, l’association se fait à l’envoi.

Un agent existant garde son fournisseur. Pour un agent créé depuis un rôle, Orcheflow suit vos préférences de **Configuration > Général > Codex ou Claude selon la compétence**, puis les agents déjà configurés avec ce rôle, puis cherche à équilibrer les deux. Aucune préférence n’est définie au départ.

Un modèle de formulaire personnel peut préciser ses « Compétences utiles ». Sans elles, seuls les mots des réponses comptent. La reconnaissance repose sur des mots : une formulation inhabituelle peut donner une recommandation moins juste.

### Demande à l’équipe

**Équipes du projet · orchestration autonome** est le seul mode de collaboration de l’interface. Les équipes se choisissent dans un projet : lorsque vous envoyez une demande depuis une conversation indépendante, celle-ci rejoint le projet qui utilise son dossier, avec son équipe par défaut et ses permissions. Si aucun projet actif ne l’utilise, Orcheflow en crée un, avec l’équipe des nouveaux projets, sans permission d’écriture. Le panneau de droite l’annonce avant l’envoi et le sous-dossier choisi est conservé.

Une nouvelle conversation utilise l’équipe par défaut du projet. Le panneau de droite permet d’ajouter d’autres équipes du projet, d’en retirer et de décocher des agents. Le choix vaut pour la prochaine demande et reste propre à la conversation. **S’adresser à** limite la demande à un seul agent.

Les agents participants sont disponibles, pas tous appelés : celui qui analyse la demande choisit ceux dont les compétences sont nécessaires, dans la limite du plafond d’appels. Si plusieurs équipes ont le même rôle, il retient l’agent le plus adapté à la mission. Ce choix vient d’un modèle : pour l’imposer, décochez des agents ou adressez-vous à un seul.

1. Un agent analyse la demande. Orcheflow en tire une liste d’éléments : objectifs, questions, exigences, contraintes, interdictions, conditions, attentes, préférences et livrables. Une question écrite avec un point d’interrogation est ajoutée même si l’agent l’oublie. Une demande simple s’arrête à ce premier appel.
2. Les missions s’exécutent l’une après l’autre, selon leurs dépendances. Chaque agent reçoit son profil, les éléments qui le concernent, les contraintes et les résultats dont il dépend.
3. Une décision nécessaire ou un conflit entre exigences donne une question, avec son contexte et la conséquence de chaque choix. Seules les missions qui en dépendent attendent.
4. Les éléments non satisfaits sont repris jusqu’à la definition of done : tout ce qui était demandé est fait et vérifié. Le plafond d’appels et, si vous en choisissez un, le nombre de cycles de correction bornent ce travail. Orcheflow s’arrête aussi si une reprise n’améliore rien.
5. Une réponse finale réunit les résultats. Orcheflow y ajoute lui-même les points non satisfaits et les limites. La demande est alors **partiellement satisfaite**.

Le **point d’étape** reste visible sous les messages. Pendant le travail, il montre la tâche en cours, les éléments terminés, les appels utilisés, ce qui reste à faire et les étapes suivantes. À l’arrêt, il en donne la raison : travail terminé, plafond ou cycles atteints, absence de progrès, échec d’un agent, permission manquante, vérification impossible ou interruption. Une exécution antérieure à cette version affiche ses limites enregistrées.

**À contrôler par vous** réunit ce qu’aucun agent ne peut confirmer, comme un rendu visuel ou un lecteur d’écran, avec le contrôle à faire. L’équipe ne reprend plus ces éléments et ne les présente pas comme satisfaits. Si votre contrôle révèle un défaut, décrivez-le dans un nouveau message. C’est l’agent qui classe un élément ainsi : son jugement peut être discuté.

**Détail des éléments** donne le statut de chaque élément. « Contrôlé par » désigne un autre agent que l’auteur du travail. « Selon » désigne l’auteur lui-même : c’est une déclaration, pas une vérification.

Le plafond est de 10 appels par défaut, et de 30 au plus. Une recherche dans le projet compte comme un appel.

### Signaler et corriger un bug

Dans un dépôt Git, décrivez le symptôme. Il n’est pas nécessaire de nommer un fichier.

1. L’agent cherche du texte et ouvre des passages du projet, en lecture seule.
2. Orcheflow copie le projet dans le dossier temporaire, avec vos modifications locales et vos fichiers non suivis. Les fichiers ignorés par Git, les liens et les fichiers de secrets n’y sont pas.
3. L’agent écrit un test qui reproduit le bug. Orcheflow le lance et vérifie qu’il échoue avec le message annoncé. Ce test est ensuite figé.
4. L’agent corrige. Orcheflow relance le même test, puis les scripts `test`, `typecheck`, `build` et le démarrage.
5. **Changements proposés** affiche le diff à côté des vérifications. **Appliquer ce fichier** écrit un seul fichier dans votre dossier, **Tout appliquer** les écrit tous et **Refuser la proposition** laisse votre dossier intact.

Si vous avez modifié un fichier depuis le début de la demande, Orcheflow signale un conflit et garde votre version. Les vérifications portent sur la proposition entière : après une application partielle, relancez vos tests. Sans échec avant et réussite après, le correctif est présenté comme non prouvé.

Les autres réalisations dans un dépôt Git passent aussi par une copie et une proposition. Hors d’un dépôt Git, les agents écrivent directement dans le dossier, et le test de reproduction n’est pas créé.

Une proposition survit à l’arrêt du serveur : voir la section suivante. Une copie laissée par un serveur arrêté est supprimée du dossier temporaire après 7 jours, à la prochaine demande qui crée une copie.

Pour essayer, créez une copie de la démo qui contient un défaut de persistance, puis choisissez ce dossier dans un projet :

```powershell
node demos/persistence-bug/prepare.js C:\Temp\courses-bug
```

### Un seul abonnement

Claude Code ou Codex CLI suffit. Si une seule des deux est installée, elle reçoit toutes les étapes, avec son modèle par défaut pour les agents configurés sur l’autre. Un agent nommé d’après le fournisseur absent est alors renommé pour cette exécution, par exemple « Claude (remplace Codex) ». Pour n’utiliser qu’un fournisseur alors que les deux sont installés :

```powershell
$env:ORCHEFLOW_PROVIDERS = "Claude"
npm.cmd run ui
```

Cette variable reste active dans ce terminal pour tous les lancements suivants. Tant qu’un fournisseur en remplace un autre, l’interface l’affiche au-dessus de la saisie et sous le nom de chaque agent concerné. Pour retrouver les deux fournisseurs, arrêtez le serveur avec Ctrl + C, puis, dans le même terminal :

```powershell
Remove-Item Env:ORCHEFLOW_PROVIDERS
npm.cmd run ui
```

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

Si le budget est épuisé, si une permission manque ou si l’exécution est interrompue, le travail est conservé dans la copie, ou dans le dossier hors d’un dépôt Git. **Reprendre le travail** relance la demande à partir des éléments restants, sans nouvelle analyse, avec un nouveau plafond d’appels. Lancez Orcheflow depuis un terminal ordinaire. Lancé depuis une session Claude Code, il peut en hériter des permissions plus strictes : Claude refuse alors toute écriture, et un avertissement s’affiche au démarrage.

Pour un bug, l’interaction dans la page est testée si l’agent écrit un test qui la couvre. Sinon, seul le chargement de la page l’est.

### Projets existants

Au premier chargement, les agents de chaque projet sont rangés dans une équipe de la bibliothèque qui porte le nom du projet et devient son équipe par défaut. Les identifiants, rôles, modèles, instructions, conversations et réglages sont conservés. Un projet sans agents enregistrés reçoit une équipe avec un agent **Codex** et un agent **Claude**. La reprise n’a lieu qu’une fois et l’ancienne liste d’agents reste dans les données du projet, sans être utilisée. Un serveur démarré avant cette version ne convient plus à l’interface : redémarrez-le.

### Anciennes conversations

Les modes Dialogue, Dialogue autonome, **Proposition, critique et révision** et Produit autonome n’existent plus dans l’interface. Les conversations qui les ont utilisés restent lisibles : réponses, questions, critères, vérifications et erreurs. Une nouvelle demande dans l’une d’elles est confiée à l’équipe. Un dossier `.orcheflow` laissé dans un projet par le mode Produit autonome ne sert plus ; vous pouvez le supprimer.

En ligne de commande, `npm.cmd start -- "Votre tâche"` garde l’enchaînement proposition, critique et révision.

## Configuration des agents

Le bouton **⚙ Configuration**, en bas de la barre latérale, ouvre quatre rubriques : **Général** (limites par défaut, équipe d’un nouveau projet), **Rôles**, **Modèles** et **Équipes**. Tout est enregistré dans `localStorage`, clé `orcheflow.config.v1`, et `orcheflow.teams.v1` pour les équipes.

### Rôles

Un rôle contient un nom, une catégorie, une description courte et des instructions en Markdown. Il ne dépend d’aucun fournisseur : Codex et Claude peuvent prendre le même. Orcheflow fournit 95 rôles, classés par catégorie, dont un grand nombre pour des métiers non techniques, tous modifiables. La rubrique permet de rechercher, filtrer par catégorie, créer, modifier, dupliquer et supprimer. Deux rôles ne peuvent pas porter le même nom. Un rôle supprimé ne revient pas au démarrage. Un nouveau rôle fourni par Orcheflow s’ajoute une fois à une bibliothèque existante, sauf si un de vos rôles porte déjà ce nom. Si un rôle est utilisé, Orcheflow liste ses usages et demande un rôle de remplacement.

Les profils fournis suivent tous le même plan : mission, expertises, responsabilités, informations nécessaires, méthode de travail, livrables, critères de qualité et limites. Dans la fiche d’un rôle, **Aperçu** affiche les titres, les listes, le gras et le code en ligne ; les autres marques Markdown restent en texte.

Quand Orcheflow améliore un profil fourni, votre bibliothèque le reçoit seulement si vous n’avez jamais modifié ce rôle. Sinon, votre version reste en place. **Restaurer les instructions d’origine** apparaît alors dans sa fiche et demande une confirmation. Le nom, la catégorie et la description que vous avez choisis sont conservés.

Orcheflow ajoute lui-même à chaque agent des instructions communes : autonomie, collaboration, communication, qualité, simplicité et sécurité. Elles se trouvent dans `src/agent-role.ts` et ne sont pas répétées dans les profils.

### Ordre des instructions transmises

1. Contraintes et outils autorisés pour l’appel.
2. Instructions communes, puis règle qui subordonne le rôle à ces contraintes.
3. Règle d’emploi des consignes du projet.
4. Mission de l’étape et format de réponse attendu.
5. Données en JSON : mission et instructions de l’équipe, profil du rôle, instructions de l’agent, consignes et contexte du projet, demande avec les échanges utiles, critères d’acceptation s’il y en a, puis productions des autres agents.

Les rôles saisis en texte libre dans les versions précédentes sont repris une fois. « Ingénieur développeur » devient **Développeur Full Stack** ; les autres textes inconnus deviennent des rôles personnalisés.

### Modèles

La liste est locale, et son contenu ne prouve pas que votre abonnement donne accès à un modèle. Un modèle refusé par le fournisseur fait échouer l’exécution.

- **Codex** : la CLI fournit son catalogue avec `codex debug models`, sans génération. Orcheflow l’importe une fois, puis sur demande avec **Actualiser depuis la CLI**. Le réglage initial reste `gpt-6.2-sol`.
- **Claude** : la CLI ne fournit pas de liste. Orcheflow propose les alias documentés `opus`, `sonnet`, `haiku` et `fable`. Vous pouvez ajouter un identifiant complet. Le réglage initial est le modèle par défaut du fournisseur.
- **Modèle par défaut du fournisseur** : Orcheflow ne passe aucun modèle à la CLI.

Ajouter, modifier ou retirer un modèle ne change rien chez le fournisseur ni dans la configuration globale des CLI.

### Priorité

Le rôle et le modèle se règlent pour chaque agent, dans la fiche de son équipe. Pour le plafond d’appels et les cycles de correction, le premier réglage trouvé s’applique : la conversation, puis son projet, puis **Général**. Modifier une conversation ne touche pas les autres.

### Historique

Chaque exécution garde, dans le bloc **Agents**, les équipes choisies, leur mission, leurs instructions et leurs participants, puis le rôle de chaque agent appelé, ses instructions telles qu’envoyées, le modèle demandé et le modèle utilisé. La CLI Claude indique le modèle utilisé ; `codex exec --json` ne le communique pas, et Orcheflow l’écrit. Modifier ou supprimer un rôle, un agent ou une équipe ne change pas les exécutions passées.

## Travail dans un projet

Chaque conversation garde son dossier. Chaque production reçue y reste après un arrêt ou un échec.

Une question apparaît pendant l’exécution : choix unique, choix multiples, option **Autre** ou réponse libre. Le serveur valide la réponse, l’ajoute au contexte comme donnée, puis le travail reprend sans rejouer les appels déjà effectués. **Arrêter** fonctionne aussi pendant cette attente.

### Suivi de l’avancement

Pendant une exécution, le fil de conversation affiche des messages courts au fur et à mesure : analyse, plan, relais entre agents, fichiers lus, créés ou modifiés, vérifications, problèmes, corrections et résultat. Chaque message porte son heure. Les avertissements et les erreurs ont une couleur distincte. Un indicateur tourne dans le titre tant que le travail continue ; il s’efface quand une réponse de votre part est attendue. Une fois le résultat affiché, le déroulé se replie sous **Déroulé de l’exécution** ; après un échec ou un arrêt, il reste ouvert. Il est conservé dans l’historique local, avec au plus 300 messages par demande.

Chaque message correspond à un événement réel : un événement du workflow, une vérification lancée par Orcheflow ou une ligne du flux structuré des CLI (`claude --output-format stream-json --verbose`, `codex exec --json`). Un fichier n’est annoncé comme créé ou modifié qu’après confirmation par la CLI. Sous les messages, un encadré indique la tâche en cours, l’agent, la durée et le dernier signe reçu de sa CLI. Après 30 secondes sans rien recevoir, il le signale. Aucun appel de modèle n’est ajouté. En lecture seule, les agents n’ont pas d’outil de fichiers : les messages se limitent alors surtout aux relais et aux résultats.

Les phrases intermédiaires écrites par un agent avant une action sont reprises en extrait de 220 caractères au plus. Les raisonnements, prompts, commandes, contenus de fichiers et sorties brutes ne sont pas repris. Les messages d’Orcheflow sont en anglais si la demande est en anglais, en français sinon.

Si un agent dépasse son délai ou perd la connexion à son service, Orcheflow relance l’appel au plus trois fois, après 30 s, 1 min puis 1 min 30. L’attente apparaît dans le déroulé et **Arrêter** l’interrompt. Un appel qui a commencé à modifier des fichiers n’est pas relancé.

Les **consoles Codex et Claude** se trouvent dans le suivi de chaque demande, sous les messages. Elles conservent les événements utiles à l’exploitation : démarrage, type d’activité (réflexion, commande lancée, fichiers modifiés, message reçu), silences, fermeture, code d’erreur et, lorsqu’il est connu, résultat de la demande d’arrêt du processus. Les consoles n’affichent pas les prompts, sorties brutes du CLI, secrets ou causes originales des erreurs. Les événements restent associés à la conversation dans le stockage local du navigateur.

Une ligne répétée à la suite est comptée (×3). Le contenu des commandes n’est pas affiché. Sous chaque agent, **Debug** détaille l’appel : démarrage du processus, accès, délai, taille du prompt, événements de la CLI, absence de sortie par tranches de 30 secondes, reconnexions, leur cause classée et le code HTTP éventuel, motif d’arrêt et code de fermeture. **Copier le diagnostic** copie les consoles et le debug de cette exécution. Seuls des mesures et des libellés connus y figurent, jamais les prompts, réponses ou messages d’erreur bruts.

Les cycles de correction se choisissent entre 0 et 3, ou **Jusqu’à la definition of done** (par défaut). Dans ce cas, seuls le plafond d’appels et l’absence de progrès arrêtent les corrections. Les scripts npm sont du code du projet et s’exécutent sous votre compte Windows : n’autorisez leur lancement que dans un dossier de confiance.

Chaque appel d’agent dispose de 10 minutes. Au dépassement, l’appel est relancé seulement s’il n’a pas commencé à modifier le projet. Sinon, l’exécution s’arrête et les fichiers déjà modifiés restent en place. Pour changer le délai des appels avec écriture, par exemple à 15 minutes, définissez la variable avant de démarrer le serveur. Une valeur invalide empêche son démarrage.

```powershell
$env:ORCHEFLOW_WRITE_TIMEOUT_MS = '900000'
npm.cmd run ui
```

Un nouveau message transmet un résumé borné des trois derniers tours de la conversation active. Les productions intermédiaires restent consultables localement, mais ne sont pas toutes renvoyées aux agents. Le panneau **Exécution** suit la progression et **Arrêter** demande l'annulation.

Le bandeau affiche le chemin complet. Le navigateur envoie l’identifiant du projet et le chemin relatif du sous-dossier sélectionné. Le serveur résout et vérifie le chemin canonique avant de lancer les CLI dans ce dossier. Le serveur écoute uniquement sur 127.0.0.1 et contrôle l’origine des demandes de sélection, de fichier et d’exécution. Les restrictions CLI et le transport UTF-8 sur stdin restent actifs. Enregistrez uniquement des dépôts de confiance, car les réserves sur les politiques et hooks continuent de s’appliquer.

## Verrou d’un projet

Le serveur garde un verrou par chemin réel de projet. Une autre exécution du même projet est refusée avant tout appel; les exécutions sur des projets distincts peuvent continuer. Si un processus d’écriture n’a jamais démarré ou si sa fermeture est confirmée, le verrou est libéré. Si la fermeture reste incertaine, le projet demeure verrouillé jusqu'au redémarrage du serveur Orcheflow. Le verrou est en mémoire et ne survit pas à un redémarrage.

## Contenu transmis aux agents

À chaque demande, Orcheflow lit le projet et transmet aux agents :

- la liste des fichiers, limitée à 300 noms ;
- les documents de présentation à la racine, par exemple `README.md`, `PROJECT_STATE.md` ou `package.json` ;
- les fichiers dont le nom apparaît dans vos messages, par exemple « relis `src/panier.ts` ».

Au plus 8 extraits sont envoyés, avec 8 000 caractères par fichier et 32 000 au total. Le panneau **Exécution** affiche les extraits transmis. S’il manque un fichier à un agent en lecture seule, nommez-le dans le message suivant.

Les fichiers commençant par un point, les dépendances, les dossiers de build, les liens symboliques et les noms évoquant un secret (`password`, `token`, `credential`, `.pem`, etc.) sont exclus. Ce filtre porte sur les noms. Un secret écrit dans un fichier ordinaire n'est pas détecté, et `.gitignore` n'est pas lu.

Sans permission d’écriture, l’équipe produit une réponse ou une proposition. Ni le choix d’un projet, ni un message, ni l’historique n’accordent cette permission. Pour une mission de réalisation, Claude reçoit `--restricted`, `--safe-mode`, `--strict-mcp-config`, les outils `Read,Edit,Write,Glob,Grep` et `--permission-mode acceptEdits` ; Codex reçoit `--sandbox workspace-write`. Aucun outil de commande ou réseau n’est nommé. Les politiques administrées, limites Windows et capacités résiduelles restent applicables ou non observables selon l’installation.

## Passer du web au terminal

Chaque demande à l’équipe est une **session**, enregistrée par Orcheflow dans `%USERPROFILE%\.orcheflow\sessions\<identifiant>`. Le web et le terminal lisent la même session et les mêmes permissions. Pour un autre emplacement, définissez `ORCHEFLOW_HOME` avec la même valeur pour les deux.

La session garde la demande, le dossier, les agents, leur équipe et leur fournisseur, les décisions, les missions, les vérifications, le diff et l’état de chaque fichier. Elle contient aussi le contenu des fichiers proposés. Rien n’est supprimé automatiquement : pour effacer une session, supprimez son dossier.

Depuis le dossier d’Orcheflow, en remplaçant le chemin par celui de votre projet :

```powershell
npm.cmd run team -- list --project "C:\chemin\du\projet"
npm.cmd run team -- show <session>
npm.cmd run team -- checks <session>
npm.cmd run team -- diff <session>
npm.cmd run team -- apply <session> chemin/du/fichier.js
npm.cmd run team -- resume <session>
npm.cmd run team -- start "Votre demande" --project "C:\chemin\du\projet"
```

Le début de l’identifiant suffit. `refuse` refuse ce qui n’est pas appliqué, `permissions` affiche ou change les permissions du dossier, et `help` donne toutes les options. Dans le terminal, l’équipe compte un agent, **Développeur Full Stack**, confié à la première CLI disponible ou à celle de `--provider`. Une reprise garde les agents de la session. `npm.cmd start -- "Votre tâche"` ne change pas.

- **Consulter** ne relance ni modèle, ni test, et reste possible pendant qu’une autre fenêtre travaille. Écrire attend la fin de son travail.
- **Un arrêt brutal** laisse la mission en cours **interrompue**. Ce que l’agent écrivait depuis le dernier enregistrement, fait après chaque mission et chaque vérification, est perdu. **Reprendre** repart d’une nouvelle copie, sans refaire l’analyse ni le test déjà établis.
- **Un fichier déjà appliqué** n’est jamais réécrit, même si vous l’avez modifié depuis. Un fichier que vous avez modifié avant la reprise garde votre version, qui devient le nouveau départ.
- Dans le web, une session commencée ailleurs figure sous **Autres sessions de ce poste**, dans la barre latérale. L’ouvrir crée une conversation, et un projet si aucun ne correspond à ce dossier. Supprimer une conversation ne supprime pas sa session.

Pour essayer ce parcours sans appeler de modèle, préparez une copie de la démo puis lancez l’interface avec des agents simulés, qui écrivent de vrais fichiers :

```powershell
node demos/persistence-bug/prepare.js "$env:TEMP\orcheflow-relais"
$env:ORCHEFLOW_PROJECTS = @{ Liste = "$env:TEMP\orcheflow-relais" } | ConvertTo-Json -Compress
$env:ORCHEFLOW_UI_PORT = "4190"
npm.cmd run ui -- --demo-bug
```

## Conversations enregistrées et dossiers

Les conversations et les projets sont automatiquement conservés dans `localStorage` du navigateur sur cette machine, sous des clés distinctes de la configuration. Chaque entrée garde son titre (dérivé de la première demande, sans appel de modèle), ses dates, ses réglages, son dossier, ses tours, les réponses et productions intermédiaires reçues, les questions/réponses, les résultats et les états d’exécution. La liste est triée par dernière activité et peut être filtrée. Les titres s’affichent sur deux lignes au plus, sans marques Markdown; les boutons ✎ et ✕ à droite de chaque titre renomment ou suppriment la conversation. Supprimer une conversation ne touche jamais au dossier de projet. Le stockage est propre au profil du navigateur; vider les données du site ou une limite de quota peut le supprimer ou empêcher de nouvelles sauvegardes. Aucun secret d’authentification n’est stocké.

Après un redémarrage, les dossiers associés sont réenregistrés par leur chemin local. Si un dossier n’existe plus, la conversation reste consultable, son envoi est bloqué et l’interface propose de choisir un dossier accessible. Une exécution sauvegardée comme active au moment de la fermeture devient **interrompue** au prochain chargement; elle n’est jamais relancée automatiquement. Les échanges précédents sont réutilisés sous forme bornée (jusqu’aux trois derniers tours); les productions intermédiaires restent consultables dans la conversation, sans être toutes répétées aux agents.

Le bandeau affiche le chemin complet de travail de la conversation. Le panneau **Fichiers du dossier** liste les dossiers et fichiers, développe les sous-dossiers à la demande, fournit le fil d’Ariane, et peut changer le dossier courant vers un sous-dossier. **Nouveau dossier** ne crée qu’un seul sous-dossier au niveau courant. **Ouvrir le dossier** lance l’Explorateur Windows. Le panneau peut être replié. Une comparaison bornée de l’arborescence avant et après chaque exécution affiche les fichiers ajoutés ou dont la taille/date a changé; une modification système externe se voit avec **Actualiser**.

Les API de fichiers n’acceptent que des chemins relatifs à la racine enregistrée. Le serveur résout les chemins canoniques et refuse les sorties de cette racine, y compris via un lien symbolique ou une jonction; les liens ne sont pas parcourus dans l’arborescence. Les noms de dossiers créés sont validés pour Windows. Les CLI reçoivent comme répertoire de travail le dossier courant de la conversation. Travailler dans un sous-dossier ne modifie pas les permissions du projet ; changer le dossier principal les retire.
