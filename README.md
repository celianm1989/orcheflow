# Orcheflow

Orcheflow fait collaborer Codex et Claude sur un projet de votre ordinateur, depuis une interface web locale ou le terminal. Vous composez des équipes d’agents réutilisables d’un projet à l’autre ; Orcheflow répartit la demande, fait contrôler le travail et présente le résultat.

*Orcheflow is a local orchestrator that lets Codex and Claude work together on a project on your computer. The interface and docs are in French; issues and pull requests in English are welcome.*

> Version 0.1, expérimentale. Avec votre permission, les agents modifient des fichiers et Orcheflow lance les scripts du projet. Lisez [la documentation de sécurité](docs/security.md) avant de leur confier un projet important.

## Ce qu’il vous faut

| Prérequis | Détail |
| --- | --- |
| Windows | Les agents réels ne sont pas encore pris en charge sur macOS et Linux. |
| [Node.js](https://nodejs.org/) 22 ou plus récent | Prenez la version LTS. npm est installé avec. |
| [Git](https://git-scm.com/download/win) | Sert à télécharger Orcheflow et à relire les changements proposés avant de les appliquer. |
| **Un** compte, Claude ou ChatGPT | Un seul suffit ; avec les deux, les agents se répartissent le travail. Claude Code demande une offre payante ou un compte Console. Pour Codex, consultez les [offres acceptées](https://github.com/openai/codex). |

Aucun compte n’est nécessaire pour essayer la démonstration.

Pour vérifier Node.js et Git, ouvrez **PowerShell** depuis le menu Démarrer :

```powershell
node --version
git --version
```

Chaque commande doit afficher un numéro de version. Après une installation, fermez puis rouvrez PowerShell.

## 1. Installer Orcheflow

```powershell
git clone https://github.com/celianm1989/orcheflow.git
cd orcheflow
npm.cmd ci
```

## 2. Essayer sans compte

```powershell
npm.cmd run ui -- --demo
```

Ouvrez <http://127.0.0.1:4174> dans votre navigateur. Les agents sont simulés : aucun modèle n’est appelé et aucun fichier n’est modifié. Pour arrêter, revenez dans PowerShell et faites `Ctrl+C`.

## 3. Connecter Claude ou Codex

Suivez au moins une des deux colonnes. Passez bien par npm : Orcheflow ne détecte pas les autres modes d’installation.

| | Claude | Codex |
| --- | --- | --- |
| Installer | `npm.cmd install -g @anthropic-ai/claude-code` | `npm.cmd install -g @openai/codex` |
| Se connecter | `claude.cmd auth login` | `codex.cmd login` |
| Vérifier | `claude.cmd auth status` | `codex.cmd login status` |

Orcheflow utilise cette connexion, sans vous demander de mot de passe ni de clé. Les appels comptent dans les limites de votre compte.

## 4. Utiliser Orcheflow

Depuis le dossier `orcheflow` :

```powershell
npm.cmd run ui
```

1. Ouvrez <http://127.0.0.1:4174>.
2. Cliquez sur **Choisir un dossier…** et sélectionnez votre projet. Vous pouvez coller son chemin dans la barre d’adresse de la fenêtre.
3. Écrivez votre demande, puis cliquez sur **Envoyer**. Pour vous faire aider, choisissez **Guidé** : choisissez votre domaine, votre métier si vous le souhaitez, puis votre mission, et un formulaire prépare le texte. Orcheflow recommande aussi une équipe selon la demande ; vous restez libre de la changer ou de l’ignorer.
4. Si la demande exige de modifier des fichiers, Orcheflow vous demande la permission. Dans un dépôt Git, vous relisez ensuite les changements avant de les appliquer. Ailleurs, les agents écrivent directement dans le dossier : faites-en une copie avant.

L’équipe s’utilise aussi dans le terminal. Cette commande affiche l’aide :

```powershell
npm.cmd run team -- --help
```

## En cas de problème

| Message ou symptôme | Solution |
| --- | --- |
| `node` ou `git` n’est pas reconnu | Installez-le, puis rouvrez PowerShell. |
| « Aucune CLI trouvée » | Refaites l’étape 3 avec npm. |
| « Le port 4174 est déjà utilisé » | Lancez `$env:ORCHEFLOW_UI_PORT = '4175'`, relancez Orcheflow et ouvrez <http://127.0.0.1:4175>. |
| Claude ne peut écrire aucun fichier | Lancez Orcheflow depuis PowerShell, pas depuis une session Claude Code. |

Pour un autre problème, [ouvrez une issue](https://github.com/celianm1989/orcheflow/issues).

## Tests

```powershell
npm.cmd run typecheck
npm.cmd test
```

Les tests utilisent des agents simulés.

## Documentation

- [Interface](docs/ui.md)
- [Sécurité](docs/security.md)
- [État du projet et décisions](PROJECT_STATE.md)

## Contribuer

Tout le monde peut participer : voir [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE). Orcheflow est un projet indépendant, sans lien avec OpenAI ni Anthropic.
