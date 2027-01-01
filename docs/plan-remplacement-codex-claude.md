# Plan de développement d’Orcheflow

## Objectif

Faire d’Orcheflow l’outil quotidien pour corriger un bug dans un dépôt existant. Pour les trois jalons, les appels aux modèles passent exclusivement par Codex CLI ou Claude Code avec la session d’abonnement du développeur. Un seul abonnement doit suffire pour accomplir le parcours complet, sans clé d’API.

Le scénario de référence est une liste dont les éléments disparaissent après rechargement. Le développeur décrit le symptôme sans donner de nom de fichier. Orcheflow localise la cause, reproduit le bug, propose une correction vérifiée et présente les changements. Le développeur peut les garder ou les annuler en conservant ses propres modifications.

## Jalon 1 — Corriger un bug de bout en bout

| Lot | Travail à livrer | Critère d’acceptation |
|---|---|---|
| 1. Établir le point de comparaison | Préparer une copie de la démo de liste avec un défaut reproductible et une modification locale indépendante. Consigner la commande de démarrage, le symptôme et le résultat attendu. Exécuter la même demande depuis le même état initial dans Orcheflow puis directement dans la CLI du même abonnement. | Pour chaque parcours, on dispose du résultat fonctionnel, du temps jusqu’au correctif vérifié, du nombre d’interventions humaines et du diff final. |
| 2. Explorer le code en lecture seule | Étendre le contexte actuel avec une recherche de texte, la lecture de plages de lignes et la possibilité pour l’agent de demander une seconde recherche. Appliquer les limites de chemin et de volume à chaque lecture. Commencer dans `src/project-context.ts` et connecter ces opérations aux missions d’analyse de `src/team.ts`. | À partir du seul symptôme, l’agent retrouve le code de sauvegarde et cite les lignes pertinentes. Ce parcours fonctionne aussi lorsque le fichier utile est absent de la sélection initiale. |
| 3. Préparer et revoir les changements | Prendre comme référence le contenu du dossier au début de la mission, y compris les modifications locales et les fichiers non suivis. Faire travailler l’agent dans une copie isolée pour le premier parcours Git. Afficher les ajouts, modifications et suppressions dans l’interface. Permettre l’application par fichier. Vérifier avant application que le fichier source correspond encore à sa référence. | Un fichier ajouté, un fichier modifié et un fichier supprimé apparaissent dans le diff. Refuser la proposition laisse le dossier intact. Si le développeur édite le même fichier entre-temps, Orcheflow signale le conflit et conserve son édition. |
| 4. Exécuter et prouver le correctif | Étendre `src/project-checks.ts` pour lancer un test nommé dans un projet npm, avec arguments structurés, délai, annulation et sortie capturée. Isoler l’exécution du projet et appliquer les permissions de fichiers et de réseau. Relier la preuve obtenue au critère de la mission. | Le même test reproduit le défaut avant la correction et passe après. Pour la démo, un test navigateur ajoute un élément, recharge la page et vérifie sa présence. La commande, son résultat et le diff sont consultables ensemble. |

Les lots 2 et 3 peuvent avancer indépendamment après la préparation du scénario. Le premier jalon est livré lorsque le parcours complet réussit depuis l’interface Équipe et que la suite existante passe toujours.

## Jalon 2 — Reprendre le travail depuis le web ou le terminal

1. Persister côté serveur l’identifiant de session, le projet, les décisions, la dernière mission terminée, les vérifications et la proposition de changements. Réutiliser le mécanisme de reprise du mode Équipe. Garder les conversations existantes accessibles depuis le navigateur.
2. Exposer le mode Équipe depuis `src/cli.ts`. Prévoir les opérations de démarrage, de reprise et de consultation du diff. Faire utiliser au terminal et à l’interface web la même exécution et les mêmes permissions.
3. Vérifier le passage d’une interface à l’autre. Démarrer dans le navigateur, interrompre après un test, redémarrer le serveur et reprendre dans le terminal. La session doit retrouver le diff et la preuve déjà produits. Une application de patch déjà terminée ne doit pas être rejouée.

**Décision à l’issue du jalon.** Refaire la comparaison sur un petit lot de tickets issus de dépôts existants, comprenant une régression multifichier, une suppression et un correctif sur un dossier déjà modifié. Utiliser des copies identiques, les mêmes critères et, lorsque possible, les mêmes modèles. Corriger les échecs récurrents avant de passer au jalon suivant.

## Jalon 3 — Livrer avec un seul abonnement, Claude ou Codex

1. Permettre de choisir Claude Code ou Codex CLI pour le projet. Confier la connexion à la CLI officielle et vérifier que le mode d’accès utilisé correspond à l’abonnement. Si ce mode ne peut pas être confirmé, expliquer comment vérifier la connexion avant de lancer une mission.
2. Affecter l’analyse, l’écriture et la revue au fournisseur choisi. Conserver les vérifications reproductibles du jalon 1 pour étayer la revue.
3. Si la session expire ou que le quota est atteint, sauvegarder la progression. Permettre la reprise avec le même abonnement après reconnexion ou rétablissement du quota.
4. Rejouer le même ticket dans deux installations distinctes, l’une avec Claude Code seul, l’autre avec Codex CLI seul. Pour chacune, obtenir le test avant et après correction, le diff et la reprise après interruption, sans configurer de clé d’API.

**Première tâche à ouvrir.** Préparer le scénario de régression dans une copie de `demos/autonomous-shopping-list`, écrire son test de reproduction et relever les résultats de départ. Ce scénario servira de test d’acceptation commun à la recherche, à la revue du diff et à l’exécution ciblée.
