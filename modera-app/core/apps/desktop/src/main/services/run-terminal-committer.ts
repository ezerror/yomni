import type {
  ChatMessage,
  PendingRunObservation,
  RunId,
  SessionId,
} from "@modera/contracts";
import type { RunCheckpointService } from "./run-checkpoint-service";
import type { RunEventPublisher } from "./run-event-publisher";

interface TerminalIdentity {
  readonly sessionId: SessionId;
  readonly projectId: string;
  readonly runId: RunId;
}

/** Durable terminal state is authoritative; notification failures cannot turn it into a model failure. */
export class RunTerminalCommitter {
  constructor(
    private readonly checkpoints: Pick<RunCheckpointService, "persistTerminal">,
    private readonly events: Pick<RunEventPublisher, "publishCommitted">,
  ) {}

  async complete(
    input: TerminalIdentity & {
      readonly message: ChatMessage;
      readonly observation?: PendingRunObservation;
    },
    afterPersist?: () => Promise<(() => void) | void>,
  ): Promise<void> {
    await this.checkpoints.persistTerminal(input.sessionId, {
      projectId: input.projectId,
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
    await this.events.publishCommitted(
      {
        type: "run.completed",
        sessionId: input.sessionId,
        runId: input.runId,
        message: input.message,
      },
      beforeEmit || undefined,
    );
  }

  async stop(
    input: TerminalIdentity & {
      readonly status: "cancelled" | "failed";
      readonly message?: ChatMessage;
      readonly error?: string;
    },
  ): Promise<void> {
    await this.checkpoints.persistTerminal(input.sessionId, {
      projectId: input.projectId,
      runId: input.runId,
      status: input.status,
      ...(input.message ? { message: input.message } : {}),
      ...(input.error ? { error: input.error } : {}),
    });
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
          },
    );
  }
}
