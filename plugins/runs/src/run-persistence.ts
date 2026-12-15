import { diagnosticError, type DiagnosticEvent } from "@yomni/contracts";
import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout as delay } from "node:timers/promises";

export type RunDiagnostics = (
  event: DiagnosticEvent,
  sessionId?: string,
) => void;
type ReplayableWrite =
  | "run.save.terminal"
  | "run.save.activity"
  | "run.save.result"
  | "run.save.result.image"
  | "run.save.turn"
  | "run.save.turn.image";
type Stage =
  | ReplayableWrite
  | "run.save.reports"
  | "run.save.draft"
  | "run.journal.committed"
  | "run.changes.finish"
  | "run.execution"
  | "run.finalize";

const transient = new Set(["EBUSY", "EMFILE", "ETIMEDOUT", "TIMEOUT", "EIO"]);
const known = new Set([
  ...transient,
  "EPERM",
  "EACCES",
  "ENOSPC",
  "ENOENT",
  "EEXIST",
  "EPIPE",
  "ECONNRESET",
  "CONFLICT",
  "INVALID_STATE",
  "STORAGE_FAILED",
  "UNAVAILABLE",
  "NOT_FOUND",
  "CLOSED",
  "CORRUPT",
  "PERMISSION",
  "CANCELLED",
  "ABORT_ERR",
]);

// Service boundaries may wrap filesystem errors. Never copy arbitrary provider
// codes, messages, file names, image bytes or identifiers into diagnostics.
function classify(error: unknown) {
  let code = "Error";
  let retry = false;
  let frames: string[] = [];
  for (
    let depth = 0;
    depth < 5 && error && typeof error === "object";
    depth++
  ) {
    const cause = error as NodeJS.ErrnoException;
    if (typeof cause.stack === "string") {
      const locations = cause.stack
        .split("\n")
        .slice(1, 6)
        .flatMap((line) => line.match(/\d+:\d+(?=\)?\s*$)/)?.[0] ?? []);
      if (locations.length) frames = locations;
    }
    if (cause.code && known.has(cause.code)) {
      code = cause.code;
      retry =
        transient.has(code) ||
        (cause.syscall === "rename" && ["EPERM", "EACCES"].includes(code));
      if (code !== "STORAGE_FAILED") break;
    } else if (
      ["STALE", "HISTORY", "UNSAFE", "CONTENDED"].includes(cause.code ?? "")
    ) {
      code = "CONFLICT";
      break;
    } else if (cause.code === "DELETED") {
      code = "NOT_FOUND";
      break;
    } else if (
      [
        "TypeError",
        "RangeError",
        "SyntaxError",
        "DataCloneError",
        "AbortError",
        "TimeoutError",
        "ZodError",
      ].includes(cause.name)
    ) {
      code = cause.name;
    }
    error = cause.cause;
  }
  return { code, frames, retry };
}

export const RUN_SAVE_FAILED =
  "任务状态保存失败；已停止执行。请检查存储，重新打开对话后确认恢复状态。";

export class RunStepPersistenceError extends Error {
  constructor(cause: unknown) {
    super(RUN_SAVE_FAILED, { cause });
    this.name = "RunStepPersistenceError";
  }
}

export class RunPersistence {
  private readonly scope = new AsyncLocalStorage<string>();

  within<T>(sessionId: string, operation: () => T): T {
    return this.scope.run(sessionId, operation);
  }

  constructor(private readonly record?: RunDiagnostics) {}

  private emit(event: DiagnosticEvent) {
    try {
      const sessionId = this.scope.getStore();
      if (sessionId) this.record?.(event, sessionId);
      else this.record?.(event);
    } catch {
      // Diagnostics are optional, including while the plugin is shutting down.
    }
  }

  failure(operation: Stage, error: unknown, attempt = 1, canRetry = false) {
    try {
      const { code, frames, retry } = classify(error);
      const detail = diagnosticError(error);
      const again = canRetry && retry;
      this.emit({
        operation,
        level: again ? "warn" : "error",
        ...(detail.status ? { status: detail.status } : {}),
        ...(detail.reason ? { reason: detail.reason } : {}),
        ...(detail.syscall ? { syscall: detail.syscall } : {}),
        ...(detail.causes ? { causes: detail.causes } : {}),
        code:
          code === "Error" && detail.code && detail.code !== "Other"
            ? detail.code
            : code,
        frames,
        attempt,
      });
      return again;
    } catch {
      this.emit({ operation, level: "error", attempt });
      return false;
    }
  }

  // Only operations deduplicated by the workflow using the original message
  // and run IDs may be replayed. Never rerun an agent, tool or hook here.
  async save(
    operation: ReplayableWrite,
    write: (attempt: number) => Promise<void>,
  ) {
    for (let attempt = 1; ; attempt++) {
      try {
        await write(attempt);
        if (attempt > 1)
          this.emit({
            operation: operation + ".recovered",
            level: "info",
            attempt,
          });
        return;
      } catch (error) {
        if (!this.failure(operation, error, attempt, attempt < 3)) {
          if (operation === "run.save.terminal") throw error;
          throw new RunStepPersistenceError(error);
        }
        await delay(attempt * 50);
      }
    }
  }
}
