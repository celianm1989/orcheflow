import { OrcheflowError, type LauncherTermination, type Provider, type Stage } from "./errors.js";

export class WorkflowCancelledError extends OrcheflowError<"WORKFLOW_CANCELLED"> {
  constructor(reason?: unknown, context: {
    provider?: Provider; stage?: Stage; launcherTermination?: LauncherTermination;
  } = {}) {
    super("WORKFLOW_CANCELLED", { ...context, cause: reason });
    this.name = "WorkflowCancelledError";
  }
}

export function throwIfCancelled(signal?: AbortSignal, provider?: Provider): void {
  if (signal?.aborted) {
    throw new WorkflowCancelledError(signal.reason, { provider });
  }
}
