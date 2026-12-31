import { randomUUID } from "node:crypto";
import { mkdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ProductBrief, ProductReview } from "./product-workflow.js";
import type { ProjectCheck } from "./project-checks.js";
import { listFiles } from "./project-context.js";
import { redact } from "./redact.js";

export const relayDirectory = ".orcheflow";
const maxText = 1_000;
const maxItems = 50;
const maxChangedFiles = 500;
const maxListedFiles = { files: 5_000, directories: 2_000 };

export interface RelayState {
  status: "implementing" | "reviewing" | "correcting" | "succeeded" | "needs-input" | "failed" | "interrupted";
  brief: ProductBrief;
  changedFiles: string[];
  checks: ProjectCheck[];
  review?: ProductReview;
  correctionCycles: number;
  errorCode?: string;
}

export interface RunRelay {
  /** Chemin relatif au dossier de travail. */
  readonly path: string;
  /** Vrai si le dernier état a bien été enregistré. */
  readonly saved: boolean;
  /** Le relais commence avec le cadrage; un échec d'enregistrement n'interrompt pas l'exécution. */
  update(patch: Partial<RelayState>): Promise<void>;
}

const text = (value: string) => {
  const safe = redact(value);
  return safe.length > maxText ? `${safe.slice(0, maxText)}…` : safe;
};
const texts = (values: string[]) => values.slice(0, maxItems).map(text);

/** Champs choisis un à un : ni demande, ni prompt, ni réponse brute, ni sortie de commande. */
function toDocument({ status, brief, changedFiles, checks, review, correctionCycles, errorCode }: RelayState) {
  return {
    status,
    brief: {
      vision: text(brief.vision), scope: texts(brief.scope),
      acceptanceCriteria: texts(brief.acceptanceCriteria), assumptions: texts(brief.assumptions),
    },
    changedFiles: changedFiles.slice(0, maxChangedFiles),
    checks: checks.map(({ script, status, exitCode, durationMs }) => ({ script, status, exitCode, durationMs })),
    remaining: review && {
      criteria: review.acceptance.filter((item) => item.status !== "met").slice(0, maxItems)
        .map((item) => ({ criterion: text(item.criterion), status: item.status, evidence: text(item.evidence) })),
      blockingFindings: texts(review.blockingFindings),
    },
    correctionCycles,
    errorCode,
  };
}

/** Crée les dossiers un à un et refuse un lien ou une jonction qui sortirait du projet. */
async function prepareDirectory(root: string): Promise<string> {
  let directory = await realpath(root);
  for (const name of [relayDirectory, "runs"]) {
    directory = join(directory, name);
    await mkdir(directory).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
    if (await realpath(directory) !== directory) throw new Error("Le dossier de relais sort du projet.");
  }
  // Exclut le dossier de Git sans toucher au .gitignore du projet.
  await writeFile(join(directory, "..", ".gitignore"), "*\n", { flag: "wx" })
    .catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
  return directory;
}

export function createRunRelay(root: string, project: string): RunRelay {
  const id = randomUUID();
  const createdAt = new Date().toISOString();
  let state: RelayState | undefined;
  let saved = false;
  return {
    path: `${relayDirectory}/runs/${id}.json`,
    get saved() { return saved; },
    async update(patch) {
      if (!state && !patch.brief) return;
      state = { status: "implementing", changedFiles: [], checks: [], correctionCycles: 0, ...state, ...patch } as RelayState;
      saved = false;
      let temporary: string | undefined;
      try {
        const directory = await prepareDirectory(root);
        temporary = join(directory, `${id}.tmp`);
        // La mémoire d'Orcheflow fait foi : le fichier est réécrit en entier et jamais relu.
        await writeFile(temporary, `${JSON.stringify({
          version: 1, id, project, createdAt, updatedAt: new Date().toISOString(), ...toDocument(state),
        }, null, 2)}\n`);
        await rename(temporary, join(directory, `${id}.json`));
        saved = true;
      } catch {
        if (temporary) await rm(temporary, { force: true }).catch(() => {});
      }
    },
  };
}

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
