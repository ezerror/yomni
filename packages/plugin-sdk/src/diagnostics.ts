import type {
  DiagnosticEvent,
  DiagnosticRange,
  DiagnosticSummary,
} from "@yomni/contracts";
import type { ServiceHandle } from "@yomni/contracts/plugin";
import { diagnosticError } from "@yomni/contracts";

/** A failed diagnostic write must never change the outcome of a plugin operation. */
export class DiagnosticsClient {
  constructor(private readonly service: Pick<ServiceHandle, "call">) {}
  async record(event: DiagnosticEvent, sessionId?: string): Promise<void> {
    const scope = sessionId ? { sessionId } : undefined;
    try {
      await this.service.call("record", event, scope);
    } catch {
      // Old v1 hosts use a strict input schema. Preserve the original event
      // fields when talking to those hosts.
      const {
        causes,
        durationMs,
        status,
        rpcCode,
        exitCode,
        syscall,
        reason,
        ...legacy
      } = event;
      if (Object.keys(legacy).length !== Object.keys(event).length) {
        try {
          await this.service.call("record", legacy, scope);
        } catch {
          /* Optional service or revoked caller. */
        }
      }
    }
  }
  failure(operation: string, cause: unknown, attempt = 1, sessionId?: string) {
    return this.record(
      {
        operation,
        level: "error",
        attempt,
        ...diagnosticError(cause),
      },
      sessionId,
    );
  }
  summary() {
    return this.service.call("summary", {}) as Promise<DiagnosticSummary>;
  }
  export(hours: DiagnosticRange) {
    return this.service.call("export", { hours }) as Promise<{
      saved: boolean;
    }>;
  }
  async open() {
    await this.service.call("open", {});
  }
  async clear() {
    await this.service.call("clear", {});
  }
  async setVerbose(enabled: boolean) {
    await this.service.call("verbose", { enabled });
  }
}
