# Interface locale Orcheflow

## Accès

`npm.cmd run ui` ouvre le service local sur `http://127.0.0.1:4174/`. Démarrer le service ne lance aucun agent. Une demande envoyée depuis le navigateur peut contacter Codex et Claude avec l'authentification déjà configurée. Le POC vérifie au démarrage les installations npm Windows sous `%APPDATA%\npm`.

Pour essayer l'interface sans fournisseurs de modèles, lancez le mode de démonstration dans une autre session PowerShell.

```powershell
$env:ORCHEFLOW_UI_PORT = '4173'
npm.cmd run ui -- --demo
```

Le projet Orcheflow est proposé par défaut. Pour choisir un dossier, cliquez sur **Choisir un dossier…** et confirmez dans le sélecteur Windows. Il est associé à la conversation active. Les conversations sauvegardent leur dossier sélectionné; les projets préconfigurés peuvent également venir de `ORCHEFLOW_PROJECTS`.

```powershell
$env:ORCHEFLOW_PROJECTS = (@{
  Orcheflow = (Get-Location).Path
  'Mon projet' = 'C:\Dev\mon-projet'
} | ConvertTo-Json -Compress)
npm.cmd run ui
```

Si un serveur tourne déjà sur ce port, redémarrez-le avec la nouvelle configuration ou lancez la nouvelle instance sur un autre port via `ORCHEFLOW_UI_PORT`.

## Travail dans un projet

Chaque conversation garde son dossier et ses rôles. En mode **Dialogue Codex ↔ Claude**, le rôle initial de Codex est **Product Owner**, celui de Claude **Ingénieur développeur**. Les consignes suivent les rôles choisis, même s’ils sont inversés. Le Product Owner clarifie le besoin, définit les priorités et critères d’acceptation, puis tranche les arbitrages produit. L’ingénieur développeur évalue la faisabilité, propose une implémentation et des tests, et signale les risques techniques. Choisissez entre un et trois allers-retours manuels ou le mode autonome. Chaque intervention reçue reste dans la conversation après un arrêt ou un échec.

Le mode **Proposition, critique et révision** permet toujours de choisir le fournisseur et la consigne de chacune des trois étapes. Dans **Dialogue Codex ↔ Claude**, le réglage **Rythme du dialogue** conserve les allers-retours manuels et ajoute **Autonome · critères et questions**. Le mode autonome exige que les agents rendent des objets JSON structurés pour annoncer une action, demander une clarification ou déclarer des critères satisfaits. Il s’arrête lorsque chaque critère a une preuve, ou au plafond choisi (4, 6, 8 ou 12 appels). Au plafond, le meilleur résultat et les critères encore non satisfaits restent affichés. Les échanges ne montrent que les actions, décisions et résultats utiles.

Une question structurée apparaît pendant le flux. L’interface prend en charge les choix uniques, multiples, l’option **Autre** et les réponses libres. Une réponse est validée par le serveur, ajoutée au contexte comme donnée, puis le dialogue reprend à l’agent suivant sans rejouer les appels déjà effectués. **Arrêter** fonctionne également pendant cette attente. Le mode de dialogue autonome ne change pas les permissions : les agents n’obtiennent aucun outil de plus; l’autorisation d’écriture Codex reste ponctuelle, explicite et limitée à son premier appel si l’utilisateur la confirme.

Le panneau **Consoles des agents** conserve pour chaque tour les événements utiles à l’exploitation : démarrage, réponse reçue, durée, code d’erreur et, lorsqu’il est connu, résultat de la demande d’arrêt du processus. Les consoles n’affichent pas les prompts, sorties brutes du CLI, secrets ou causes originales des erreurs. Les événements restent associés à la conversation dans le stockage local du navigateur.

Le mode **Produit autonome** enchaîne cadrage Codex, implémentation Claude, contrôles du projet et revue Codex. Si des informations métier indispensables manquent, il regroupe les questions et s’arrête avant l’écriture. Les décisions secondaires deviennent des hypothèses documentées. Le dialogue et le workflow précédents restent disponibles.

En mode Produit autonome, Codex cadre les critères en lecture seule. Claude dispose de l’écriture dans le workspace sélectionné pour l’implémentation et les corrections regroupées. Le plafond de cycles se choisit entre 0 et 3 (2 par défaut). Orcheflow lance, dans cet ordre, les scripts `npm run test`, `npm run typecheck`, puis `npm run build` lorsqu’ils sont présents dans `package.json`; il s’arrête au premier échec et n’installe aucun package. Les erreurs de ces scripts et des extraits bornés du projet sont transmis aux agents pour la revue. Les scripts npm sont du code du projet et s’exécutent sous votre compte Windows : utilisez ce mode seulement avec un workspace de confiance.

