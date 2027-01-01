import { stat } from "node:fs/promises";
import { join } from "node:path";
import { listFiles } from "./project-context.js";

/** Dossier laissé dans certains projets par l'ancien mode Produit autonome. Il ne compte pas parmi les fichiers modifiés. */
export const relayDirectory = ".orcheflow";
const maxListedFiles = { files: 5_000, directories: 2_000 };

export type FileSnapshot = Map<string, string>;

/** Taille et date des fichiers du projet, avec les mêmes exclusions que le contexte transmis aux agents. */
export async function snapshotFiles(root: string, signal?: AbortSignal): Promise<FileSnapshot> {
  const { files } = await listFiles(root, signal, maxListedFiles);
  const snapshot: FileSnapshot = new Map();
  for (const path of files) {
    try {
      const { size, mtimeMs } = await stat(join(root, path));
      snapshot.set(path, `${size}:${mtimeMs}`);
    } catch { /* Un fichier disparu entre-temps est omis. */ }
  }
  return snapshot;
}

export function changedSince(before: FileSnapshot, after: FileSnapshot): string[] {
  return [...after].filter(([path, mark]) => before.get(path) !== mark).map(([path]) => path);
}
