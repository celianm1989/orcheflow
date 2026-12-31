import { execFile } from "node:child_process";
import { isRecord } from "../errors.js";
import { modelPattern } from "../agent-role.js";

export interface ListedModel { id: string; label: string }

/** Lit le catalogue de `codex debug models`. Les modèles masqués par Codex sont omis. */
export function parseCodexModels(output: string): ListedModel[] {
  const data: unknown = JSON.parse(output);
  if (!isRecord(data) || !Array.isArray(data.models)) throw new Error("Catalogue Codex illisible.");
  return data.models.flatMap((model: unknown) =>
    isRecord(model) && model.visibility === "list" && typeof model.slug === "string" && modelPattern.test(model.slug)
      ? [{ id: model.slug, label: typeof model.display_name === "string" ? model.display_name.slice(0, 80) : model.slug }] : []);
}

function run(script: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [script, "debug", "models", ...args], {
      timeout: 20_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true, encoding: "utf8",
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
  });
}

/** Aucun appel de génération. Sans réseau, le catalogue livré avec la CLI est utilisé. */
export async function listCodexModels(script: string): Promise<ListedModel[]> {
  try { return parseCodexModels(await run(script, [])); }
  catch { return parseCodexModels(await run(script, ["--bundled"])); }
}
