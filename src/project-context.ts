import type { Dirent } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { throwIfCancelled } from "./cancellation.js";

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

function isExcluded(entry: Dirent): boolean {
  // Dotfiles cover .env, .git, .npmrc and most local tool settings.
  return entry.name.startsWith(".") || isSensitiveName(entry.name) ||
    (entry.isDirectory() && ignoredDirectories.has(entry.name.toLowerCase()));
}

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
