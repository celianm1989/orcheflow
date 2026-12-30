import { stripVTControlCharacters } from "node:util";
import { classifyError, formatError } from "./errors.js";
import { collectExecutionReport } from "./execution-report.js";
import type { WorkflowObserver } from "./observability.js";
import { createOrchestrator } from "./orchestrator.js";
import { retryPolicyFromEnv } from "./retry.js";

function workflow(task: string, signal?: AbortSignal, onEvent?: WorkflowObserver) {
  const run = createOrchestrator({
    retryPolicy: retryPolicyFromEnv(process.env),
    onEvent,
    onStageStart: onEvent ? undefined : (stage) => {
      const agent = stage === "Critic" ? "Claude" : "Codex";
      console.error(`${stage} (${agent}) en cours…`);
    },
  });
  return run(task, signal);
}

export async function main(args: string[], runWorkflow = workflow): Promise<number> {
  const trace = process.env.ORCHEFLOW_OBSERVABILITY === "1";
  const collector = process.env.ORCHEFLOW_EXECUTION_REPORT === "1" ? collectExecutionReport() : undefined;
  const onEvent: WorkflowObserver | undefined = trace || collector
    ? (event) => {
      collector?.onEvent(event);
      if (trace) {
        console.error(JSON.stringify(event));
      }
    }
    : undefined;
  const printDiagnostic = (message: string) => {
    console.error(onEvent ? JSON.stringify({ type: "diagnostic", message }) : message);
  };
  const task = args.join(" ");
  if (!task.trim()) {
    printDiagnostic('Usage : npm.cmd start -- "Votre tâche"');
    return 2;
  }

  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.on("SIGINT", interrupt);

  try {
    const { initial, review, final } = await runWorkflow(task, controller.signal, onEvent);
    console.log("Proposition initiale\n" + stripVTControlCharacters(initial));
    console.log("\nÉvaluation critique\n" + stripVTControlCharacters(review));
    console.log("\nProposition finale\n" + stripVTControlCharacters(final));
    return 0;
  } catch (error) {
    const failure = classifyError(error);
    printDiagnostic(formatError(failure));
    return failure.code === "WORKFLOW_CANCELLED" ? 130 : 1;
  } finally {
    process.off("SIGINT", interrupt);
    const report = collector?.getReport();
    if (report) {
      console.error(JSON.stringify(report));
    }
  }
}
