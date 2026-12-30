import timers from "node:timers/promises";
import { throwIfCancelled } from "./cancellation.js";
import { OrcheflowError } from "./errors.js";

export interface RetryPolicy {
  maxAttempts: number;
  delayMs: number;
}

const defaultRetryPolicy: RetryPolicy = { maxAttempts: 1, delayMs: 2000 };

export function validateRetryPolicy(policy: RetryPolicy = defaultRetryPolicy): RetryPolicy {
  const { maxAttempts, delayMs } = policy;
  if ((maxAttempts !== 1 && maxAttempts !== 2) ||
      !Number.isInteger(delayMs) || delayMs < 0 || delayMs > 5000) {
    throw new OrcheflowError("INVALID_CONFIGURATION", {
      message: "La relance exige 1 ou 2 tentatives et un délai entier entre 0 et 5000 ms.",
    });
  }
  return { maxAttempts, delayMs };
}

export function retryPolicyFromEnv(env: NodeJS.ProcessEnv): RetryPolicy {
  function readInteger(name: string, defaultValue: number): number {
    const value = env[name];
    if (value === undefined) {
      return defaultValue;
    }
    if (!/^\d+$/.test(value)) {
      throw new OrcheflowError("INVALID_CONFIGURATION", { message: `${name} doit être un entier.` });
    }
    return Number(value);
  }
  return {
    maxAttempts: readInteger("ORCHEFLOW_RETRY_MAX_ATTEMPTS", defaultRetryPolicy.maxAttempts),
    delayMs: readInteger("ORCHEFLOW_RETRY_DELAY_MS", defaultRetryPolicy.delayMs),
  };
}

export async function runWithRetry(
  invoke: () => Promise<string>,
  policy: RetryPolicy,
  signal?: AbortSignal,
  onRetry?: (nextAttempt: number, delayMs: number) => void,
): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    throwIfCancelled(signal);
    try {
      return await invoke();
    } catch (error) {
      // Only a structured refusal to admit the request, followed by local close,
      // provides enough evidence. Network and gateway failures can hide active work.
      if (attempt >= policy.maxAttempts || !(error instanceof OrcheflowError) ||
          !error.retryable || error.code !== "RATE_LIMITED" || !Number.isInteger(error.exitCode)) {
        throw error;
      }

      throwIfCancelled(signal);
      onRetry?.(attempt + 1, policy.delayMs);
      try {
        await timers.setTimeout(policy.delayMs, undefined, { signal });
      } catch (cause) {
        throwIfCancelled(signal);
        throw cause;
      }
    }
  }
}
