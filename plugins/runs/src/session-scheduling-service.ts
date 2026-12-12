import type {
  PluginSchedulingApi,
  RunId,
  ScheduledRunTarget,
  SessionId,
  ToolContext,
} from "./domain";
import { HostError } from "./host-error";
import type { ConversationService } from "./conversation-service";
import type { RunRegistry } from "./run-registry";
import type { RunLiveState } from "./run-live-state";
import { redactHistory } from "./history-redaction";
import { reportedModelConnectionError } from "@yomni/contracts";

/** Read-only scheduling view of a conversation and its live run scope. */
export class SessionSchedulingService {
  constructor(
    private readonly conversations: Pick<ConversationService, "get">,
    private readonly runs: Pick<
      RunRegistry,
      "get" | "hasActiveSession" | "isStarting" | "cancel"
    >,
    private readonly live?: Pick<RunLiveState, "read">,
    private readonly approvalPending?: (target: ScheduledRunTarget, runId: string) => Promise<boolean>,
  ) {}

  async inspect(
    target: ScheduledRunTarget,
    runId?: string,
    owner?: string,
  ): ReturnType<PluginSchedulingApi["inspect"]> {
    target = structuredClone(target);
    const conversation = await this.conversations.get(
      target.sessionId as SessionId,
    );
    if (
      !conversation ||
      conversation.deletedAt ||
      conversation.archived ||
      conversation.projectId !== target.projectId
    )
      throw new HostError(
        "NOT_FOUND",
        "session-scheduling",
        "Scheduled conversation is unavailable",
        false,
      );
    if (owner) this.assertSource(conversation, target, owner);
    const busy =
      this.runs.isStarting(target.sessionId as SessionId) ||
      this.runs.hasActiveSession(target.sessionId as SessionId);
    // Without an explicit ID, expose only the conversation's authoritative current run.
    runId ??= conversation.run?.runId;
    if (runId !== conversation.run?.runId) return { busy, outcome: "unknown" };
    const modelIssue = conversation.run?.status === "failed"
      ? reportedModelConnectionError(conversation.run.error)
      : undefined;
    const failure = modelIssue ? { modelIssue } : {};
    const active = runId ? this.runs.get(runId as RunId) : undefined;
    if (active) {
      if (
        active.sessionId !== target.sessionId ||
        active.projectId !== target.projectId
      )
        throw new HostError(
          "INVALID_STATE",
          "session-scheduling",
          "Run scope mismatch",
          false,
        );
      const status = conversation.run?.status;
      if (
        status === "completed" ||
        status === "cancelled" ||
        status === "failed" ||
        status === "interrupted"
      )
        return { busy, outcome: status, runId: runId!, ...failure };
      return {
        busy,
        outcome: "running",
        runId: runId!,
        ...(active.waitingForInput?.size ? { waitingForInput: true } : {}),
      };
    }
    if (runId && conversation.run?.runId === runId) {
      const status = conversation.run.status;
      return {
        busy,
        runId,
        ...failure,
        outcome:
          status === "completed" ||
          status === "cancelled" ||
          status === "failed"
            ? status
            : "interrupted",
      };
    }
    return { busy, outcome: "unknown" };
  }

  private assertSource(
    conversation: import("./domain").Conversation,
    target: ScheduledRunTarget,
    owner: string,
  ): void {
    const scope = target.authorizationProjectId ?? target.projectId;
    if (
      !conversation.scheduledSource ||
      conversation.scheduledSource.owner !== owner ||
      conversation.scheduledSource.projectId !== scope
    )
      throw new HostError(
        "INVALID_STATE",
        "session-scheduling",
        "Scheduled conversation is not owned by this plugin and scope",
        false,
      );
  }

  async owned(target: ScheduledRunTarget, owner: string) {
    const conversation = await this.conversations.get(
      target.sessionId as SessionId,
    );
    if (
      !conversation ||
      conversation.deletedAt ||
      conversation.archived ||
      conversation.projectId !== target.projectId
    )
      throw new HostError(
        "NOT_FOUND",
        "session-scheduling",
        "Scheduled conversation is unavailable",
        false,
      );
    this.assertSource(conversation, target, owner);
    return conversation;
  }

  async workspace(target: ScheduledRunTarget, owner: string) {
    const conversation = await this.owned(structuredClone(target), owner);
    return conversation.scheduledSource?.workspace
      ? structuredClone(conversation.scheduledSource.workspace)
      : undefined;
  }

