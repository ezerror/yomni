import type { ApprovalGrants } from "./approval-grants";
import type { ApprovalModeStore } from "./approval-mode";
import { randomUUID } from "node:crypto";
import type {
  RunId,
  SessionId,
  ToolApprovalRequest,
  ToolCall,
  ToolContext,
  ApprovalMode,
} from "@anypal/contracts";

/** The UI can only resolve existing requests; request arguments never come back from the UI. */
export class ApprovalService {
  onPending?: (request: ToolApprovalRequest, context: ToolContext) => void;
  onSettled?: (id: string, context: ToolContext) => void;
  constructor(
    private readonly grants?: ApprovalGrants,
    private readonly modeStore?: ApprovalModeStore,
    private readonly lowRisk?: (call: ToolCall) => boolean,
  ) {}
  mode(): ApprovalMode {
    return this.modeStore?.get() ?? "ask";
  }
  async setMode(mode: ApprovalMode): Promise<void> {
    if (!this.modeStore) throw new Error("Approval mode unavailable");
    await this.modeStore.set(mode);
    for (const item of this.pending.values())
      if (
        mode === "full" ||
        (mode === "smart" && this.lowRisk?.(item.request.call))
      )
        item.finish(true);
  }
  remembered() {
    return this.grants?.list() ?? [];
  }
  async revoke(id: string) {
    await this.grants?.revoke(id);
  }
  private readonly pending = new Map<
    string,
    {
      request: ToolApprovalRequest;
      finish: (allow: boolean) => void;
      context: ToolContext;
      key?: string;
    }
  >();
  list(): readonly ToolApprovalRequest[] {
    return [...this.pending.values()].map((item) => item.request);
  }
  async resolve(id: string, allow: boolean, remember = false): Promise<void> {
    const item = this.pending.get(id);
    if (!item) throw new Error("Approval request is no longer pending");
    if (remember && !allow)
      throw new Error("Cannot remember a refusal as approval");
    if (remember) {
      if (!this.grants || !item.key)
        throw new Error("Tool cannot be remembered");
      await this.grants.remember(
        item.key,
        item.request.call.name,
        item.request.title,
        item.context,
        () => this.pending.get(id) === item && !item.context.signal.aborted,
      );
    }
    if (this.pending.get(id) === item) item.finish(allow);
  }
  close(): void {
    for (const item of this.pending.values()) item.finish(false);
  }
  request(
    call: ToolCall,
    context: ToolContext,
    title = call.name,
  ): Promise<boolean> {
    if (context.signal.aborted) return Promise.resolve(false);
    if (
      this.mode() === "full" ||
      (this.mode() === "smart" && this.lowRisk?.(call))
    )
      return Promise.resolve(true);
    // Explicit "ask" always prompts, including for previously remembered grants.
    // Keep the legacy grant behavior when no mode store is configured.
    const key =
      this.modeStore && this.mode() === "ask"
        ? undefined
        : this.grants?.key(call.name, context);
    if (key && this.grants?.has(key)) return Promise.resolve(true);
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const finish = (allow: boolean, error?: Error): void => {
        clearTimeout(timer);
        context.signal.removeEventListener("abort", cancelled);
        this.pending.delete(id);
        this.onSettled?.(id, context);
        if (error) reject(error);
        else resolve(allow);
      };
      const cancelled = (): void => finish(false);
      const timer = setTimeout(
        () =>
          finish(
            false,
            new Error("APPROVAL_TIMEOUT: no user decision was received"),
          ),
        120_000,
      );
      this.pending.set(id, {
        context,
        ...(key ? { key } : {}),
        request: {
          id,
          ...(key
            ? {
                rememberScope: context.projectId
                  ? ("project" as const)
                  : ("session" as const),
              }
            : {}),
          call,
          title,
          sessionId: context.sessionId as SessionId,
          runId: context.runId as RunId,
        },
        finish,
      });
      context.signal.addEventListener("abort", cancelled, { once: true });
      this.onPending?.(this.pending.get(id)!.request, context);
      if (context.signal.aborted) cancelled();
    });
  }
}
