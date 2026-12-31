import timers from "node:timers/promises";
import { throwIfCancelled } from "./cancellation.js";
import { OrcheflowError, type ErrorCode, type Provider } from "./errors.js";

/** Attentes avant chacune des trois relances d'un appel resté sans réponse. */
export const connectionRetryDelaysMs: readonly number[] = [30_000, 60_000, 90_000];

export interface AgentRetry {
  type: "agent.retry";
  provider: Provider;
  retry: number;
  maxRetries: number;
  delayMs: number;
  errorCode: ErrorCode;
}

/** L'ancien processus est arrêté avec certitude : il ne peut plus agir en parallèle de la relance. */
function hasStopped(error: OrcheflowError): boolean {
  return error.launcherTermination === "confirmed" || Number.isInteger(error.exitCode);
}

/**
 * Relance un appel après un délai dépassé ou une connexion perdue, avec une attente croissante.
 * `hasActed` signale qu'un outil a pu modifier le projet pendant l'appel : il n'est alors jamais rejoué.
 */
export async function retryLostCalls(
  provider: Provider,
  invoke: () => Promise<string>,
  hasActed: () => boolean,
  delaysMs: readonly number[],
  onRetry: (retry: AgentRetry) => void,
  signal?: AbortSignal,
): Promise<string> {
  for (let retry = 1; ; retry++) {
    try {
      return await invoke();
    } catch (error) {
      const delayMs = delaysMs[retry - 1];
      if (delayMs === undefined || !(error instanceof OrcheflowError) || !["AGENT_TIMEOUT", "NETWORK_ERROR"].includes(error.code) ||
          !hasStopped(error) || hasActed()) throw error;
      throwIfCancelled(signal, provider);
      onRetry({ type: "agent.retry", provider, retry, maxRetries: delaysMs.length, delayMs, errorCode: error.code });
      try {
        await timers.setTimeout(delayMs, undefined, { signal });
      } catch (cause) {
        throwIfCancelled(signal, provider);
        throw cause;
      }
    }
  }
}
