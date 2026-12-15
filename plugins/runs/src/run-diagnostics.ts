import {
  diagnosticError,
  reportedModelConnectionError,
  type DiagnosticEvent,
  type RunEvent,
} from "@yomni/contracts";

function toolError(content: string) {
  if (!content.startsWith("{") || content.length > 32768) return;
  try {
    const result = JSON.parse(content);
    return (
      result?.error ||
      (result?.isError === true ? { name: "Error" } : undefined)
    );
  } catch {
    return;
  }
}

/** Track timings without storing prompts, tool arguments, results or model names. */
export function runDiagnostics(
  write: (event: DiagnosticEvent, sessionId: string) => void,
) {
  const starts = new Map<string, number>();
  return (event: RunEvent) => {
    const { sessionId, runId } = event;
    if (event.type === "run.started") {
      if (starts.size >= 1024) starts.delete(starts.keys().next().value!);
      starts.set(runId, performance.now());
      write({ operation: event.type, level: "info" }, sessionId);
    } else if (
      event.type === "run.failed" ||
      event.type === "run.completed" ||
      event.type === "run.cancelled"
    ) {
      const began = starts.get(runId);
      starts.delete(runId);
      const durationMs =
        began !== undefined ? Math.round(performance.now() - began) : undefined;
      if (event.type === "run.failed") {
        const code =
          event.modelIssue ?? reportedModelConnectionError(event.message);
        write(
          {
            operation: event.type,
            level: "error",
            durationMs,
            ...(code ? { code } : diagnosticError(event.message)),
          },
          sessionId,
        );
      } else
        write({ operation: event.type, level: "info", durationMs }, sessionId);
    } else if (
      event.type === "run.input.queued" ||
      event.type === "run.queue.changed"
    ) {
      write({ operation: event.type, level: "info" }, sessionId);
    } else if (event.type === "tool.finished") {
      const { content, outcome, commandOutcome, images } = event.message;
      if (outcome === "cancelled" || commandOutcome?.approvalDeclined) return;
      const error = outcome === "completed" ? undefined : toolError(content);
      const failed =
        outcome === "failed" || !!commandOutcome?.exitCode || !!error;
      const kind = commandOutcome
        ? "command"
        : images?.length
          ? "image"
          : "result";
      write(
        {
          operation: "tool." + kind + (failed ? ".failed" : ".completed"),
          level: failed ? "error" : "info",
          ...(commandOutcome?.exitCode !== undefined
            ? { exitCode: commandOutcome.exitCode }
            : {}),
          ...(error ? diagnosticError(error) : {}),
          ...(commandOutcome?.durationMs !== undefined
            ? { durationMs: Math.max(0, Math.round(commandOutcome.durationMs)) }
            : {}),
        },
        sessionId,
      );
    }
  };
}
