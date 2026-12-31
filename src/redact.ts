/** Masque les formes courantes de secrets. Filtre partiel : il ne reconnaît pas tous les formats. */
export function redact(value: string): string {
  return value
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/\b(?:sk|ghp|gho|github_pat|xox[abp])[-_][A-Za-z0-9_-]{16,}/g, "[REDACTED]")
    .replace(/\b(api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret)\b([\s:=]+)([^\s,;]+)/gi, "$1$2[REDACTED]");
}
