# Liste de courses

Petit site local en HTML, CSS et JavaScript natifs, sans dépendance externe.

## Installation (PowerShell)

Prérequis : Node.js 20 ou plus récent, fourni avec npm.

```powershell
node --version
npm.cmd --version
```

Aucun `npm install` n'est nécessaire. Placez-vous dans le dossier qui contient ce README :

```powershell
Set-Location "C:\chemin\vers\autonomous-shopping-list"
```

## Lancement

```powershell
npm.cmd start
```

Laissez ce terminal ouvert, puis, dans une seconde fenêtre PowerShell :

```powershell
Start-Process "http://127.0.0.1:4173"
```

`Ctrl+C` arrête le serveur. Si le port est occupé :

```powershell
$env:PORT = "4180"
npm.cmd start
```

Ouvrez alors `http://127.0.0.1:4180`.

La liste est enregistrée dans `localStorage` : elle est propre au profil du navigateur
**et à l'adresse exacte**. Changer de port, ou utiliser `localhost` à la place de
`127.0.0.1`, affiche donc une autre liste.

## Tests

```powershell
npm.cmd test
$LASTEXITCODE
```

Le code de sortie attendu est `0`. La suite couvre l'ajout, le basculement dans les deux
sens, la suppression, la restauration depuis un stockage simulé et le serveur local.
Elle ne pilote pas de navigateur : l'interface se vérifie avec le parcours ci-dessous.

## Vérification manuelle

1. Ajouter « Pain » et « Lait » : ils apparaissent avec le statut « Non acheté ».
2. Cocher « Pain », le décocher, puis le cocher à nouveau : le statut suit.
3. Supprimer « Lait », puis recharger la page : seul « Pain » reste, « Acheté ».
4. Refaire le parcours au clavier : `Tab` / `Maj+Tab` pour se déplacer, `Entrée` pour
   ajouter, `Espace` pour cocher, `Entrée` ou `Espace` pour supprimer. Le focus reste visible.
   Maintenir `Entrée` sur « Supprimer » ne retire qu'un seul article.
5. Dans les outils de développement, choisir une largeur de 320 px et ajouter un nom long
   sans espace : aucun défilement horizontal ne doit apparaître.

## Structure

- `public/store.js` : opérations sur la liste et persistance
- `public/app.js` : interface
- `public/index.html`, `public/styles.css` : page et styles
- `server.js`, `start.js` : serveur HTTP local
- `test/` : tests `node:test`
