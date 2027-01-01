import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { promisify } from "node:util";
import { throwIfCancelled } from "./cancellation.js";
import type { Confinement } from "./project-checks.js";
import { isSensitiveName } from "./project-context.js";
import type { FileSnapshot } from "./file-snapshot.js";

const run = promisify(execFile);
const prefix = "orcheflow-copie-";
const copyLimits = { files: 20_000, bytes: 500_000_000 };
const maxDiffChars = 200_000;
/** Une copie abandonnée par un serveur arrêté est supprimée après ce délai. */
const staleAfterMs = 7 * 24 * 3_600_000;
const sourceExtension = /\.(?:[cm]?[jt]sx?|css|scss|less|html?|vue|svelte|astro|py|rb|php|go|rs|java|kt|cs|c|cc|cpp|h|hpp|swift|dart|lua|sql|mdx?)$/i;

/** Fichiers de secrets, jamais copiés. Un fichier de code nommé « token.ts » n'en est pas un. */
export const isSecretFile = (name: string): boolean =>
  /^\.env(?!\.(?:example|sample|template)$)/i.test(name) || /^\.(?:npmrc|netrc|pypirc|git-credentials)$/i.test(name) || (isSensitiveName(name) && !sourceExtension.test(name));

const hash = (content: Buffer) => createHash("sha256").update(content).digest("hex");
/** `undefined` : le fichier n'existe pas. Un lien ou un dossier n'est jamais lu comme un fichier. */
async function read(path: string): Promise<Buffer | undefined> {
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT" || error.code === "ENOTDIR") return; throw error; });
  if (!info) return;
  if (!info.isFile()) throw new Error("Ce chemin ne désigne pas un fichier ordinaire.");
  return readFile(path);
}
/** Windows ne distingue pas la casse : Git peut enregistrer un dossier sous une autre casse que celle du disque. */
const samePath = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
const hashOf = async (path: string) => { const content = await read(path); return content && hash(content); };

async function inBatches<T>(items: readonly T[], work: (item: T) => Promise<void>, size = 16): Promise<void> {
  for (let index = 0; index < items.length; index += size) await Promise.all(items.slice(index, index + size).map(work));
}

/** Les réglages Git de l'environnement ou du dépôt ne doivent ni changer de dépôt, ni lancer un programme. */
async function git(cwd: string, args: string[], signal?: AbortSignal): Promise<string> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  const { stdout } = await run("git", ["-c", "core.fsmonitor=false", "-c", "core.quotepath=false", ...args], {
    cwd, signal, windowsHide: true, maxBuffer: 64_000_000, encoding: "utf8", env: { ...env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
  });
  return stdout;
}

function insideRepository(root: string): boolean {
  for (let folder = root; ; folder = dirname(folder)) {
    if (existsSync(join(folder, ".git"))) return true;
    if (dirname(folder) === folder) return false;
  }
}

export interface ProposedFile {
  path: string;
  status: "added" | "modified" | "deleted";
  additions: number;
  deletions: number;
  /** Blocs « @@ » d'un diff unifié. Vide pour un fichier binaire. */
  diff: string;
  binary: boolean;
  truncated: boolean;
  /** Empreinte du fichier au départ. Absente pour un ajout. */
  before?: string;
  /** Empreinte du contenu montré : seul ce contenu peut être appliqué. Absente pour une suppression. */
  result?: string;
}
export type ApplyOutcome = "applied" | "conflict";

/**
 * Empreinte actuelle d'un fichier du projet. « illisible » : un lien ou une erreur ne permet pas de confirmer son état.
 */
export const currentHash = (folder: string, path: string): Promise<string | undefined> => hashOf(join(folder, path)).catch(() => "illisible");

/** Crée les dossiers manquants un à un et refuse un lien qui sortirait du projet. */
async function prepareFolder(root: string, path: string): Promise<void> {
  let folder = root;
  for (const part of path.split("/").slice(0, -1)) {
    folder = join(folder, part);
    await mkdir(folder).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
    if (!samePath(await realpath(folder), folder)) throw new Error("Le dossier de destination sort du projet.");
  }
}

/**
 * Écrit un seul changement dans le dossier du développeur, s'il correspond encore à l'état de départ.
 * Un contenu déjà présent est reconnu sans être réécrit. `tag` nomme le brouillon : une seconde tentative remplace celui d'un arrêt brutal.
 */
