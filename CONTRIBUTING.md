# Contribuer à Orcheflow

Toutes les contributions sont bienvenues : signalement de bug, idée, documentation, traduction ou code. Vous pouvez écrire en français ou en anglais.

*Contributions are welcome in French or English.*

## Signaler un problème ou proposer une idée

Ouvrez une [issue](https://github.com/celianm1989/orcheflow/issues). Pour un bug, indiquez ce que vous avez fait, ce que vous attendiez, ce qui s’est passé, ainsi que vos versions de Windows et de Node.js.

Les issues sont publiques. N’y mettez ni clé, ni jeton, ni conversation privée. Pour une faille de sécurité, n’en publiez pas les détails : ouvrez une issue qui demande seulement un moyen de contact privé.

## Proposer un changement

1. Pour un changement important, ouvrez d’abord une issue afin d’en discuter.
2. Créez un fork, puis une branche.
3. Installez le projet en suivant le [README](README.md).
4. Faites un changement ciblé, avec un test si le comportement change.
5. Lancez les vérifications :

   ```powershell
   npm.cmd run typecheck
   npm.cmd test
   ```

6. Ouvrez une pull request qui explique le problème et la solution.

Les tests ne doivent jamais appeler de vrais agents : utilisez les agents simulés. Un nouveau fichier de test doit être ajouté au script `test` de `package.json`. Si vous touchez aux permissions ou aux connecteurs, mettez à jour [docs/security.md](docs/security.md).

## Licence des contributions

En proposant une contribution, vous acceptez qu’elle soit publiée sous la [licence MIT](LICENSE) du projet et confirmez avoir le droit de la partager.

Restez respectueux dans les échanges.
