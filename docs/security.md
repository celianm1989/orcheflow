# Sécurité des connecteurs Orcheflow

## Moindre privilège

Le workflow Generator–Critic–Reviser a besoin d'envoyer du texte aux fournisseurs et de recevoir du texte. Il n'a pas besoin de naviguer, de déléguer, d'utiliser des MCP ou de modifier des fichiers. Les restrictions sont passées à chaque invocation. Les connecteurs utilisent l'authentification déjà configurée et les politiques de l'organisation continuent de s'appliquer.

Les principales surfaces sont la résolution des exécutables Windows, l'entrée et la sortie des processus, les outils intégrés, les MCP et plugins, les hooks, les configurations et politiques, ainsi que l'envoi des données au fournisseur. Les lanceurs `.cmd` sont résolus depuis le répertoire courant et le `PATH`. La configuration utilisateur lue par le connecteur, le répertoire de lancement et le `PATH` doivent être de confiance.

## Claude Code 2.1.358

Ligne passée à `cmd.exe /d /s /c` par Node.js, avec `windowsVerbatimArguments: true` et le prompt sur stdin en UTF-8.

```bat
claude -p --output-format json --safe-mode --restricted --tools "" --strict-mcp-config --no-chrome --permission-prompts none --permission-mode dontAsk --disable-slash-commands --no-session-persistence
```

| Option | Effet attendu |
| --- | --- |
| `-p --output-format json` | Lance Claude en mode non interactif et conserve le format décodé par le connecteur. |
| `--safe-mode` | Écarte les personnalisations ordinaires, dont les instructions locales, plugins et hooks non administrés. Le chemin d'authentification habituel reste disponible. |
| `--restricted` | Retire les outils intégrés d'exécution et WebFetch, limite la portée des outils de fichiers éventuellement exposés et écarte les réglages utilisateur, projet et locaux. Les réglages administrés restent applicables. |
| `--tools ""` | En lecture seule, demande une liste vide d'outils intégrés. La valeur est un argument de longueur zéro. Une mission de réalisation utilise une liste d'outils de fichiers bornée, documentée ci-dessous. |
| `--strict-mcp-config` | Écarte les MCP configurés habituellement, y compris les MCP personnels. Le connecteur ne passe aucune source explicite `--mcp-config`. |
| `--no-chrome` | Désactive Claude in Chrome pour cette invocation. |
| `--permission-prompts none` | Refuse les actions qui exigeraient une réponse à une demande de permission. |
| `--permission-mode dontAsk` | Refuse les appels qui demanderaient une autorisation. Un outil encore exposé, autorisé par une règle ou utilisable sans approbation, peut rester accessible. |
| `--disable-slash-commands` | Désactive les commandes et skills pour la session. |
| `--no-session-persistence` | Désactive l'enregistrement de la session sur disque et sa reprise. |