  async snapshot(
    target: ScheduledRunTarget,
    runId: string,
    owner: string,
  ): Promise<import("./domain").ScheduledRunSnapshot> {
    target = structuredClone(target);
    const conversation = await this.owned(target, owner);
    if (conversation.run?.runId !== runId)
      return { outcome: "unknown", text: "", tools: [] };
    const inspected = await this.inspect(target, runId, owner);
    const waiting = inspected.waitingForInput ||
      (inspected.outcome === "running" && await this.approvalPending?.(target, runId));
    const live = this.live?.read(target.sessionId, runId);
    const result =
      inspected.outcome === "running"
        ? {
            outcome: "running" as const,
            text: live?.content ?? conversation.run.content ?? "",
          }
        : await this.result(target, runId, owner);
    // Revalidate after awaits: a replaced/deleted run must never leak its retained draft.
    const current = await this.owned(target, owner);
    if (current.run?.runId !== runId)
      return { outcome: "unknown", text: "", tools: [] };
    const text = redactHistory(result.text);
    const context = current.messages.find(
      (message) => message.id === current.run?.startMessageId,
    )?.selectedContext;
    return {
      outcome: result.outcome,
      text,
      runId,
      ...(current.run.metrics
        ? {
            metrics: {
              usage: structuredClone(current.run.metrics.usage),
              usageSource: current.run.metrics.usageSource,
              durationMs: current.run.metrics.durationMs,
            },
          }
        : {}),
      ...(result.truncated ? { truncated: true } : {}),
      ...(live?.eventSequence !== undefined
        ? { eventSequence: live.eventSequence }
        : {}),
      ...(waiting && current.run.status === "running" ? { waitingForInput: true } : {}),
      tools: (live?.toolCalls ?? []).map((call) => ({
        id: call.id,
        name: call.name,
        title: redactHistory(call.title ?? call.name),
      })),
      ...(context ? { context: structuredClone(context) } : {}),
    };
  }

  async stop(
    target: ScheduledRunTarget,
    runId: string,
    owner: string,
  ): Promise<void> {
    target = structuredClone(target);
    const conversation = await this.owned(target, owner);
    const active = this.runs.get(runId as RunId);
    if (
      conversation.run?.runId !== runId ||
      (active &&
        (active.sessionId !== target.sessionId ||
          active.projectId !== target.projectId))
    )
      throw new HostError(
        "INVALID_STATE",
        "session-scheduling",
        "Run scope mismatch",
        false,
      );
    this.runs.cancel(runId as RunId);
  }

  async result(
    target: ScheduledRunTarget,
    runId: string,
    owner: string,
  ): Promise<import("./domain").ScheduledRunResult> {
    target = structuredClone(target);
    const conversation = await this.owned(target, owner);
    const run = conversation.run;
    if (!run || run.runId !== runId) return { outcome: "unknown", text: "" };
    const active = this.runs.get(runId as RunId);
    if (
      active &&
      (active.sessionId !== target.sessionId ||
        active.projectId !== target.projectId)
    )
      throw new HostError(
        "INVALID_STATE",
        "session-scheduling",
        "Run scope mismatch",
        false,
      );
    const terminal = [
      "completed",
      "cancelled",
      "failed",
      "interrupted",
    ].includes(run.status);
    if (
      !terminal &&
      (active || this.runs.isStarting(target.sessionId as SessionId))
    )
      return { outcome: "running", text: "" };
    const outcome =
      run.status === "completed" ||
      run.status === "cancelled" ||
      run.status === "failed"
        ? run.status
        : "interrupted";
    const text =
      conversation.messages.find(
        (message) =>
          message.id === run.endMessageId && message.role === "assistant",
      )?.content ?? "";
    return {
      outcome,
      text,
    };
  }

  capture(context: ToolContext): ScheduledRunTarget {
    context.signal.throwIfAborted();
    const active = this.runs.get(context.runId as RunId);
    if (
      !active ||
      active.projectId !== context.projectId ||
      active.sessionId !== context.sessionId
    )
      throw new HostError(
        "INVALID_STATE",
        "session-scheduling",
        "Scheduling requires the current live conversation",
        false,
      );
    return {
      ...(active.projectId ? { projectId: active.projectId } : {}),
      sessionId: active.sessionId,
      selection: { ...active.selection },
    };
  }
}
