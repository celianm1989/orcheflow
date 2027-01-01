import type { Dirent } from "node:fs";
import { lstat, open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { throwIfCancelled } from "./cancellation.js";
import { isRecord } from "./errors.js";

export interface ProjectContext {
  files: string[];
  filesTruncated: boolean;
  documents: { path: string; text: string; truncated: boolean }[];
}

const maxFiles = 300;
const maxDirectories = 400;
const maxDocuments = 8;
const maxDocumentChars = 8_000;
const maxTotalChars = 32_000;
const ignoredDirectories = new Set([
  "node_modules", "dist", "build", "out", "coverage", "target", "vendor", "venv", "bin", "obj", "logs", "tmp", "temp", "__pycache__",
]);
const overviewFiles = [
  "readme.md", "readme.txt", "project_state.md", "claude.md", "agents.md",
  "package.json", "pyproject.toml", "requirements.txt", "go.mod", "cargo.toml", "pom.xml",
];
// Names only. A secret pasted into an ordinary file is not detected.
export const sensitiveName = /secret|credential|password|passwd|token|api[-_ ]?key|^id_(rsa|dsa|ecdsa|ed25519)|service[-_]?account|\.(pem|key|pfx|p12|jks|keystore|kdbx|ppk|tfvars|tfstate)$/i;

export const isSensitiveName = (name: string): boolean => sensitiveName.test(name);

function isExcludedName(name: string, isDirectory: boolean): boolean {
  // Dotfiles cover .env, .git, .npmrc and most local tool settings.
  return name.startsWith(".") || isSensitiveName(name) || (isDirectory && ignoredDirectories.has(name.toLowerCase()));
}
const isExcluded = (entry: Dirent): boolean => isExcludedName(entry.name, entry.isDirectory());

export async function listFiles(root: string, signal?: AbortSignal, max = { files: maxFiles, directories: maxDirectories }) {
  const files: string[] = [];
  const queue = [""];
  let visited = 0;
  while (queue.length > 0) {
    throwIfCancelled(signal);
    if (visited++ >= max.directories) return { files, filesTruncated: true };
    const directory = queue.shift()!;
    let entries: Dirent[];
    try {
      entries = await readdir(join(root, directory), { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (isExcluded(entry)) continue;
      const path = directory ? `${directory}/${entry.name}` : entry.name;
      // Symbolic links and junctions are neither, so the walk stays inside the project.
      if (entry.isDirectory()) queue.push(path);
      else if (entry.isFile()) {
        if (files.length >= max.files) return { files, filesTruncated: true };
        files.push(path);
      }
    }
  }
  return { files, filesTruncated: false };
}

export function mentions(request: string, path: string): boolean {
  const name = path.split("/").at(-1)!;
  if (!name.includes(".")) return false;
  const escaped = name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}_.-])${escaped}(?![\\p{L}\\p{N}_-])`, "u").test(request);
}

async function readStart(path: string, maxChars: number) {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(maxChars * 4);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const bytes = buffer.subarray(0, bytesRead);
    if (bytesRead === 0 || bytes.includes(0)) return undefined;
    const text = bytes.toString("utf8");
    return { text: text.slice(0, maxChars), truncated: text.length > maxChars || bytesRead === buffer.length };
  } finally {
    await handle.close();
  }
}

/** Orcheflow reads the project so that the agents need no file access of their own. */
export async function readProjectContext(root: string, request: string, signal?: AbortSignal): Promise<ProjectContext> {
  const { files, filesTruncated } = await listFiles(root, signal);
  const normalized = request.toLowerCase().replaceAll("\\", "/");
  const named = files.filter((path) => mentions(normalized, path));
  // A full path in the request wins over other files that share its name.
  const exact = named.filter((path) => normalized.includes(path.toLowerCase()));
  const overview = overviewFiles.flatMap((name) => files.filter((path) => path.toLowerCase() === name));
  const documents: ProjectContext["documents"] = [];
  let remaining = maxTotalChars;
  for (const path of new Set([...exact, ...named, ...overview])) {
    if (documents.length >= maxDocuments || remaining <= 0) break;
    throwIfCancelled(signal);
    try {
      const document = await readStart(join(root, path), Math.min(maxDocumentChars, remaining));
      if (!document) continue;
      documents.push({ path, ...document });
      remaining -= document.text.length;
    } catch {
      // An unreadable file is left out. The interface lists the files actually sent.
    }
  }
  return { files, filesTruncated, documents };
}

/** Ce qu'un agent en lecture seule peut demander pour explorer le projet. Orcheflow exécute, l'agent n'a aucun outil. */
export type ExploreRequest =
  | { type: "search"; query: string; path?: string }
  | { type: "read"; path: string; startLine: number; endLine: number };
export interface SearchResult { type: "search"; query: string; path?: string; matches: { path: string; line: number; text: string }[]; truncated: boolean; error?: string }
export interface ReadResult { type: "read"; path: string; startLine: number; endLine: number; totalLines: number; text: string; truncated: boolean; error?: string }
export type ExploreResult = SearchResult | ReadResult;

export const exploreLimits = {
  requests: 6, queryChars: 200, matches: 40, matchesPerFile: 8, matchChars: 240,
  lines: 250, chars: 10_000, fileBytes: 1_000_000, scannedBytes: 60_000_000, files: 5_000, directories: 2_000,
};
const notReadable = "Fichier introuvable, exclu ou hors du projet.";

/** Les demandes inexploitables sont écartées. Une liste vide signifie qu'il n'y a rien à exécuter. */
export function parseExploreRequests(value: unknown): ExploreRequest[] {
  const requests: ExploreRequest[] = [];
  const pathOf = (path: unknown) => typeof path === "string" && path.trim() && path.length <= 500 ? path.trim().replaceAll("\\", "/").replace(/^\.\/|\/$/g, "") : undefined;
  for (const item of Array.isArray(value) ? value as unknown[] : []) {
    if (requests.length >= exploreLimits.requests) break;
    if (!isRecord(item)) continue;
    const path = pathOf(item.path);
    if (item.type === "search" && typeof item.query === "string" && item.query.trim().length >= 2) {
      requests.push({ type: "search", query: item.query.trim().slice(0, exploreLimits.queryChars), ...(path && path !== "." ? { path } : {}) });
    }
    if (item.type === "read" && path) {
      const line = (number: unknown, fallback: number) => typeof number === "number" && Number.isInteger(number) && number >= 1 ? number : fallback;
      const startLine = line(item.startLine, 1);
      const endLine = Math.min(Math.max(startLine, line(item.endLine, startLine + exploreLimits.lines - 1)), startLine + exploreLimits.lines - 1);
      requests.push({ type: "read", path, startLine, endLine });
    }
  }
  return requests;
}

/** Applique à un chemin demandé par un agent les exclusions du parcours, et refuse tout lien. Renvoie undefined s'il n'est pas lisible. */
async function readablePath(root: string, path: string): Promise<string | undefined> {
  const parts = path.split("/");
  // Le deux-points couvre les lecteurs et les flux NTFS secondaires, qui contourneraient les noms exclus.
  if (!path || path.length > 500 || /[\0:\\]/.test(path) || parts.some((part) => !part || part === "." || part === ".." || /[. ]$/.test(part))) return;
  let current = await realpath(root);
  for (const [index, part] of parts.entries()) {
    const last = index === parts.length - 1;
    current = join(current, part);
    const info = await lstat(current).catch(() => undefined);
    if (!info || info.isSymbolicLink() || isExcludedName(part, !last || info.isDirectory())) return;
    if (last ? !info.isFile() : !info.isDirectory()) return;
  }
  // Un nom court Windows (SECRET~1) désigne un autre nom que celui contrôlé.
  const canonical = await realpath(current);
  return canonical.toLowerCase() === current.toLowerCase() ? current : undefined;
}

async function readText(path: string): Promise<string | undefined> {
  if ((await stat(path)).size > exploreLimits.fileBytes) return;
  const bytes = await readFile(path);
  return bytes.includes(0) ? undefined : bytes.toString("utf8");
}

/** Recherche un texte littéral, sans distinguer la casse, dans les fichiers que le contexte pourrait lister. */
export async function searchProject(root: string, { query, path }: { query: string; path?: string }, signal?: AbortSignal): Promise<SearchResult> {
  const listed = await listFiles(root, signal, exploreLimits);
  const wanted = query.toLowerCase();
  const scope = path?.toLowerCase();
  const matches: SearchResult["matches"] = [];
  let truncated = listed.filesTruncated;
  let scanned = 0;
  for (const file of listed.files) {
    if (scope && file.toLowerCase() !== scope && !file.toLowerCase().startsWith(`${scope}/`)) continue;
    throwIfCancelled(signal);
    if (matches.length >= exploreLimits.matches || scanned >= exploreLimits.scannedBytes) { truncated = true; break; }
    const text = await readText(join(root, file)).catch(() => undefined);
    if (text === undefined) continue;
    scanned += text.length;
    if (!text.toLowerCase().includes(wanted)) continue;
    let found = 0;
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      const at = line.toLowerCase().indexOf(wanted);
      if (at < 0) continue;
      if (found++ >= exploreLimits.matchesPerFile || matches.length >= exploreLimits.matches) { truncated = true; break; }
      // Une ligne très longue, souvent minifiée, est réduite autour du texte trouvé.
      const from = Math.max(0, at - exploreLimits.matchChars / 2);
      matches.push({ path: file, line: index + 1, text: line.slice(from, from + exploreLimits.matchChars).trim() });
    }
  }
  return { type: "search", query, ...(path ? { path } : {}), matches, truncated };
}

/** Lit une plage de lignes d'un fichier du projet. */
export async function readLines(root: string, { path, startLine, endLine }: { path: string; startLine: number; endLine: number }): Promise<ReadResult> {
  const failure = (error: string): ReadResult => ({ type: "read", path, startLine, endLine, totalLines: 0, text: "", truncated: false, error });
  const file = await readablePath(root, path).catch(() => undefined);
  if (!file) return failure(notReadable);
  const content = await readText(file).catch(() => undefined);
  if (content === undefined) return failure("Fichier binaire, illisible ou trop volumineux.");
  const lines = content.split(/\r?\n/);
  if (startLine > lines.length) return { ...failure(`Ce fichier compte ${lines.length} lignes.`), totalLines: lines.length };
  const end = Math.min(endLine, lines.length, startLine + exploreLimits.lines - 1);
  const text = lines.slice(startLine - 1, end).map((line, index) => `${startLine + index}: ${line}`).join("\n");
  return { type: "read", path, startLine, endLine: end, totalLines: lines.length, text: text.slice(0, exploreLimits.chars), truncated: text.length > exploreLimits.chars };
}

export async function exploreProject(root: string, requests: readonly ExploreRequest[], signal?: AbortSignal): Promise<ExploreResult[]> {
  const results: ExploreResult[] = [];
  for (const request of requests) {
    throwIfCancelled(signal);
    results.push(request.type === "search" ? await searchProject(root, request, signal) : await readLines(root, request));
  }
  return results;
}
