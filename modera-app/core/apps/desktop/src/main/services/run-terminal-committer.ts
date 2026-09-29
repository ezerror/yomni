import type {
  ChatMessage,
  PendingRunObservation,
  RunEvent,
  RunId,
  SessionId,
} from "@modera/contracts";
import type { SessionEventJournal } from "@modera/agent-host";
import type { RunCheckpointService } from "./run-checkpoint-service";
import type { RunLiveState } from "./run-live-state";

interface TerminalIdentity {
  readonly sessionId: SessionId;
  readonly projectId: string;
  readonly runId: RunId;
}

/** Durable terminal state is authoritative; notification failures cannot turn it into a model failure. */
export class RunTerminalCommitter {
  constructor(
    private readonly checkpoints: Pick<RunCheckpointService, "persistTerminal">,
    private readonly journal: Pick<SessionEventJournal, "append">,
    private readonly live: Pick<RunLiveState, "apply">,
    private readonly emit: (event: RunEvent) => void,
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
    await this.publish(
      {
        type: "run.completed",
        sessionId: input.sessionId,
        runId: input.runId,
        message: input.message,
      },
      beforeEmit,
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
    await this.publish(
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

  private async publish(
    event: RunEvent,
    beforeEmit?: (() => void) | void,
  ): Promise<void> {
    try {
      await this.journal.append({
        sessionId: event.sessionId,
        runId: event.runId,
        source: "kernel",
        type: event.type,
        payload: event,
      });
    } catch (error) {
      console.warn(
        "[RunTerminalCommitter] terminal event journal unavailable",
        error,
      );
    }
    try {
      beforeEmit?.();
    } catch (error) {
      console.warn(
        "[RunTerminalCommitter] post-commit handoff unavailable",
        error,
      );
    }
    try {
      this.emit(this.live.apply(event));
    } catch {
      // A closed window cannot roll back the durable terminal state.
    }
  }
}