Chaque appel d’écriture Claude (implémentation ou correction) dispose de 10 minutes; les autres appels gardent 2 minutes. Au dépassement, l’exécution s’arrête sans relance et les fichiers déjà modifiés restent en place. Pour changer ce délai, par exemple à 15 minutes, définissez la variable avant de démarrer le serveur. Une valeur invalide empêche son démarrage.

```powershell
$env:ORCHEFLOW_CLAUDE_WRITE_TIMEOUT_MS = '900000'
npm.cmd run ui
```

La revue donne un statut et une preuve pour chaque critère. Les anomalies bloquantes et échecs de vérification sont regroupés dans un retour à Claude. Les suggestions facultatives ne déclenchent pas de correction. La boucle s’arrête au plafond choisi ou si la même revue revient sans progrès. Si aucun blocage ne reste mais qu’un critère est déclaré non vérifiable, Orcheflow demande une seule phase de vérification manuelle et ne relance pas Claude inutilement. Le rapport affiche le cadrage, les hypothèses, les vérifications réelles, la revue, les cycles et les appels. Sans script reconnu, aucun test automatisé n’est annoncé; l’évaluation du reviewer se limite aux extraits fournis.

Dans les modes Dialogue et workflow, un nouveau message transmet un résumé borné des trois derniers tours de la conversation active. Les productions intermédiaires restent consultables localement, mais ne sont pas toutes renvoyées aux agents. Le panneau **Exécution** suit la progression et **Arrêter** demande l'annulation.

Le bandeau affiche le chemin complet. Le navigateur envoie l’identifiant du projet et le chemin relatif du sous-dossier sélectionné. Le serveur résout et vérifie le chemin canonique avant de lancer les CLI dans ce dossier. Le serveur écoute uniquement sur 127.0.0.1 et contrôle l’origine des demandes de sélection, de fichier et d’exécution. Les restrictions CLI et le transport UTF-8 sur stdin restent actifs. Enregistrez uniquement des dépôts de confiance, car les réserves sur les politiques et hooks continuent de s’appliquer.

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

Les conversations sont automatiquement conservées dans `localStorage` du navigateur sur cette machine. Chaque entrée garde son titre (dérivé de la première demande, sans appel de modèle), ses dates, son mode et ses réglages, son dossier, ses tours, les réponses et productions intermédiaires reçues, les questions/réponses, les résultats et les états d’exécution. La liste est triée par dernière activité et peut être filtrée, renommée ou supprimée. Supprimer une conversation ne touche jamais au dossier de projet. Le stockage est propre au profil du navigateur; vider les données du site ou une limite de quota peut le supprimer ou empêcher de nouvelles sauvegardes. Aucun secret d’authentification n’est stocké.

Après un redémarrage, les dossiers associés sont réenregistrés par leur chemin local. Si un dossier n’existe plus, la conversation reste consultable, son envoi est bloqué et l’interface propose de choisir un dossier accessible. Une exécution sauvegardée comme active au moment de la fermeture devient **interrompue** au prochain chargement; elle n’est jamais relancée automatiquement. Les échanges précédents sont réutilisés sous forme bornée (jusqu’aux trois derniers tours); les productions intermédiaires restent consultables dans la conversation, sans être toutes répétées aux agents.

Le bandeau affiche le chemin complet de travail de la conversation. Le panneau **Fichiers du projet** liste les dossiers et fichiers, développe les sous-dossiers à la demande, fournit le fil d’Ariane, et peut changer le dossier courant vers un sous-dossier. **Nouveau dossier** ne crée qu’un seul sous-dossier au niveau courant. **Ouvrir le dossier** lance l’Explorateur Windows. Le panneau peut être replié. Une comparaison bornée de l’arborescence avant et après chaque exécution affiche les fichiers ajoutés ou dont la taille/date a changé; une modification système externe se voit avec **Actualiser**.

Les API de fichiers n’acceptent que des chemins relatifs à la racine enregistrée. Le serveur résout les chemins canoniques et refuse les sorties de cette racine, y compris via un lien symbolique ou une jonction; les liens ne sont pas parcourus dans l’arborescence. Les noms de dossiers créés sont validés pour Windows. Les CLI reçoivent comme répertoire de travail le dossier courant de la conversation. Le changement de dossier ne modifie pas les autorisations des agents : la case et confirmation d’écriture existantes restent nécessaires pour Codex, et le mode Produit autonome conserve son consentement existant pour Claude.
