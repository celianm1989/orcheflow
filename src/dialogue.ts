export type AgentAccessMode = "read-only" | "workspace-write";

/** Question posée à l'utilisateur pendant une exécution, puis sa réponse. */
export interface DialogueQuestion {
  id: string;
  text: string;
  kind: "single" | "multiple" | "free";
  options: string[];
  allowOther: boolean;
  /** Équipes de projet : ce qui rend la décision nécessaire, puis la conséquence de chaque option, dans le même ordre. */
  context?: string;
  consequences?: string[];
}
export interface DialogueAnswer { values: string[]; other?: string }

export function validQuestion(value: unknown): Omit<DialogueQuestion, "id"> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return;
  const q = value as Record<string, unknown>;
  if (typeof q.text !== "string" || !q.text.trim() || q.text.length > 1200 ||
      !["single", "multiple", "free"].includes(String(q.kind))) return;
  const options = q.options === undefined ? [] : q.options;
  if (!Array.isArray(options) || options.length > 8 || !options.every((item) => typeof item === "string" && item.length <= 160)) return;
  const kind = q.kind as DialogueQuestion["kind"];
  if (kind !== "free" && options.length < 2) return;
  return { text: q.text.trim(), kind, options, allowOther: q.allowOther === true };
}
