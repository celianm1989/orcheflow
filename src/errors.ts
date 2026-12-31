const messages = {
  AGENT_TIMEOUT: "Le délai de l’agent est dépassé.",
  WORKFLOW_CANCELLED: "Workflow annulé.",
  NETWORK_ERROR: "Échec de la connexion réseau.",
  AUTHENTICATION_ERROR: "Authentification refusée.",
  PERMISSION_DENIED: "Permission refusée.",
  QUOTA_EXHAUSTED: "Quota ou plafond de dépense atteint.",
  RATE_LIMITED: "Limite temporaire de requêtes atteinte.",
  PROVIDER_UNAVAILABLE: "Service du fournisseur indisponible.",
  INVALID_CONFIGURATION: "Configuration invalide.",
  PROCESS_FAILED: "Le processus de l’agent a échoué.",
  INVALID_RESPONSE: "Réponse de l’agent vide ou invalide.",
  INVALID_TASK: "La tâche ne peut pas être vide.",
  UNKNOWN_ERROR: "Cause de l’échec indéterminée.",
} as const;

export type ErrorCode = keyof typeof messages;
export type Provider = "Codex" | "Claude";
export type Stage = "Generator" | "Critic" | "Reviser";
export type LauncherTermination = "not-started" | "confirmed" | "unconfirmed";

interface ErrorContext {
  provider?: Provider;
  stage?: Stage;
  exitCode?: number | null;
  httpStatus?: number;
  timeoutMs?: number;
  launcherTermination?: LauncherTermination;
}

interface ErrorOptions extends ErrorContext {
  cause?: unknown;
  // Only application-owned messages belong here. Keep upstream data in cause.
  message?: string;
}

const potentiallyRetryable = new Set<ErrorCode>(["NETWORK_ERROR", "RATE_LIMITED", "PROVIDER_UNAVAILABLE"]);

export class OrcheflowError<Code extends ErrorCode = ErrorCode> extends Error {
  readonly retryable: boolean;
  readonly provider?: Provider;
  readonly stage?: Stage;
  readonly exitCode?: number | null;
  readonly httpStatus?: number;
  readonly timeoutMs?: number;
  readonly launcherTermination?: LauncherTermination;

  constructor(readonly code: Code, options: ErrorOptions = {}) {
    super(options.message ?? messages[code], { cause: options.cause });
    this.name = "OrcheflowError";
    this.retryable = potentiallyRetryable.has(code);
    this.provider = options.provider;
    this.stage = options.stage;
    this.exitCode = options.exitCode;
    this.httpStatus = options.httpStatus;
    this.timeoutMs = options.timeoutMs;
    this.launcherTermination = options.launcherTermination;
  }
}

const systemCodes = new Map<string, ErrorCode>([
  ["EAI_AGAIN", "NETWORK_ERROR"],
  ["ECONNRESET", "NETWORK_ERROR"],
  ["ECONNREFUSED", "NETWORK_ERROR"],
  ["ENETUNREACH", "NETWORK_ERROR"],
  ["EACCES", "PERMISSION_DENIED"],
  ["EPERM", "PERMISSION_DENIED"],
]);

const openAiCodes = new Map<string, ErrorCode>([
  ["rate_limit_exceeded", "RATE_LIMITED"],
  ["slow_down", "RATE_LIMITED"],
  ["insufficient_quota", "QUOTA_EXHAUSTED"],
  ["credit_balance_exhausted", "QUOTA_EXHAUSTED"],
  ["organization_spend_limit_exceeded", "QUOTA_EXHAUSTED"],
  ["project_spend_limit_exceeded", "QUOTA_EXHAUSTED"],
  ["api_key_spend_limit_exceeded", "QUOTA_EXHAUSTED"],
  ["organization_usage_limit_exceeded", "QUOTA_EXHAUSTED"],
  ["server_is_overloaded", "PROVIDER_UNAVAILABLE"],
]);

const claudeCodes = new Map<string, ErrorCode>([
  ["enforced_spend_limit_reached", "QUOTA_EXHAUSTED"],
  ["schema_compilation_rate_limit_exceeded", "RATE_LIMITED"],
]);

const claudeTypes = new Map<string, ErrorCode>([
  ["authentication_error", "AUTHENTICATION_ERROR"],
  ["permission_error", "PERMISSION_DENIED"],
  ["overloaded_error", "PROVIDER_UNAVAILABLE"],
]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function claudeStatus(status: unknown): number | undefined {
  return typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599
    ? status : undefined;
}

function fromHttpStatus(status: number | undefined): ErrorCode | undefined {
  switch (status) {
    case 401: return "AUTHENTICATION_ERROR";
    case 403: return "PERMISSION_DENIED";
    case 502:
    case 503:
    case 529: return "PROVIDER_UNAVAILABLE";
    default: return undefined;
  }
}

function providerFields(cause: unknown, provider?: Provider): { code?: ErrorCode; httpStatus?: number } {
  if (!isRecord(cause)) {
    return {};
  }
  if (provider === "Claude" && cause.type === "result" && cause.is_error === true) {
    const httpStatus = claudeStatus(cause.api_error_status);
    return { code: fromHttpStatus(httpStatus), httpStatus };
  }
  if (!isRecord(cause.error)) {
    return {};
  }
  const { error } = cause;
  if (provider === "Claude" && cause.type === "error") {
    const code = isRecord(error.details) && typeof error.details.error_code === "string"
      ? claudeCodes.get(error.details.error_code) : undefined;
    return { code: code ?? (typeof error.type === "string" ? claudeTypes.get(error.type) : undefined) };
  }
  if (provider === "Codex") {
    const code = typeof error.code === "string" ? openAiCodes.get(error.code) : undefined;
    return { code: code ?? (error.type === "insufficient_quota" ? "QUOTA_EXHAUSTED" : undefined) };
  }
  return {};
}

export function classifyError(
  cause: unknown,
  context: ErrorContext = {},
  fallback: ErrorCode = "UNKNOWN_ERROR",
): OrcheflowError {
  if (cause instanceof OrcheflowError) {
    return cause;
  }
  const { code, httpStatus } = providerFields(cause, context.provider);
  const systemCode = cause instanceof Error && "code" in cause && typeof cause.code === "string"
    ? systemCodes.get(cause.code) : undefined;
  return new OrcheflowError(code ?? systemCode ?? fallback, { ...context, httpStatus, cause });
}

export function formatError(error: OrcheflowError): string {
  // Never inspect the error object or its cause in a public diagnostic.
  if (error.code === "WORKFLOW_CANCELLED") {
    return messages.WORKFLOW_CANCELLED;
  }
  const where = [error.stage, error.provider].filter(Boolean).join(" / ");
  return (where ? `${where} — ` : "") + `[${error.code}] ${messages[error.code]}` +
    (error.timeoutMs === undefined ? "" : ` Délai ${error.timeoutMs} ms.`) +
    (error.httpStatus === undefined ? "" : ` HTTP ${error.httpStatus}.`) +
    (typeof error.exitCode === "number" ? ` Code processus ${error.exitCode}.` : "");
}
