import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { ErrorCode, Provider, Stage } from "./errors.js";

type StageInfo = { stage: Stage; provider: Provider };
type StageResult = StageInfo & { durationMs: number; attempts: number };

type EventDetails =
  | { type: "workflow.started" }
  | { type: "workflow.succeeded" }
  | { type: "workflow.failed"; errorCode: ErrorCode }
  | ({ type: "stage.started" } & StageInfo)
  | ({ type: "stage.succeeded" } & StageResult)
  | ({ type: "stage.failed"; errorCode: ErrorCode } & StageResult)
  | ({ type: "stage.retry_scheduled"; nextAttempt: number; delayMs: number } & StageInfo);

export type WorkflowEvent = Readonly<EventDetails & { runId: string; elapsedMs: number }>;
export type WorkflowObserver = (event: WorkflowEvent) => void | Promise<void>;

export function observeWorkflow(observer?: WorkflowObserver): ((details: EventDetails) => void) | undefined {
  if (!observer) {
    return undefined;
  }
  const runId = randomUUID();
  const startedAt = performance.now();
  return (details) => {
    const event: WorkflowEvent = {
      ...details, runId, elapsedMs: Math.round(performance.now() - startedAt),
    };
    try {
      const delivery = observer(event);
      // Observers run on a best-effort basis, independently of workflow results.
      void delivery?.catch(() => undefined);
    } catch {
      // A broken observer must not stop or relaunch an agent.
    }
  };
}
