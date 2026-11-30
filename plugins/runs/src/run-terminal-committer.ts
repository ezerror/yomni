import type {
  ChatMessage,
  PendingRunObservation,
  RunId,
  SessionId,
} from "./domain";
import type { RunCheckpointService } from "./run-checkpoint-service";
import type { RunEventPublisher } from "./run-event-publisher";
import { reportedModelConnectionError } from "@yomni/contracts";

interface TerminalIdentity {
  readonly sessionId: SessionId;
  readonly projectId?: string | undefined;
  readonly runId: RunId;
  readonly workspacePath?: string;
}

/** Durable terminal state is authoritative; notification failures cannot turn it into a model failure. */
export class RunTerminalCommitter {
  constructor(
    private readonly checkpoints: Pick<RunCheckpointService, "persistTerminal">,
    private readonly events: Pick<RunEventPublisher, "publishCommitted"> &
      Partial<Pick<RunEventPublisher, "flush">>,
    private readonly runFinished?: (
      event: import("./domain").RunFinishedHookEvent,
    ) => Promise<void>,
  ) {}

  async complete(
    input: TerminalIdentity & {
      readonly message: ChatMessage;
      readonly observation?: PendingRunObservation;
    },
    afterPersist?: () => Promise<(() => void) | void>,
  ): Promise<void> {
    await this.events.flush?.(input.sessionId);
    await this.checkpoints.persistTerminal(input.sessionId, {
      ...(input.projectId ? { projectId: input.projectId } : {}),
      runId: input.runId,
      status: "completed",
      message: input.message,
      ...(input.observation ? { observation: input.observation } : {}),
    });
    let beforeEmit: (() => void) | void = undefined;
    try {
      beforeEmit = await afterPersist?.();
    } catch (error) {
      console.warn(
        "[RunTerminalCommitter] post-commit preparation unavailable",
        error,
      );
    }
    try {
      await this.events.publishCommitted(
        {
          type: "run.completed",
          sessionId: input.sessionId,
          runId: input.runId,
          message: input.message,
        },
        beforeEmit || undefined,
      );
    } finally {
      await this.notifyHooks(input, "completed", input.message.content);
    }
  }

  async stop(
    input: TerminalIdentity & {
      readonly status: "cancelled" | "failed";
      readonly message?: ChatMessage;
      readonly error?: string;
      readonly loadDelegationReports?: () => Promise<readonly ChatMessage[]>;
    },
  ): Promise<void> {
    const modelIssue = reportedModelConnectionError(input.error);
    await this.checkpoints.persistTerminal(input.sessionId, {
      ...(input.projectId ? { projectId: input.projectId } : {}),
      runId: input.runId,
      status: input.status,
      ...(input.message ? { message: input.message } : {}),
      ...(input.error ? { error: input.error } : {}),
      ...(input.loadDelegationReports
        ? { loadDelegationReports: input.loadDelegationReports }
        : {}),
    });
    try {
      await this.events.publishCommitted(
        input.status === "cancelled"
          ? {
              type: "run.cancelled",
              sessionId: input.sessionId,
              runId: input.runId,
            }
          : {
              type: "run.failed",
              sessionId: input.sessionId,
              runId: input.runId,
              message: input.error ?? "Run failed",
              ...(modelIssue ? { modelIssue } : {}),
            },
      );
    } finally {
      await this.notifyHooks(
        input,
        input.status,
        input.message?.content,
        input.error,
      );
    }
  }

  private async notifyHooks(
    input: TerminalIdentity,
    status: "completed" | "cancelled" | "failed",
    content?: string,
    error?: string,
  ): Promise<void> {
    if (!this.runFinished) return;
    try {
      await this.runFinished({
        ...(input.projectId ? { projectId: input.projectId } : {}),
        sessionId: input.sessionId,
        runId: input.runId,
        status,
        ...(input.workspacePath ? { workspacePath: input.workspacePath } : {}),
        ...(content ? { content } : {}),
        ...(error ? { error } : {}),
        signal: new AbortController().signal,
      });
    } catch (cause) {
      console.warn(
        "[RunTerminalCommitter] run hook notification failed",
        cause,
      );
    }
  }
}
