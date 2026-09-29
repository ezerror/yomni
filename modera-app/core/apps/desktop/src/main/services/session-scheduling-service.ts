import type {
  PluginSchedulingApi,
  RunId,
  ScheduledRunTarget,
  SessionId,
  ToolContext,
} from "@modera/contracts";
import { HostError } from "../infrastructure/host-error";
import type { ConversationService } from "./conversation-service";
import type { RunRegistry } from "./run-registry";

/** Read-only scheduling view of a conversation and its live run scope. */
export class SessionSchedulingService {
  constructor(
    private readonly conversations: Pick<ConversationService, "get">,
    private readonly runs: Pick<
      RunRegistry,
      "get" | "hasActiveSession" | "isStarting"
    >,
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
      this.runs.isStarting(target.sessionId as SessionId) ||
      this.runs.hasActiveSession(target.sessionId as SessionId);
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
      projectId: active.projectId,
      sessionId: active.sessionId,
      selection: { ...active.selection },
    };
  }
}
