import type { RunEvent } from "./domain";
import type { SessionEventJournal } from "@anypal/plugin-sdk/session-event-journal";
import type { RunLiveState } from "./run-live-state";

/** Separates mandatory stream journaling from best-effort notification after a durable state change. */
export class RunEventPublisher {
  constructor(
    private readonly journal: Pick<SessionEventJournal, "append">,
    private readonly live: Pick<RunLiveState, "apply">,
    private readonly emit: (event: RunEvent) => void,
  ) {}

  async publish(event: RunEvent): Promise<void> {
    await this.append(event);
    this.notify(event);
  }

  async publishCommitted(
    event: RunEvent,
    beforeNotify?: () => void,
  ): Promise<void> {
    try {
      await this.append(event);
    } catch (error) {
      console.warn(
        "[RunEventPublisher] committed event journal unavailable",
        error,
      );
    }
    try {
      beforeNotify?.();
    } catch (error) {
      console.warn(
        "[RunEventPublisher] committed event handoff unavailable",
        error,
      );
    }
    this.notify(event);
  }

  /** An already-persisted state can still update the UI when its journal is unavailable. */
  notify(event: RunEvent): void {
    try {
      this.emit(this.live.apply(event));
    } catch {
      // A closed renderer cannot roll back the journal or durable conversation.
    }
  }

  private async append(event: RunEvent): Promise<void> {
    await this.journal.append({
      sessionId: event.sessionId,
      runId: event.runId,
      source: event.type.startsWith("model.") ? "model" : "kernel",
      type: event.type,
      payload: event,
    });
  }
}