export async function applyChange(folder: string, { path, before, result }: Pick<ProposedFile, "path" | "before" | "result">, content: Buffer | undefined, tag: string): Promise<ApplyOutcome> {
  const canonical = await realpath(folder);
  const target = join(canonical, path);
  if (!target.startsWith(canonical + sep)) throw new Error("Chemin hors du projet.");
  if (result && (!content || hash(content) !== result)) throw new Error("Le contenu ne correspond plus au diff affiché.");
  const now = await currentHash(canonical, path);
  if (now === result) return "applied";
  if (now !== before) return "conflict";
  await prepareFolder(canonical, path);
  if (!content) { await unlink(target); return "applied"; }
  // Le contenu est écrit à côté, puis échangé : une interruption ne laisse pas de fichier à moitié écrit.
  const draft = `${target}.${tag}.orcheflow`;
  try {
    await rm(draft, { force: true });
    await writeFile(draft, content, { flag: "wx" });
    if (await currentHash(canonical, path) !== before) return "conflict";
    await rename(draft, target);
  } finally { await rm(draft, { force: true }).catch(() => {}); }
  return "applied";
}

/** Copie de travail qui part de l'état réel du dossier. Rien n'est écrit dans le projet : voir `applyChange`. */
export interface IsolatedWorkspace {
  readonly id: string;
  /** Dossier du développeur. */
  readonly source: string;
  /** Dossier où les agents écrivent et où les vérifications s'exécutent. */
  readonly root: string;
  readonly confinement: Confinement;
  readonly fileCount: number;
  /** Fichiers laissés hors de la copie : secrets et liens. */
  readonly omitted: readonly string[];
  snapshot(signal?: AbortSignal): Promise<FileSnapshot>;
  /** Le fichier existait-il dans le dossier du développeur ? */
  has(path: string): boolean;
  /** Rend à un fichier de la copie son contenu de départ. */
  restore(path: string): Promise<void>;
  diff(paths: Iterable<string>): Promise<ProposedFile[]>;
  /** Contenu proposé, pour le conserver au-delà de la copie. */
  content(path: string): Promise<Buffer | undefined>;
  /** Remet dans la copie un changement déjà proposé. Renvoie faux si le fichier de départ n'est plus le même. */
  overlay(file: Pick<ProposedFile, "path" | "before">, content: Buffer | undefined): Promise<boolean>;
  dispose(): Promise<void>;
}

