import type {
  DiagnosticEvent,
  DiagnosticRange,
  DiagnosticSummary,
} from "@yomni/contracts";
import type { ServiceHandle } from "@yomni/contracts/plugin";

/** A failed diagnostic write must never change the outcome of a plugin operation. */
export class DiagnosticsClient {
  constructor(private readonly service: Pick<ServiceHandle, "call">) {}
  async record(event: DiagnosticEvent): Promise<void> {
    try {
      await this.service.call("record", event);
    } catch {
      /* Optional service or revoked caller. */
    }
  }
  failure(operation: string, cause: unknown, attempt = 1) {
    const error = cause as {
      code?: unknown;
      name?: unknown;
      stack?: unknown;
    } | null;
    const code = typeof error?.code === "string" ? error.code : error?.name;
    const frames =
      typeof error?.stack === "string"
        ? error.stack
            .split("\n")
            .slice(1, 6)
            .flatMap((line) => line.match(/\d+:\d+(?=\)?\s*$)/)?.[0] ?? [])
        : [];
    return this.record({
      operation,
      level: "error",
      attempt,
      ...(typeof code === "string" ? { code } : {}),
      frames,
    });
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