Deux variables sont définies pour le processus enfant. La documentation indique que les artefacts sont désactivés par défaut en mode `-p` et lorsque `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` est défini. Le mode MCP strict peut laisser le MCP intégré `claude-artifacts` accessible si les artefacts sont actifs. `ENABLE_CLAUDEAI_MCP_SERVERS=false` désactive la récupération des connecteurs claude.ai. Le connecteur conserve l'environnement d'authentification et n'utilise pas `--bare`. La compatibilité des options est vérifiée dans l'aide locale. L'exposition effective des MCP intégrés et l'usage des identifiants OAuth restent à confirmer. [Options Claude Code](https://code.claude.com/docs/en/cli-reference), [variables d'environnement](https://code.claude.com/docs/en/env-vars), [artefacts](https://code.claude.com/docs/en/artifacts).

La documentation indique que `--strict-mcp-config` écarte aussi les serveurs distribués via `managedMcpServers`. La présence d'un `managed-mcp.json` valide provoque en revanche un refus au démarrage avec ce drapeau. Le connecteur remonte l'erreur et ne retente pas avec un mode moins restrictif. L'aide locale de 2.1.358 indique que les politiques administrées et les hooks de plugins administrés restent actifs en mode sûr. Les hooks administrés peuvent agir au démarrage ou à l'envoi du texte sans appel à un outil du modèle. Vérifier également les permissions administrées, les plugins imposés et les sources de politique distantes ou MDM. [MCP administrés](https://code.claude.com/docs/en/managed-mcp), [hooks](https://code.claude.com/docs/en/hooks), [permissions](https://code.claude.com/docs/en/permissions).

## Codex CLI 0.180.0

Base de la commande passée à `cmd.exe /d /s /c` par Node.js, avec `windowsVerbatimArguments: true` et le prompt sur stdin en UTF-8. Les surcharges ciblées sont ajoutées avant le dernier argument `-`.

```bat
codex exec --sandbox read-only -m gpt-6.2-sol --web-search disabled --no-read-memories --no-subagents --disable multi_agent_v2 --disable shell_tool --disable apps --disable browser_use --ephemeral -
```

| Option | Effet attendu |
| --- | --- |
| `exec`, `-m <modèle>`, `-` | Conservent l'exécution non interactive, le modèle et la lecture du prompt sur stdin. Le modèle est celui choisi dans l'interface, `gpt-6.2-sol` à défaut. Avec « Modèle par défaut du fournisseur », `-m` est omis. |
| `--sandbox read-only` / `workspace-write` | Le mode normal est en lecture seule. `workspace-write` n'est passé qu'aux missions de réalisation, après la permission d'écriture de l'utilisateur, et permet à Codex de modifier le workspace du dossier sélectionné. Les demandes hors workspace restent soumises à la politique héritée, sous réserve qu'une approbation soit disponible dans le lancement non interactif. |
| `--web-search disabled` | Coupe la recherche web intégrée. |
| `--no-read-memories` | Écarte les mémoires enregistrées pour ce nouveau prompt. Les instructions de projet et les autres sources de contexte restent à inventorier. |
| `--no-subagents --disable multi_agent_v2` | Désactive les sous-agents pour le nouveau fil, y compris le mécanisme v2 qui a priorité sur `--no-subagents` lorsqu'il est actif, selon l'aide locale. |
| `--disable shell_tool` | Retire les outils intégrés d'exécution de commandes. |
| `--disable apps --disable browser_use` | Désactive les intégrations Apps et l'usage du navigateur par l'agent pour cette invocation. |
| `--ephemeral` | Désactive l'écriture des fichiers de session par la CLI. Les autres écritures éventuelles et la rétention côté service restent à vérifier. |

`--ignore-user-config` est écarté. L'aide locale confirme qu'il omet le `config.toml` utilisateur tout en conservant la source d'authentification. Il peut aussi retirer des protections définies dans ce fichier, par exemple une politique d'approbation restrictive, des restrictions réseau ou des désactivations de fonctionnalités. La politique d'approbation existante, la confiance et les règles d'exécution continuent de s'appliquer. Aucun réglage d'approbation de substitution ni contournement du sandbox n'est passé. [Options Codex CLI](https://learn.chatgpt.com/docs/cli/reference), [configuration avancée](https://learn.chatgpt.com/docs/config-file/config-advanced), [approbations et sécurité](https://learn.chatgpt.com/docs/agent-approvals-security?surface=cli).

Le connecteur relit `$CODEX_HOME/config.toml`, ou `~/.codex/config.toml`, avant chaque invocation. Il utilise un parseur TOML et extrait les clés de `mcp_servers` et de `plugins` du fichier de base et de son éventuel profil legacy sélectionné. Les réglages de connexion, valeurs des MCP, paramètres d'authentification et contenu du TOML ne sont transmis ni dans les surcharges ni dans les diagnostics d'inventaire. Les surcharges ont la forme `-c mcp_servers.fixture.enabled=false` et `-c plugins.fixture@local-market.enabled=false`, y compris pour les entrées nommées déjà désactivées. La clé de réglage global `plugins._default` reste en place. Un fichier absent n'apporte aucune entrée utilisateur. Un TOML illisible ou invalide, un identifiant incompatible avec le chemin CLI ou une commande trop longue bloque l'invocation. Les identifiants admis utilisent les lettres ASCII, chiffres, tirets et soulignements, avec un séparateur `@` pour les plugins.

Le sandbox en lecture seule ou workspace-write, la désactivation du shell intégré et celle des Apps ne couvrent pas les MCP ou hooks de confiance issus d'autres sources. Les plugins peuvent fournir leurs propres MCP et hooks. Les règles et la confiance des hooks restent appliquées par Codex. L'activation d'un plugin administré peut rester imposée par son espace de travail. [MCP Codex](https://learn.chatgpt.com/docs/extend/mcp?surface=cli), [hooks Codex](https://learn.chatgpt.com/docs/hooks), [référence de configuration](https://learn.chatgpt.com/docs/config-file/config-reference).

## Contexte de projet lu par Orcheflow

Dans l'interface web, Orcheflow lit lui-même une sélection bornée de fichiers et l'ajoute au prompt. Ce choix évite d'ouvrir des outils de lecture aux agents. Les restrictions ci-dessus restent inchangées. Le contenu des fichiers est envoyé aux fournisseurs et présenté aux modèles comme une donnée non fiable. Les règles de sélection et d'exclusion sont décrites dans [la documentation de l'interface](ui.md).

L'interface ajoute aussi `--skip-git-repo-check` à Codex, qui refuse sinon les dossiers hors Git. Cette option ne donne aucun droit d'écriture. Le mode d'écriture est contrôlé séparément : `read-only` par défaut, `workspace-write` pour une mission de réalisation autorisée. Le shell intégré reste désactivé.

## Projets : instructions, fichiers et mémoire

Le navigateur joint à une demande le seul contexte du projet de la conversation. Le serveur le valide (types, tailles, noms de fichiers sans chemin ni nom évoquant un secret), l'utilise pour cette exécution et ne le conserve que dans la session d'une demande d'équipe, pour permettre sa reprise. L'historique exclut les tours réalisés dans un autre projet.

Les instructions du projet viennent de l'utilisateur et sont présentées comme des consignes subordonnées aux règles d'Orcheflow. Les droits n'en dépendent pas : ils viennent uniquement de `permissions`, validé par le serveur, et des arguments passés aux CLI. La mémoire, qui peut contenir des extraits de réponses d'agents, et les fichiers de référence sont présentés comme des données. Un modèle peut malgré tout se laisser influencer par leur contenu.

Choisir le dossier d'un projet n'accorde aucun droit, et changer le dossier principal retire les permissions du projet. Aucune route ne supprime de fichier : supprimer un projet n'efface que ses données dans le navigateur. Le filtre sur les noms ne détecte pas un secret écrit dans un fichier ordinaire, une instruction ou la mémoire ; ces textes sont envoyés aux fournisseurs.

Deux projets associés au même dossier partagent son contenu. L'isolation porte sur le contexte géré par Orcheflow, pas sur le système de fichiers.

## Écriture dans un projet depuis l'interface

Le navigateur envoie les trois permissions du projet, et le serveur applique celles qui sont enregistrées pour le dossier. Avec `write`, une mission de réalisation confiée à Codex reçoit `--sandbox workspace-write`, avec le dossier de travail ou sa copie comme répertoire courant. Aucun répertoire supplémentaire n'est ajouté. L'analyse, la revue et la synthèse restent en lecture seule, comme la commande `npm start`.

La permission d'écriture vaut pour les missions de réalisation. Elle n'est pas une approbation fichier par fichier et les changements peuvent être appliqués sans autre prompt. La documentation locale de Codex indique que `workspace-write` peut demander une approbation hors du workspace ou pour un accès réseau. Le connecteur passe par `codex exec`; son aide locale n'expose pas de paramètre `--ask-for-approval`, et Orcheflow n'a pas de canal interactif pour recevoir et relayer une approbation pendant le processus. La politique/configuration existante est laissée intacte. Une opération nécessitant un consentement interactif supplémentaire peut échouer ou rester indisponible. Aucune approbation n'est contournée et aucun mode full-access n'est utilisé. [Modes d'approbation et sandbox](https://learn.chatgpt.com/docs/agent-approvals-security?surface=cli).

Le serveur maintient un verrou par chemin canonique du projet pendant toute l'exécution, partagé avec les autres processus Orcheflow (voir « Sessions enregistrées et verrou entre processus »). Il refuse un second run sur le même projet avant la construction ou l'appel des connecteurs, et autorise des runs parallèles sur des projets distincts. L'échec avant démarrage du processus ou une fermeture confirmée libère le verrou. Si un appel autorisé à écrire est interrompu sans confirmation de fermeture, le verrou est gardé jusqu'au redémarrage du serveur; aucun agent suivant n'est appelé. Cet état n'est pas persistant sur disque. Le résultat dépend de la capacité du lanceur à observer `close` et ne prouve pas l'arrêt des processus détachés ou de la requête fournisseur.

### Copie de travail, investigation et application

Dans un dépôt Git, les missions d'écriture de l'équipe ont pour dossier courant une copie placée dans `%TEMP%`. Le dossier du développeur n'est écrit que par `POST /api/proposal/apply`, après un clic, ou par la commande `apply` du terminal, pour un fichier à la fois. Les deux passent par `applyChange`. Juste avant, Orcheflow compare l'empreinte SHA-256 du fichier à celle du départ ; une différence donne un conflit et rien n'est écrit. Une modification faite dans l'instant entre ce contrôle et l'écriture ne serait pas détectée. Seul un contenu identique au diff affiché peut être appliqué. Ces routes suivent les contrôles d'hôte et d'origine existants et le verrou du projet.

- **Recherche et lecture** : l'agent d'analyse n'a toujours aucun outil. Il demande une recherche littérale ou une plage de lignes, qu'Orcheflow valide, borne et exécute avec les exclusions du contexte : noms sensibles, `.git`, `node_modules`, liens, chemins hors du projet.
- **Test ciblé** : le modèle ne fournit qu'un chemin relatif de fichier de test, un nom et un message attendu. Orcheflow choisit la commande et passe les arguments sans shell, avec un délai de 120 s et une annulation. Le test exige la permission `commands`.
- **Garde-fous d'exécution** : dans la copie, les scripts et les tests s'exécutent avec le modèle de permissions de Node (écriture limitée à la copie et à son dossier temporaire) et `src/network-guard.cjs` (connexions limitées à ce poste). Les variables d'identification sont retirées.

**Ce n'est pas un bac à sable.** La lecture du disque reste permise. Un programme natif lancé par un test, comme un navigateur, n'est soumis ni à la limite d'écriture ni à celle du réseau. `npm install` n'est pas confiné et exécute des scripts d'installation. N'accordez `commands` et `install` que pour un projet de confiance.

### Sessions enregistrées et verrou entre processus

Une session d'équipe est enregistrée dans `%USERPROFILE%\.orcheflow` (ou `ORCHEFLOW_HOME`), hors des projets. Elle contient en clair la demande, le contexte du projet Orcheflow, les derniers échanges transmis, les productions des agents, la sortie des vérifications et le contenu des fichiers proposés. Elle ne contient ni prompt complet, ni identifiant de connexion, ni cause brute d'une erreur. Les droits d'accès sont ceux du profil Windows : tout programme lancé avec ce compte peut lire et modifier ces fichiers. Aucune suppression n'est automatique.

- **Verrou** : un canal nommé Windows par dossier réel réserve le projet entre tous les processus Orcheflow du poste, pour une exécution comme pour une application. Windows le libère à la fin du processus, même tué. Il annonce l'interface, l'opération et l'identifiant de session, sans chemin ni demande. Une lecture ne le demande pas. Un arrêt d'écriture non confirmé le garde jusqu'à l'arrêt du serveur ou du terminal. Hors de Windows, une socket locale le remplace ; ce cas n'est pas testé.
- **Application** : l'état du fichier est comparé à la proposition avant chaque écriture. Un contenu identique est reconnu comme appliqué. Un fichier enregistré comme appliqué n'est jamais réécrit. L'empreinte du contenu enregistré est vérifiée avant l'écriture.
- **Permissions** : celles du dossier sont enregistrées au même endroit et l'emportent sur celles qu'envoie le navigateur. Une permission retirée dans le terminal vaut donc pour une page restée ouverte, dès la demande suivante.
- **Affichage** : le terminal rend visibles les caractères de contrôle et d'inversion du texte, pour qu'un fichier ne puisse ni piloter la console, ni masquer une partie d'un diff.

### Équipes

Une équipe et un agent sont des configurations, pas des autorisations. Ni leurs instructions, ni un rôle, ni une mission ne donnent un droit, et associer une équipe à un projet n'accorde aucune permission : celles-ci restent attachées au projet et à son dossier. Le serveur revalide chaque équipe et chaque agent : identifiant, nom, mission, livrables, critères, fournisseur, modèle, rôle et tailles.

Une équipe partagée ne contient ni la mémoire, ni les fichiers, ni les conversations d'un projet. En revanche, son nom, sa mission, ses livrables, ses critères et ses instructions sont transmis dans tous les projets qui l'utilisent : n'y écrivez rien de confidentiel. Une équipe reprise d'un ancien projet porte le nom de ce projet, et ses agents gardent leurs instructions ; relisez-la avant de l'associer ailleurs. Les connecteurs, leurs options et leurs protections ne changent pas, et les sous-agents natifs des CLI restent désactivés.

`permissions` contient trois booléens, `write`, `install` et `commands`, tous `false` par défaut. Le serveur refuse tout autre format. Une demande qui contient `allowCodexWrite` ou `allowProductWrite`, accords des anciens modes, ou un autre mode que `team`, est refusée avant tout appel.

- `write` : les seules missions de réalisation et de correction reçoivent `workspace-write`, pour plusieurs appels, Codex compris. L'analyse, la revue et la synthèse restent en `read-only`.
- `install` : Orcheflow lance `npm install`. Cette commande télécharge des paquets choisis par les agents et exécute leurs scripts d'installation.
- `commands` : Orcheflow lance `test`, `typecheck` et `build`, puis démarre le produit, l'interroge sur `127.0.0.1` et l'arrête.

Aucun nom de commande ni argument ne vient d'un modèle. **Ce code est cependant écrit en partie par les agents et s'exécute avec le compte Windows de l'utilisateur, sans bac à sable.** Il peut donc agir hors du dossier, sous réserve des garde-fous de la copie décrits plus bas. N'accordez `install` et `commands` que pour un projet de confiance, et évitez de choisir le dossier d'Orcheflow lui-même : un agent pourrait en modifier le code.

Une permission manquante fait l'objet d'une question créée par Orcheflow, jamais par un modèle. Seule la réponse reçue par `/api/answer` l'accorde, pour la demande en cours. Un agent ne peut donc pas élargir ses droits. Les permissions durables sont enregistrées par Orcheflow pour un dossier, avec une copie dans le navigateur. Une reprise utilise la session enregistrée ; à défaut, le serveur valide les données envoyées par le navigateur, qui n'accordent aucun droit.

Le verrou par dossier et sa conservation après un arrêt non confirmé s'appliquent. Une écriture interrompue après avoir modifié des fichiers retire le droit d'écriture au reste de la demande et n'est pas relancée. Le contenu produit par un agent est transmis aux suivants comme donnée : le risque d'injection décrit plus bas demeure.

## Rôles et modèles choisis dans l'interface

Un rôle est un texte, pas une permission. Son profil Markdown est transmis dans le champ JSON `agentRole`, après les contraintes de l'appel et les instructions communes. Une règle le subordonne à ces consignes : elles ne donnent ni outil, ni droit d'écriture, et ne changent ni la mission ni le format attendu. Les droits viennent uniquement de `permissions` et des arguments passés aux CLI. Un modèle peut malgré tout se laisser influencer par un rôle mal rédigé.

Le serveur borne le nom (120 caractères) et les instructions (8 000 caractères) d'un rôle. Il valide chaque identifiant de modèle, et le connecteur le revalide juste avant le lancement : le premier caractère est une lettre ou un chiffre, puis seuls les lettres, chiffres et `. _ : / @ [ ] -` sont admis, 100 caractères au plus. Un identifiant ne peut donc ni devenir une autre option, ni contenir un espace ou un caractère interprété par `cmd.exe`. Il est passé avec `-m` pour Codex et `--model` pour Claude. La configuration globale des CLI et l'authentification ne sont pas modifiées.

`codex debug models` lit le catalogue de la CLI sans lancer de génération. La commande peut interroger le service avec la session Codex existante ; en cas d'échec, Orcheflow lit le catalogue embarqué avec `--bundled`.

Les rôles, les modèles et les instructions envoyées à chaque exécution sont conservés en clair dans `localStorage`. N'écrivez pas de secret dans un rôle. Les réponses du mode guidé, ses brouillons et vos modèles de formulaire y sont aussi en clair : n'y écrivez pas de secret non plus. L'aperçu Markdown construit des éléments de texte et n'interprète jamais le HTML d'un rôle.

## Injection de prompts et risques résiduels

Le prompt et les productions intermédiaires sont des données non fiables. Une sortie peut essayer de faire lire un secret, d'inciter à utiliser un outil ou de fausser le jugement de l'étape suivante. Une consigne textuelle guide le modèle. Une restriction technique réduit les actions disponibles ou les refuse au moment de leur exécution. Le passage par stdin empêche une chaîne de prompt de devenir un argument ou d'être interprétée par `cmd.exe`. Le contenu reste interprété par le modèle, et le découpage en étapes ne garantit ni la qualité ni l'innocuité des réponses.

Les politiques et hooks effectifs, les MCP encore accessibles, les droits du compte Windows, les journaux locaux ou centralisés et la rétention des fournisseurs restent des facteurs de risque. En cas d'échec, la CLI peut inclure dans ses messages des données issues de l'entrée ou de son environnement. Les sorties et erreurs doivent être traitées comme des données non fiables et leur diffusion doit être limitée.

## Vérifications effectuées

- Les tests comparent la liste complète des arguments reçus par un exécutable Node simulé derrière un lanceur `.cmd`. Ils couvrent la valeur vide de `--tools`, les surcharges nominatives Codex, les variables Claude définies pour l'enfant et le passage exclusif du prompt par stdin. Les octets UTF-8 sont comparés, y compris Unicode, sauts de ligne et métacaractères de console.
- Sous Windows PowerShell 5.1, le témoin d'appel natif direct perd l'argument vide. Le chemin utilisé par le projet, PowerShell → Node.js → `cmd.exe` → lanceur `.cmd` → processus simulé, le conserve. `/d` écarte l'AutoRun de cmd et `windowsVerbatimArguments` conserve les guillemets littéraux de la commande fixe.
- Les tests couvrent les erreurs de démarrage, les codes de sortie non nuls, les sorties vides ou invalides, une erreur JSON déclarée par Claude et le décodage des sorties Unicode. Avant la finalisation, les 13 tests d'orchestration et les 6 tests de connecteurs avaient réussi sous PowerShell 5.1.
- Les tests simulés vérifient que l'accès d'écriture n'est attribué qu'aux missions de réalisation après permission, que l'analyse et la revue restent en lecture seule, qu'une écriture commencée n'est pas relancée, et que les instructions d'un projet n'activent pas l'accès. Ils couvrent aussi les verrous par chemin canonique, les alias, le refus avant appel, les sorties `not-started` / `confirmed` / `unconfirmed` et la réinitialisation au redémarrage.
- Les options ont été comparées aux aides des versions installées. L'état désactivé des quatre fonctionnalités Codex ajoutées a aussi été vérifié avec `codex features list` sur une configuration temporaire synthétique.
- Le contrôle de présence a relevé un `config.toml`, des règles et un répertoire de plugins côté utilisateur Codex, ainsi qu'un fichier de réglages et un répertoire de plugins côté utilisateur Claude. Aucun `managed-mcp.json` n'a été détecté dans le chemin Windows documenté. Ce contrôle s'est limité aux chemins et ne renseigne ni sur leurs contenus ni sur les politiques distantes.

## Avant le premier workflow réel

1. Confirmer les versions et la résolution de `claude`, `codex` et `cmd.exe` depuis le compte, le répertoire et le `PATH` d'exécution.
2. Obtenir un inventaire expurgé des MCP, plugins, hooks et règles d'approbation effectifs. Vérifier les couches utilisateur, projet, système, MDM et organisation. Pour Claude, confirmer que les artefacts et connecteurs sont exclus et que les hooks administrés sont compatibles avec un traitement de texte. Pour Codex, vérifier que les MCP directs ou fournis par des plugins sont désactivés pour cette invocation, que les fonctionnalités demandées restent désactivées et que les approbations ne permettent pas une extension inattendue.
3. Vérifier sur le compte et le sandbox Windows utilisés que les opérations de lecture sensibles, d'écriture ou de réseau hors fournisseur sont inaccessibles. L'inventaire des seuls drapeaux ne démontre pas cette propriété.
4. Après validation, utiliser un texte synthétique sans données sensibles pour confirmer l'authentification effective, la disponibilité du modèle, l'absence d'outils inattendus et la non-persistance de la session. L'authentification et les capacités effectivement exposées à un tour de modèle n'ont pas été vérifiées par les simulations. Aucun appel à un LLM n'a été effectué pendant cette intervention.

## Étape 4.9 — Isolation de la configuration

L'étude de l'étape 4.9 portait sur l'isolation des personnalisations ordinaires. La finalisation applique des surcharges nominatives par invocation Codex. La configuration utilisateur, les sources administrées et le chemin d'authentification du lanceur restent en place. L'isolation complète reste à valider.

### Mécanismes pris en charge

**Codex CLI 0.180.0.** Un profil `--profile orcheflow` charge `$CODEX_HOME/orcheflow.config.toml` au-dessus du fichier utilisateur de base. Pour les valeurs ordinaires, les options CLI priment sur les réglages de projet de confiance, puis le profil, la base utilisateur, les valeurs par défaut administrées et système et les valeurs intégrées. Les exigences administrées contraignent la configuration effective. Certaines couches administrées impératives peuvent primer sur les surcharges CLI. [Priorité des configurations](https://learn.chatgpt.com/docs/config-file/config-basic) · [Chargeur de la version 0.180.0](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/config/src/loader/mod.rs)

- `--ignore-user-config` écarte les couches TOML utilisateur de base **et du profil sélectionné** dans cette version. L'aide confirme que le chemin `CODEX_HOME` reste utilisé pour l'authentification. Le même chemin laisse toutefois ouverte la question du mode de stockage des identifiants, du fournisseur ou du service d'authentification si leurs paramètres provenaient du TOML écarté. L'option peut également retirer des garanties locales présentes dans ce TOML. Les règles d'exécution ont leur propre option, `--ignore-rules`, qui reste écartée. [Code du lancement de la version 0.180.0](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/exec/src/lib.rs) · [Stockage des identifiants](https://learn.chatgpt.com/docs/auth?surface=cli)
- `mcp_servers.<id>.enabled=false` désactive un serveur MCP connu. Pour les plugins locaux, la référence décrit `plugins."<nom>@<marketplace>".enabled=false` et les réglages par serveur MCP d'un plugin. Une désactivation locale ne décide pas de l'état d'un plugin administré par l'espace de travail. `--disable plugins` a été reconnu par `features list` sur la version installée. Cet inventaire d'un indicateur ne montre pas les capacités du tour ni l'effet d'une exigence qui impose un autre état. [Référence des clés](https://learn.chatgpt.com/docs/config-file/config-reference)
- Les hooks peuvent provenir de fichiers séparés, de la configuration TOML, de plugins ou de sources administrées. La politique `allow_managed_hooks_only` fait partie des exigences administrées. Désactiver tous les hooks localement pourrait retirer un contrôle de sécurité local. Le connecteur conserve le mécanisme de confiance et n'impose pas de nouvelle politique d'approbation. `--ask-for-approval never` supprime les demandes d'approbation sans constituer une interdiction générale d'exécuter des actions autorisées. [Hooks Codex](https://learn.chatgpt.com/docs/hooks) · [Approbations et sécurité](https://learn.chatgpt.com/docs/agent-approvals-security?surface=cli)
- Un répertoire de travail dédié, contrôlé et hors du dépôt peut réduire la découverte des instructions et réglages de projet. Il faut vérifier ses ancêtres et les marqueurs de racine. Cela change le contexte et la portée des règles de projet potentiellement chargées. Le répertoire de travail ne cloisonne ni le système de fichiers Windows, ni les hooks et MCP globaux, ni le réseau. Hors dépôt, Codex prévoit `--skip-git-repo-check`, qui agit sur le contrôle de présence d'un dépôt. Un répertoire dédié n'est candidat que si les protections pertinentes du dépôt continuent à s'appliquer ou que leur absence est établie. [Découverte des configurations de projet](https://learn.chatgpt.com/docs/config-file/config-advanced)

**Claude Code 2.1.358.** L'aide locale et la documentation confirment que `--safe-mode` écarte les personnalisations ordinaires tout en maintenant le chemin d'authentification. `--restricted` retire les outils intégrés d'exécution et WebFetch, écarte les fichiers de réglages ordinaires et garde les réglages administrés et la source explicite `--settings`. `--tools ""` réduit la liste des outils intégrés à zéro. `--strict-mcp-config` exclut les configurations MCP ordinaires et laisse les MCP intégrés et les sources explicites éventuelles. Le connecteur ne passe aucune source MCP explicite. Un `managed-mcp.json` valide provoque un refus de démarrage avec le mode strict. Les hooks administrés, dont ceux des plugins administrés, restent applicables en mode sûr. [Référence CLI](https://code.claude.com/docs/en/cli-reference) · [MCP administrés](https://code.claude.com/docs/en/managed-mcp)

Claude accepte un fichier ou un objet JSON avec `--settings`, pour une invocation. Les réglages administrés gardent la priorité applicable et plusieurs listes se fusionnent. La documentation décrit aussi `enableArtifact: false` et `disableClaudeAiConnectors: true` comme réglages restrictifs. Le projet utilise actuellement les variables documentées plus haut. Un fichier vide, une liste vide de sources ou un inventaire statique ne prouve pas l'absence de capacités intégrées ou administrées. `--bare` écarte OAuth pour l'authentification Anthropic. Un changement de `CLAUDE_CONFIG_DIR` déplacerait la recherche de l'état local et son effet sur la session existante n'a pas été vérifié. Aucun de ces deux mécanismes n'est retenu. [Priorité des réglages Claude](https://code.claude.com/docs/en/settings) · [Référence CLI et authentification](https://code.claude.com/docs/en/cli-reference)

### Choix pour le prototype

| Solution | Sécurité et authentification | Simplicité, portabilité et partage |
| --- | --- | --- |
| Profil Codex superposé et options Claude par invocation | Préserve les réglages, règles et l'authentification existants. Les surcharges ciblées exigent un inventaire exhaustif par installation. Les entrées inconnues peuvent rester actives. | Compatible avec les CLI Windows installées. Un modèle de configuration sans identifiants est partageable sur GitHub. Les identifiants de MCP et de plugins ainsi que l'installation du profil dépendent du poste. |
| Codex avec `--ignore-user-config` et paramètres explicites par invocation, plus modes actuels de Claude | Écarte le TOML utilisateur Codex. L'authentification, les garanties du TOML omis et les hooks ou capacités restants doivent être vérifiés avant adoption. | Peu de paramètres à partager et prise en charge Windows par les versions installées. Le profil sous `CODEX_HOME` est également écarté. |
| Répertoires d'état ou compte Windows séparés | Isole davantage l'état utilisateur. La réutilisation des abonnements sans changement d'authentification n'est pas établie. Les politiques système continuent de s'appliquer. | Plus de préparation par poste. GitHub peut distribuer la procédure, sans l'identité ni l'état local. |

La **surcharge par invocation** couvre les entrées utilisateur nommées. Elle conserve les réglages et modes Claude actuels. La politique d'approbation Codex reste héritée. `never` refuserait les escalades qui nécessitent une demande, mais les actions déjà autorisées peuvent rester possibles. `on-request` pourrait remplacer une politique plus restrictive. Une politique explicite ne peut être retenue qu'après comparaison avec la politique effective et les exigences administrées. Aucun de ces réglages n'est imposé par Orcheflow.

### Résultats des vérifications locales

- Dans un `CODEX_HOME` synthétique sans identifiants, `codex mcp list --json` a inventorié deux MCP stdio fictifs. Une table vide en surcharge a conservé les deux entrées. Le profil a désactivé l'entrée ciblée et l'autre est restée active. Une surcharge CLI a primé sur le profil et une désactivation CLI ciblée a laissé l'autre entrée active. Ces essais portent sur la priorité observée de l'inventaire, sans établir le contenu d'un tour ni l'état d'un workspace authentifié.
- La configuration utilisateur du poste déclare un MCP et 18 plugins. La commande préparée couvre ces 19 entrées. Avec Codex 0.180.0 et un autre environnement synthétique sans identifiants, les surcharges passées par `cmd.exe` ont désactivé un plugin de marketplace locale et un MCP stdio fictifs dans les inventaires CLI.
- Le contrôle de présence n'a trouvé ni `hooks.json` ni table de hooks au niveau utilisateur Codex, ni hook projet dans les chemins contrôlés. Quatre plugins locaux ciblés déclarent des hooks `Stop`, `Interrupt` ou `SubagentStop`. Leur désactivation est attendue avec celle de leur plugin si la surcharge gouverne l'activation effective. Aucun hook n'a été exécuté pour confirmer cette propriété. Les hooks indépendants, les politiques et plugins administrés, les entrées découvertes uniquement dans d'autres couches et les acquisitions de plugins hors TOML utilisateur restent hors de la garantie. La lecture du TOML et son chargement par Codex sont deux opérations distinctes. Une modification concurrente du fichier peut introduire une entrée qui échappe à la surcharge.
- Aucun fichier Codex système de configuration, d'exigences ou de hooks n'a été détecté sous `%ProgramData%\OpenAI\Codex`. Les emplacements Windows inspectés ne contenaient pas de `managed-mcp.json`, de fichier de réglages Claude administrés ni de répertoire `managed-settings.d`. Les clés `SOFTWARE\Policies\ClaudeCode` n'ont pas été détectées sous HKLM et HKCU. Les sources distantes, les hooks administrés effectifs et les MCP intégrés effectivement exposés restent **NON OBSERVABLES** ici. La documentation des options et la présence des variables du connecteur ne constituent pas une inspection d'un tour Claude authentifié.
- Les 19 tests de référence ont réussi dans PowerShell 5.1 hors sandbox avant le changement, d'après le relevé de l'utilisateur. Après le changement, `npm.cmd run typecheck` a réussi. `npm.cmd test` a rencontré `spawn EPERM` dans le sandbox. Sur les fichiers compilés, les 13 tests d'orchestration et les deux nouveaux tests en mémoire ont réussi. Les six tests qui créent des processus doivent encore être rejoués dans PowerShell 5.1 hors de ce sandbox avec `npm.cmd test`.

### Conditions du premier essai réel

1. Valider les surcharges par invocation et confirmer les exécutables, le répertoire de travail et les couches de configuration chargées depuis le compte utilisé.
2. Établir l'exclusion des capacités externes inutiles, y compris les MCP de plugins, et identifier les hooks de démarrage ou d'envoi applicables aux deux agents. Vérifier la compatibilité des politiques administrées, des approbations, du sandbox Windows et du chemin d'authentification existant. Une restriction importante non vérifiable bloque l'essai.
3. Obtenir les 21 tests verts dans un environnement autorisé à créer les processus de test Windows, puis obtenir l'autorisation distincte pour l'essai synthétique. Vérifier les sorties et les traces effectivement disponibles pendant cet essai. Les capacités et le compte effectivement utilisés par le fournisseur restent non observés avant cet essai.

## Étape 5.1 — Délais d'exécution des CLI

`ORCHEFLOW_AGENT_TIMEOUT_MS` fixe le délai **par appel** à Codex ou à Claude. Sa valeur par défaut est de 600 000 ms, car Codex attend 300 000 ms sans donnée avant de se reconnecter. `ORCHEFLOW_WRITE_TIMEOUT_MS` permet de régler à part les appels avec écriture (missions de réalisation et de correction). Sans cette variable, une valeur explicite de `ORCHEFLOW_AGENT_TIMEOUT_MS` s'applique aussi à ces appels. Pour chaque variable, la valeur doit être un nombre entier de millisecondes compris entre 1 et 2 147 483 647. Un appel programmatique peut également passer un délai explicite au connecteur, prioritaire sur les variables. Lorsque la CLI annonce une coupure de connexion puis reste muette 120 000 ms, l'appel est arrêté avec le code `NETWORK_ERROR`, sauf si un outil capable de modifier le projet a déjà démarré. Le délai vise le processus externe, depuis son lancement jusqu'à la fermeture des flux. La préparation locale de la commande Codex précède ce délai. Chaque étape reçoit son propre décompte et aucun délai global n'est appliqué au workflow.

Au dépassement, Orcheflow rejette l'appel avec `AGENT_TIMEOUT`, le nom de l'agent et le délai. L'orchestrateur affiche également l'étape et s'arrête. Le timer est nettoyé à la fermeture ou sur erreur. En cas de dépassement, Orcheflow ferme ses flux et cesse de tenir le processus agent attaché à sa boucle d'événements.

Sous Windows, le processus possédé par Node.js est le lanceur `cmd.exe`. Orcheflow tente `taskkill.exe /PID <pid> /T /F` avec un délai de deux secondes, sans interpréteur de commandes supplémentaire. Si cette tentative échoue et que le lanceur paraît encore vivant, Orcheflow utilise le handle du processus direct. Les droits du compte, un lanceur déjà terminé ou un descendant détaché peuvent laisser des processus actifs. L'étape 5.5 précise l'attente de confirmation locale. [Processus enfants Node.js](https://nodejs.org/download/docs/v22.18.0/api/child_process.html) · [Commande Windows taskkill](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/taskkill)

## Étape 5.2 — Annulation volontaire

L'API `orchestrate(task, signal?)` accepte un `AbortSignal`. L'orchestrateur vérifie le signal avant le démarrage, avant chaque appel et après chaque réponse. Codex transmet aussi le signal à la lecture de sa configuration. Un connecteur personnalisé doit observer le signal ou le transmettre à ses opérations asynchrones. Un connecteur qui l'ignore peut retarder le retour du workflow même si les étapes suivantes seront bloquées.

La CLI convertit `SIGINT` en annulation via `AbortController`. Quand le processus Node reçoit Ctrl+C et traite l'annulation, il affiche `Workflow annulé.` et rend le code 130. Un dépassement de délai garde le diagnostic `AGENT_TIMEOUT` et le code CLI 1. L'API distingue ces cas par `WORKFLOW_CANCELLED` et par `AGENT_TIMEOUT` dans la cause de l'erreur d'étape. L'écouteur `SIGINT` est retiré en sortie. [Signaux dans Node.js](https://nodejs.org/download/release/v22.14.0/docs/api/process.html)

Le premier événement traité par le connecteur, parmi fermeture, erreur, délai ou annulation, fixe l'issue de l'appel. Le timer et l'écouteur d'annulation sont alors retirés. Une annulation et un timeout concurrents partagent une seule séquence de terminaison. Cette séquence réutilise la tentative Windows décrite ci-dessus. La fin de tous les descendants et l'arrêt du traitement chez le fournisseur restent hors de cette garantie. Les tests simulent la réception de `SIGINT` et ne vérifient pas la transmission physique de Ctrl+C à travers PowerShell, npm et les lanceurs Windows.

## Étape 5.3 — Classification des erreurs

`OrcheflowError` porte un `code` typé, `retryable`, le connecteur ou fournisseur et l'étape lorsqu'ils sont connus. Les métadonnées structurées disponibles comprennent le statut HTTP, le code de sortie du processus et le délai dépassé. La CLI affiche des diagnostics construits à partir d'un catalogue et des métadonnées autorisées. Elle conserve les codes de sortie 0 pour le succès, 1 pour l'échec, 2 pour l'usage invalide et 130 pour Ctrl+C traité.

| Éligibilité potentielle à une relance | Codes |
| --- | --- |
| Oui, à réévaluer avant tout nouvel appel | `NETWORK_ERROR`, `RATE_LIMITED`, `PROVIDER_UNAVAILABLE` |
| Non, intervention ou décision nécessaire | `AUTHENTICATION_ERROR`, `PERMISSION_DENIED`, `QUOTA_EXHAUSTED`, `INVALID_CONFIGURATION`, `INVALID_TASK`, `INVALID_RESPONSE`, `WORKFLOW_CANCELLED` |
| Non, issue ou cause insuffisamment connue | `PROCESS_FAILED`, `UNKNOWN_ERROR`, `AGENT_TIMEOUT` |

Un code système Node reconnu ou un champ fournisseur documenté peut établir une catégorie. Claude peut fournir un `api_error_status` dans un résultat marqué en erreur. Un HTTP 429 seul et un `rate_limit_error` Claude sans détail discriminant restent classés `UNKNOWN_ERROR`. Les codes structurés de plafond de dépense et de limitation temporaire sont traités séparément. Le mode texte actuel de Codex fournit un code de sortie local. Un échec opaque est alors `PROCESS_FAILED`, sans attribution d'une cause réseau ou fournisseur. Les codes API OpenAI ne sont interprétés que si une enveloppe structurée parvient au classificateur. Leur exposition par Codex CLI dans cette configuration n'a pas été démontrée. [Résultats Claude](https://code.claude.com/docs/en/agent-sdk/typescript#sdkresultmessage) · [Erreurs Claude API](https://platform.claude.com/docs/en/api/errors) · [Erreurs OpenAI API](https://developers.openai.com/api/docs/guides/error-codes)

`cause` conserve l'erreur ou la réponse d'origine en mémoire. Elle peut contenir du texte fournisseur, des sorties de processus ou des détails de configuration. Le compte rendu CLI ne l'affiche pas. Utiliser le formateur public plutôt qu'une inspection de l'exception complète pour tout futur journal. `retryable` indique une éligibilité à réévaluer. Un timeout n'est pas marqué éligible, car la requête initiale peut encore être active.

Le suivi de l'avancement de l'IHM lit le flux structuré des CLI (`stream-json --verbose` pour Claude, `--json` pour Codex). Seul ce format de sortie change : les outils, permissions, délais et règles de relance restent identiques, et la CLI Orcheflow garde ses formats précédents. Le lecteur ne retient que des faits choisis : chemin relatif au projet, type d'action, numéro de tentative, plan et phrases qui précèdent une action. Il ignore les raisonnements, les motifs de recherche, les commandes, les contenus de fichiers et les messages d'erreur bruts, et ne nomme pas un fichier situé hors du projet. Les textes d'agents repris (phrases, plan, objectif, hypothèses, problèmes relevés) sont raccourcis et passent par un filtre de secrets partiel. Un secret de forme inhabituelle peut donc y subsister, comme dans la réponse finale. Ces messages sont enregistrés dans le stockage local du navigateur.

Les consoles de l'IHM n'affichent que les événements d'exécution et métadonnées expurgées (agent, étape, durée, code stable et état de terminaison observé). Les prompts, sorties brutes du CLI et `cause` ne sont pas envoyés aux consoles. Les sous-consoles **Debug** ajoutent des mesures (tailles, durées, code de sortie, PID) et des noms d'événements validés; les messages de reconnexion de la CLI y sont réduits à une catégorie connue et, s'il est annoncé, au code HTTP.

## Étape 5.4 — Relance sous conditions

Par défaut, chaque étape dispose d'une seule tentative. Une invocation peut autoriser une seconde tentative avec `ORCHEFLOW_RETRY_MAX_ATTEMPTS=2`. `ORCHEFLOW_RETRY_DELAY_MS` fixe le délai entre tentatives, de 0 à 5 000 ms, avec une valeur par défaut de 2 000 ms. Les valeurs sont des entiers. En TypeScript, la même configuration est disponible via `createOrchestrator({ retryPolicy: { maxAttempts: 2, delayMs: 2000 } })`. Une configuration invalide bloque le workflow avant le lancement d'un agent.

La relance réutilise le prompt de l'étape en échec et conserve les productions précédentes. Elle exige à la fois `retryable: true`, un refus structuré classé `RATE_LIMITED` et un code de sortie numérique, collecté par les connecteurs après fermeture du processus et de ses flux. Une erreur de connexion, une indisponibilité, un 429 ambigu, un timeout, une perte du processus ou une fermeture sans code numérique ne fournissent pas cette preuve. La sortie texte actuelle de Codex reste insuffisante pour justifier une relance fournisseur. Un connecteur personnalisé doit réserver le code de sortie aux fermetures qu'il a effectivement observées.

L'attente fixe utilise le même `AbortSignal` que le workflow. L'orchestrateur vérifie à nouveau le signal avant la tentative suivante et propage le dernier échec après épuisement des tentatives. Chaque nouvelle tentative peut consommer du quota. Aucun `Retry-After` n'est déduit des CLI et la fermeture du processus local ne prouve pas qu'une requête déjà transmise est terminée chez le fournisseur. Les essais de cette étape utilisent uniquement des agents simulés.

## Étape 5.5 — Cycle de vie des processus

L'événement Node.js `exit` indique la fin du lanceur. `close` indique également la fermeture des flux rattachés au processus. Une demande d'arrêt fixe immédiatement le motif de l'échec et déclenche la terminaison existante. Si le lanceur a un PID, l'erreur est rendue après son `close` ou l'expiration d'un délai de confirmation de 2 500 ms. Ce délai s'ajoute au timeout éventuel de l'agent. Le timer de confirmation est nettoyé dès que le lanceur se ferme. [Événements de processus dans Node.js 22](https://nodejs.org/download/release/v22.20.0/docs/api/all.html#event-close)

Les erreurs propagées peuvent porter `launcherTermination: "confirmed"` quand `close` est observé après la demande d'arrêt, ou `"unconfirmed"` quand la fenêtre expire ou qu'aucun PID n'est disponible. Le champ concerne le lanceur. Il ne valide ni l'arrêt de descendants détachés, ni l'annulation côté fournisseur, ni l'éligibilité à une relance. Les codes `AGENT_TIMEOUT` et `WORKFLOW_CANCELLED`, ainsi que le code CLI 130, sont conservés.

Le test Windows a vérifié que les trois PID du scénario `cmd.exe → agent Node fictif → enfant Node` étaient actifs avant l'annulation, puis absents après celle-ci. Une vérification distincte a envoyé un événement natif `CTRL_C_EVENT` à la CLI Node compilée avec un workflow simulé dans une console masquée et isolée. La CLI a affiché `Workflow annulé.` et rendu 130. Cette vérification couvre la réception du signal Windows par Node en lancement direct. La transmission depuis une frappe physique à travers `npm.cmd start` et PowerShell reste à tester. [Événements de contrôle de la console Windows](https://learn.microsoft.com/en-us/windows/console/generateconsolectrlevent)

## Étape 5.6 — Observabilité locale

`createOrchestrator({ onEvent })` accepte un observateur optionnel. Pour la CLI, `ORCHEFLOW_OBSERVABILITY=1` active les traces JSON, à raison d'un objet par ligne sur stderr. Les diagnostics publics de la CLI sont alors aussi émis en JSON. Les réponses restent sur stdout. Avec l'option inactive, l'affichage habituel est conservé. Un lanceur externe peut écrire ses propres messages sur stderr.

Chaque workflow observé reçoit un `runId` et une chronologie locale en millisecondes issue d'une horloge monotone. Les événements signalent le début et l'issue du workflow et des étapes, ainsi que les relances planifiées. Les événements de fin d'étape indiquent sa durée locale et le nombre d'appels effectivement lancés. Cette durée inclut l'attente de relance et le nettoyage du processus le cas échéant. Une relance annoncée puis annulée ne compte pas comme un nouvel appel.

Les traces utilisent des champs explicites tels que l'étape, le fournisseur et le code d'erreur. Elles excluent la tâche, les prompts, les productions, l'environnement, les causes brutes et les sorties internes des CLI. L'observateur reçoit les événements localement, sans attente de son résultat. Ses exceptions et rejets n'interrompent pas le workflow. Un observateur synchrone lent peut ajouter du temps à l'exécution. Les vérifications de cette étape utilisent uniquement des agents simulés.

## Étape 5.7 — Rapport d'exécution

`ORCHEFLOW_EXECUTION_REPORT=1` active la sortie d'un objet JSON de type `execution.report` sur stderr en fin de workflow. Les réponses restent sur stdout. Si `ORCHEFLOW_OBSERVABILITY=1` est également actif, le rapport suit la trace détaillée et partage le même `runId`. En TypeScript, `collectExecutionReport()` fournit un observateur à passer dans `createOrchestrator({ onEvent })` et une méthode `getReport()`. Un collecteur suit une seule exécution.

Le rapport résume le succès, l'échec ou l'annulation, la durée locale, les étapes atteintes et le code d'erreur public éventuel. Les compteurs mesurent les appels de connecteurs. Une tentative peut échouer pendant sa préparation locale. Une relance planifiée puis annulée avant l'appel ne compte pas dans `totalRetries`. Si le workflow n'a pas émis de début et d'issue, par exemple si la CLI refuse ses arguments ou sa configuration avant de lancer l'orchestrateur, aucun rapport n'est produit.

Le collecteur sélectionne les champs à publier. Il ne conserve ni les prompts, ni les réponses, ni les causes d'erreur brutes. Le rapport n'est pas persisté et ne mesure ni les requêtes fournisseur, ni les tokens, ni les coûts.

## Écriture confiée à Claude

Une mission de réalisation confiée à Claude est lancée dans le dossier de travail ou sa copie. Elle conserve les variables qui désactivent le trafic non essentiel et les serveurs MCP claude.ai :

```bat
claude -p --output-format json --safe-mode --restricted --strict-mcp-config --no-chrome --permission-prompts none --disable-slash-commands --no-session-persistence --tools Read,Edit,Write,Glob,Grep --permission-mode acceptEdits
```

La liste autorise les outils de fichiers intégrés nécessaires à l’implémentation et exclut Bash, PowerShell, WebFetch et les autres outils d’exécution. `--restricted` confine les outils de fichiers au working directory. Aucun dossier supplémentaire n’est ajouté. `acceptEdits` automatise l’approbation des modifications dans ce périmètre. Les options `--safe-mode`, `--restricted` et `--strict-mcp-config` restent présentes; aucune configuration globale ou authentification n’est modifiée. La version installée de Claude 2.1.358 expose ces options dans `claude --help`. Le test Windows simulé confirme les arguments effectifs, le cwd du projet, le stdin UTF-8 et l’absence de Bash dans l’appel simulé.

Les outils de fichiers et le répertoire courant sont les restrictions locales observées; ce n’est pas une garantie d’isolation absolue. Des politiques administrées ou hooks gérés peuvent encore s’appliquer. Les capacités MCP intégrées doivent être considérées comme résiduelles si leur absence n’est pas démontrée par l’installation. Une erreur de politique ou un outil de fichier refusé interrompt le workflow; Orcheflow ne contourne pas ce refus.

La sortie des scripts du projet est limitée à 2 000 caractères, expurgée de quelques formes communes de secrets, puis transmise aux agents. Cette expurgation n’est pas exhaustive. Une revue par un modèle ne garantit pas la correction : les preuves, les sorties de tests et les limites sont affichées pour que la conclusion soit vérifiable.

## Questions à l’utilisateur

La question est validée côté serveur (type, options et taille); la réponse est limitée à 1 200 caractères par valeur et est transmise dans les données de contexte, jamais comme consigne système. Les échanges et réponses sont traités comme non fiables par le prompt. L’annulation ferme la requête active et fait rejeter l’attente de clarification. L’interface locale exige toujours l’origine attendue et écoute uniquement sur localhost.

## Relance des appels perdus depuis l'IHM

Depuis l'IHM, un appel terminé par `AGENT_TIMEOUT` ou `NETWORK_ERROR` est relancé au plus trois fois, après 30 s, 60 s puis 90 s (`src/connection-retry.ts`). La relance exige que l'arrêt du processus précédent soit confirmé et qu'aucun outil capable de modifier le projet n'ait démarré pendant l'appel. Une écriture commencée n'est donc jamais rejouée. Les permissions sont celles de l'appel initial. L'attente est annulable et chaque relance est affichée. Chaque tentative peut consommer du quota. Un délai dépassé quatre fois de suite peut occuper environ 43 minutes avec les réglages par défaut.

## Transport de Codex

Le transport WebSocket de Codex peut se couper puis rester muet 300 s. Orcheflow sélectionne donc, par des surcharges `-c` propres à chaque appel, un fournisseur `orcheflow_https` qui garde le service et l'authentification habituels de Codex mais désactive WebSocket. Aucun fichier de configuration n'est modifié et aucune adresse n'est fixée. Un `model_provider` autre que `openai` ou un `openai_base_url` choisi par l'utilisateur, à la racine ou dans le profil actif, est respecté. `ORCHEFLOW_CODEX_WEBSOCKET=1` rétablit le transport par défaut.
