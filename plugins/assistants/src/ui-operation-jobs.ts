import { randomUUID } from "node:crypto";
import type { PluginContext, ToolContext, SessionId } from "@yomni/contracts";
import type { AssistantService } from "./assistant-service";
import type {
  AssistantUiOperationReceipt,
  AssistantUiOperationResult,
} from "../shared/ui-operations";

const MAX_OPERATIONS = 64;
const RESULT_LIFETIME_MS = 10 * 60 * 1000;
interface Operation {
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly controller: AbortController;
  settled: Promise<void>;
  result: AssistantUiOperationResult;
  endedAt?: number;
}

/** Short UI requests hand work to standard tasks; the assistant owner retains its lifetime. */
export class AssistantUiOperations {
  private readonly operations = new Map<string, Operation>();

  constructor(
    private readonly host: PluginContext,
    service: AssistantService,
  ) {
    const stop = () => {
      for (const operation of this.operations.values())
        operation.controller.abort(host.signal.reason);
    };
    host.signal.addEventListener("abort", stop, { once: true });
    const offDelete = service.onDeletingSession((id) => this.deleteSession(id));
    const offStop = service.onStopping(() => this.dispose());
    host.lifetime.finalize(() => this.dispose());
    host.lifetime.defer(() => {
      host.signal.removeEventListener("abort", stop);
      offDelete();
      offStop();
    });
  }

  private prune(): void {
    const cutoff = Date.now() - RESULT_LIFETIME_MS;
    for (const [id, operation] of this.operations)
      if (operation.endedAt !== undefined && operation.endedAt <= cutoff)
        this.operations.delete(id);
  }

  private async deleteSession(sessionId: SessionId): Promise<void> {
    const entries = [...this.operations].filter(
      ([, operation]) => operation.sessionId === sessionId,
    );
    for (const [, operation] of entries)
      operation.controller.abort(new Error("Conversation deleted"));
    await Promise.all(entries.map(([, operation]) => operation.settled));
    for (const [id] of entries) this.operations.delete(id);
  }

  private async dispose(): Promise<void> {
    const operations = [...this.operations.values()];
    for (const operation of operations)
      operation.controller.abort(new Error("Assistant stopped"));
    await Promise.all(operations.map((operation) => operation.settled));
    this.operations.clear();
  }

  start(
    context: ToolContext,
    title: string,
    run: (signal: AbortSignal) => Promise<unknown>,
  ): AssistantUiOperationReceipt {
    this.host.signal.throwIfAborted();
    context.signal.throwIfAborted();
    if (!this.host.tasks)
      throw new Error(
        "Memory operations are unavailable. Restart Yomni and try again.",
      );
    this.prune();
    if (this.operations.size >= MAX_OPERATIONS) {
      for (const [id, operation] of this.operations) {
        if (operation.result.status === "pending") continue;
        this.operations.delete(id);
        break;
      }
    }
    if (this.operations.size >= MAX_OPERATIONS)
      throw new Error(
        "Memory operations are busy. Wait for an operation to finish and retry.",
      );
    const id = randomUUID();
    let started = false;
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const operation: Operation = {
      ...(context.projectId ? { projectId: context.projectId } : {}),
      ...(context.sessionId ? { sessionId: context.sessionId } : {}),
      controller: new AbortController(),
      settled,
      result: { status: "pending" },
    };
    this.operations.set(id, operation);
    try {
      const task = this.host.tasks.start({
        title,
        context,
        scope: context.sessionId ? "session" : "plugin",
        signal: operation.controller.signal,
        run: async (task) => {
          started = true;
          try {
            task.signal.throwIfAborted();
            const value = await run(task.signal);
            task.signal.throwIfAborted();
            operation.result = {
              status: "succeeded",
              ...(value === undefined ? {} : { value }),
            };
          } catch (error) {
            operation.result = task.signal.aborted
              ? { status: "cancelled" }
              : { status: "failed", code: "OPERATION_FAILED" };
            if (!task.signal.aborted) throw error;
          } finally {
            operation.endedAt = Date.now();
            settle();
            if (!this.host.signal.aborted) this.host.invalidateUi?.();
          }
        },
      });
      void task.result().then(
        () => {
          if (!started) settle();
        },
        () => {
          if (!started) {
            operation.result = { status: "cancelled" };
            operation.endedAt = Date.now();
            settle();
          }
        },
      );
    } catch (error) {
      settle();
      this.operations.delete(id);
      throw error;
    }
    return { kind: "operation", id };
  }

  result(id: string, context: ToolContext): AssistantUiOperationResult {
    this.prune();
    const operation = this.operations.get(id);
    if (
      !operation ||
      operation.projectId !== (context.projectId || undefined) ||
      operation.sessionId !== (context.sessionId || undefined)
    )
      return { status: "failed", code: "OPERATION_UNAVAILABLE" };
    return structuredClone(operation.result);
  }
}
