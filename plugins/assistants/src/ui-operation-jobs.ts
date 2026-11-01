import type { AgentPluginCapabilities } from "@anypal/plugin-sdk/agent";

import { randomUUID } from "node:crypto";
import type { PluginContext, ToolContext } from "@anypal/contracts";
import type {
  AssistantUiOperationReceipt,
  AssistantUiOperationResult,
} from "../shared/ui-operations";

type DomainPluginContext = PluginContext & AgentPluginCapabilities;

const MAX_OPERATIONS = 64;
const RESULT_LIFETIME_MS = 10 * 60 * 1000;
interface Operation {
  readonly projectId: string;
  readonly sessionId: string;
  result: AssistantUiOperationResult;
  endedAt?: number;
}

/** Short UI requests hand long memory work to the ordinary managed task runtime. */
export class AssistantUiOperations {
  private readonly operations = new Map<string, Operation>();

  constructor(private readonly host: DomainPluginContext) {
    host.signal.addEventListener("abort", () => this.operations.clear(), {
      once: true,
    });
  }

  private prune(): void {
    const cutoff = Date.now() - RESULT_LIFETIME_MS;
    for (const [id, operation] of this.operations)
      if (operation.endedAt !== undefined && operation.endedAt <= cutoff)
        this.operations.delete(id);
  }

  start(
    context: ToolContext,
    label: string,
    run: (signal: AbortSignal) => Promise<unknown>,
  ): AssistantUiOperationReceipt {
    this.host.signal.throwIfAborted();
    context.signal.throwIfAborted();
    if (!this.host.runBackground)
      throw new Error(
        "Memory operations are unavailable. Restart PAL and try again.",
      );
    const resourceSignal = this.host.resources?.signal(context);
    resourceSignal?.throwIfAborted();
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
    const operation: Operation = {
      projectId: context.projectId ?? "",
      sessionId: context.sessionId ?? "",
      result: { status: "pending" },
    };
    this.operations.set(id, operation);
    try {
      this.host.runBackground(
        { ...context, label },
        async (backgroundSignal) => {
          const signal = AbortSignal.any([
            this.host.signal,
            backgroundSignal,
            ...(resourceSignal ? [resourceSignal] : []),
          ]);
          try {
            signal.throwIfAborted();
            const value = await run(signal);
            signal.throwIfAborted();
            operation.result = {
              status: "succeeded",
              ...(value === undefined ? {} : { value }),
            };
          } catch (error) {
            operation.result = signal.aborted
              ? { status: "cancelled" }
              : { status: "failed", code: "OPERATION_FAILED" };
            if (!signal.aborted) throw error;
          } finally {
            operation.endedAt = Date.now();
            if (!this.host.signal.aborted) this.host.invalidateUi?.();
          }
        },
      );
    } catch (error) {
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
      operation.projectId !== (context.projectId ?? "") ||
      operation.sessionId !== (context.sessionId ?? "")
    )
      return { status: "failed", code: "OPERATION_UNAVAILABLE" };
    return structuredClone(operation.result);
  }
}
