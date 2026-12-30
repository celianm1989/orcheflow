import type { ErrorCode, Provider, Stage } from "./errors.js";
import type { WorkflowEvent } from "./observability.js";

type Status = "succeeded" | "failed" | "cancelled";

interface StageExecution {
  readonly stage: Stage;
  readonly provider: Provider;
  readonly status: Status;
  readonly durationMs: number;
  readonly attempts: number;
  readonly errorCode?: ErrorCode;
}

export interface ExecutionReport {
  readonly type: "execution.report";
  readonly runId: string;
  readonly status: Status;
  readonly durationMs: number;
  readonly totalAttempts: number;
  readonly totalRetries: number;
  readonly stages: readonly StageExecution[];
  readonly errorCode?: ErrorCode;
}

function outcome(errorCode?: ErrorCode): Status {
  if (errorCode === undefined) {
    return "succeeded";
  }
  return errorCode === "WORKFLOW_CANCELLED" ? "cancelled" : "failed";
}

/** Collects one workflow. Use a separate collector for each report. */
export function collectExecutionReport() {
  let runId: string | undefined;
  let report: ExecutionReport | undefined;
  const stages: StageExecution[] = [];

  function onEvent(event: WorkflowEvent): void {
    if (runId === undefined && event.type === "workflow.started") {
      runId = event.runId;
    }
    if (event.runId !== runId || report !== undefined) {
      return;
    }

    switch (event.type) {
      case "stage.failed":
      case "stage.succeeded": {
        const errorCode = event.type === "stage.failed" ? event.errorCode : undefined;
        stages.push({
          stage: event.stage, provider: event.provider, status: outcome(errorCode),
          durationMs: event.durationMs, attempts: event.attempts, errorCode,
        });
        break;
      }
      case "workflow.failed":
      case "workflow.succeeded": {
        const errorCode = event.type === "workflow.failed" ? event.errorCode : undefined;
        report = {
          type: "execution.report", runId: event.runId, status: outcome(errorCode),
          durationMs: event.elapsedMs, errorCode, stages,
          totalAttempts: stages.reduce((total, stage) => total + stage.attempts, 0),
          totalRetries: stages.reduce((total, stage) => total + Math.max(0, stage.attempts - 1), 0),
        };
        break;
      }
    }
  }

  return { onEvent, getReport: () => report };
}
