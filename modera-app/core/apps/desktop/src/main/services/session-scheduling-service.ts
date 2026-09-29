import type {
  ModelSelection,
  PluginSchedulingApi,
  RunId,
  ScheduledRunTarget,
  SessionId,
  ToolContext,
} from "@modera/contracts";
import { HostError } from "../infrastructure/host-error";
import type { ConversationService } from "./conversation-service";

export interface SchedulingRunState {
  readonly projectId: string;
  readonly sessionId: SessionId;
  readonly selection: ModelSelection;
}

/** Read-only scheduling view of a conversation and its live run scope. */
export class SessionSchedulingService {
  constructor(
    private readonly conversations: Pick<ConversationService, "get">,
    private readonly active: ReadonlyMap<RunId, SchedulingRunState>,
    private readonly starting: ReadonlyMap<SessionId, symbol>,
  ) {}

  async inspect(
    target: ScheduledRunTarget,
    runId?: string,
  ): ReturnType<PluginSchedulingApi["inspect"]> {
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
    const busy =
      this.starting.has(target.sessionId as SessionId) ||
      [...this.active.values()].some(
        (active) => active.sessionId === target.sessionId,
      );
    const active = runId ? this.active.get(runId as RunId) : undefined;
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
      return { busy, outcome: "running" };
    }
    if (runId && conversation.run?.runId === runId) {
      const status = conversation.run.status;
      return {
        busy,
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

  capture(context: ToolContext): ScheduledRunTarget {
    context.signal.throwIfAborted();
    const active = this.active.get(context.runId as RunId);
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
      projectId: active.projectId,
      sessionId: active.sessionId,
      selection: { ...active.selection },
    };
  }
}
