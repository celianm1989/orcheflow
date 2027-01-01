import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, appendFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const original = join(here, '..', 'autonomous-shopping-list');

const healthy = `  items = nextItems;
  errorMessage.textContent = saveItems(storage, items)
    ? ''
    : 'Enregistrement impossible : la liste sera perdue au rechargement.';
`;
// La liste est enregistrée avant d'être remplacée : le dernier changement manque toujours au rechargement.
const broken = `  errorMessage.textContent = saveItems(storage, items)
    ? ''
    : 'Enregistrement impossible : la liste sera perdue au rechargement.';
  items = nextItems;
`;

/**
 * Crée un dépôt Git à partir de la démo, avec un défaut de persistance validé dans l'historique,
 * une modification locale et un fichier non suivi sans rapport avec le bug. La démo d'origine n'est que lue.
 */
export function prepareDemo(target) {
  if (existsSync(target) && readdirSync(target).length) throw new Error(`Le dossier ${target} n’est pas vide. Choisissez-en un autre.`);
  mkdirSync(target, { recursive: true });
  cpSync(original, target, { recursive: true });
  mkdirSync(join(target, 'test', 'support'), { recursive: true });
  cpSync(join(here, 'browser.js'), join(target, 'test', 'support', 'browser.js'));

  const app = join(target, 'public', 'app.js');
  const source = readFileSync(app, 'utf8').replaceAll('\r\n', '\n');
  if (!source.includes(healthy)) throw new Error('La démo d’origine a changé : le défaut ne peut pas être introduit.');
  writeFileSync(app, source.replace(healthy, broken));
  // Sans motif, « node --test » lancerait aussi l'utilitaire du navigateur comme un test.
  const manifest = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'));
  manifest.scripts.test = 'node --test "test/*.test.js"';
  manifest.engines.node = '>=22';
  writeFileSync(join(target, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  appendFileSync(join(target, 'README.md'), '\n`test/support/browser.js` ouvre une page dans Chrome ou Edge sans fenêtre, pour les tests de bout en bout.\n');

  const git = (...args) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', '-c', 'user.name=Demo', '-c', 'user.email=demo@example.invalid', ...args], { cwd: target, stdio: 'pipe' });
  git('init', '--quiet');
  git('add', '--all');
  git('commit', '--quiet', '--no-verify', '-m', 'Liste de courses');

  appendFileSync(join(target, 'public', 'styles.css'), '\n/* Modification locale en cours, sans rapport avec le bug. */\nh1 { letter-spacing: .02em; }\n');
  writeFileSync(join(target, 'notes.md'), 'Fichier non suivi : idées pour la suite.\n');
  return target;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = resolve(process.argv[2] ?? join(tmpdir(), `orcheflow-demo-${Date.now()}`));
  prepareDemo(target);
  console.log(`Copie prête : ${target}`);
  console.log('Symptôme : « Quand j’ajoute un article à la liste et que je recharge la page, il disparaît. »');
}