async function removeStale(folder: string): Promise<void> {
  for (const name of await readdir(folder).catch(() => [])) {
    if (!name.startsWith(prefix)) continue;
    const path = join(folder, name);
    const info = await lstat(path).catch(() => undefined);
    if (info?.isDirectory() && Date.now() - info.mtimeMs > staleAfterMs) await rm(path, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Prépare la copie d'un dépôt Git : fichiers suivis, modifications locales et fichiers non suivis, sans les fichiers ignorés.
 * Renvoie undefined hors d'un dépôt, ou si Git n'y suit aucun fichier. `problem` : un dépôt est là, mais la copie est impossible.
 */
export async function isolateWorkspace(source: string, signal?: AbortSignal, id: string = randomUUID()): Promise<IsolatedWorkspace | { problem: string } | undefined> {
  if (!insideRepository(source)) return;
  let listed: string[];
  try {
    listed = [...new Set((await git(source, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], signal)).split("\0").filter(Boolean))];
  } catch {
    throwIfCancelled(signal);
    return { problem: "Git n’a pas pu lister les fichiers de ce dépôt. Vérifiez que Git est installé et que « git status » fonctionne dans ce dossier." };
  }
  if (!listed.length) return;
  if (listed.length > copyLimits.files) return { problem: `Ce dossier compte plus de ${copyLimits.files} fichiers : choisissez un sous-dossier pour travailler dans une copie.` };

  await removeStale(tmpdir());
  const temporary = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  const dispose = () => rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  const root = join(temporary, "travail");
  const base = join(temporary, "depart");
  const scratch = join(temporary, "tmp");
  const original = new Map<string, string>();
  const omitted: string[] = [];
  const canonical = await realpath(source);
  const folders = new Map<string, boolean>();
  /** Un dossier atteint par une jonction sort du projet : il n'est ni lu, ni écrit. */
  const ownFolder = async (path: string) => {
    const folder = dirname(join(canonical, path));
    if (!folders.has(folder)) folders.set(folder, await realpath(folder).then((real) => samePath(real, folder), () => false));
    return folders.get(folder)!;
  };
  try {
    await Promise.all([root, base, scratch].map((folder) => mkdir(folder)));
    let bytes = 0;
    await inBatches(listed, async (path) => {
      throwIfCancelled(signal);
      const info = await lstat(join(canonical, path)).catch(() => undefined);
      if (!info || info.isDirectory()) return; // Supprimé localement, ou sous-module.
      if (!info.isFile() || isSecretFile(basename(path)) || !await ownFolder(path)) { omitted.push(path); return; }
      bytes += info.size;
      if (bytes > copyLimits.bytes) return;
      const [reference, copy] = [join(base, path), join(root, path)];
      await Promise.all([mkdir(dirname(reference), { recursive: true }), mkdir(dirname(copy), { recursive: true })]);
      await copyFile(join(canonical, path), reference);
      await copyFile(reference, copy);
      original.set(path, hash(await readFile(reference)));
    });
    if (bytes > copyLimits.bytes) {
      await dispose();
      return { problem: `Ce dossier dépasse ${copyLimits.bytes / 1_000_000} Mo : choisissez un sous-dossier pour travailler dans une copie.` };
    }
  } catch (error) {
    await dispose().catch(() => {});
    throwIfCancelled(signal);
    throw error;
  }

  async function compare(path: string): Promise<ProposedFile | undefined> {
    const before = original.get(path);
    const result = await hashOf(join(root, path)).catch(() => undefined);
    if (before === result) return;
    // La référence sert aussi à montrer le diff : une référence altérée le rendrait trompeur.
    if (before && await hashOf(join(base, path)) !== before) throw new Error("La référence de la copie a été modifiée.");
    const sides = [before ? `depart/${path}` : "/dev/null", result ? `travail/${path}` : "/dev/null"];
    const output = await git(temporary, ["-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "diff", "--no-index", "--no-ext-diff", "--no-textconv", "--no-color", "--unified=3", "--", ...sides])
      .catch((error: { code?: unknown; stdout?: string }) => { if (error.code === 1) return error.stdout ?? ""; throw error; });
    const start = output.search(/^@@ /m);
    const diff = start < 0 ? "" : output.slice(start);
    const count = (sign: string) => diff.split("\n").filter((line) => line.startsWith(sign)).length;
    return { path, status: !before ? "added" : !result ? "deleted" : "modified", additions: count("+"), deletions: count("-"),
      diff: diff.slice(0, maxDiffChars), binary: /^Binary files /m.test(start < 0 ? output : output.slice(0, start)), truncated: diff.length > maxDiffChars, ...(before ? { before } : {}), ...(result ? { result } : {}) };
  }

  return {
    id, source, root, omitted, confinement: { writable: [root], temporary: scratch },
    get fileCount() { return original.size; },
    has: (path) => original.has(path),
    async snapshot(signal) {
      const snapshot: FileSnapshot = new Map();
      const pending = [""];
      while (pending.length) {
        throwIfCancelled(signal);
        const folder = pending.pop()!;
        for (const entry of await readdir(join(root, folder), { withFileTypes: true }).catch(() => [])) {
          const path = folder ? `${folder}/${entry.name}` : entry.name;
          if (entry.isDirectory()) { if (entry.name !== "node_modules" && entry.name !== ".git") pending.push(path); }
          else if (entry.isFile()) {
            const info = await stat(join(root, path)).catch(() => undefined);
            if (info) snapshot.set(path, `${info.size}:${info.mtimeMs}`);
          }
        }
      }
      return snapshot;
    },
    async restore(path) {
      const target = join(root, path);
      if (!original.has(path)) { await rm(target, { force: true }); return; }
      await mkdir(dirname(target), { recursive: true });
      await copyFile(join(base, path), target);
    },
    async diff(paths) {
      const files: ProposedFile[] = [];
      for (const path of [...new Set(paths)].sort()) {
        const file = await compare(path);
        if (file) files.push(file);
      }
      return files;
    },
    content: (path) => read(join(root, path)),
    async overlay({ path, before }, content) {
      const target = join(root, path);
      if (!target.startsWith(root + sep) || original.get(path) !== before) return false;
      if (!content) { await rm(target, { force: true }); return true; }
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
      return true;
    },
    dispose,
  };
}
