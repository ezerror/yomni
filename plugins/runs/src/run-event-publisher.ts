import type { RunEvent, SessionId } from "./domain";
import type { SessionEventJournal } from "@yomni/plugin-sdk/session-event-journal";
import type { RunLiveState } from "./run-live-state";

interface PendingJournal {
  events: RunEvent[];
  timer?: ReturnType<typeof setTimeout> | undefined;
  writing?: Promise<void> | undefined;
  failure?: { cause: unknown } | undefined;
}

/** A durable conversation result must not be reinterpreted as a model failure. */
export class CommittedRunJournalError extends Error {
  constructor(cause: unknown) {
    super("Run event journal could not be saved", { cause });
    this.name = "CommittedRunJournalError";
  }
}

/** Live deltas are immediate; ordered journal batches settle at business boundaries. */
export class RunEventPublisher {
  private readonly pending = new Map<SessionId, PendingJournal>();
  private quiescing = false;
  constructor(
    private readonly journal: Pick<SessionEventJournal, "append"> &
      Partial<Pick<SessionEventJournal, "appendBatch">>,
    private readonly live: Pick<RunLiveState, "apply">,
    private readonly emit: (event: RunEvent) => void,
  ) {}

  async publish(event: RunEvent): Promise<void> {
    const queue = this.enqueue(event);
    if (
      event.type === "model.text.delta" ||
      event.type === "model.thinking.delta" ||
      event.type === "model.activity" ||
      event.type === "tool.output.delta" ||
      event.type === "tool.input.delta"
    ) {
      this.notify(event);
      // A scheduling window, not a capacity limit: every event is retained.
      if (!this.quiescing && !queue.timer && !queue.writing && !queue.failure)
        queue.timer = setTimeout(() => {
          queue.timer = undefined;
          // The next awaited boundary observes the retained failure.
          void this.flush(event.sessionId).catch(() => {});
        }, 25);
      return;
    }
    await this.flush(event.sessionId);
    this.notify(event);
  }

  /** Transfer pending live writes to the owner's registered finalizer. */
  quiesce(): void {
    this.quiescing = true;
    for (const queue of this.pending.values()) {
      if (queue.timer) clearTimeout(queue.timer);
      queue.timer = undefined;
    }
  }

  async publishCommitted(
    event: RunEvent,
    beforeNotify?: () => void,
  ): Promise<void> {
    let failure: { cause: unknown } | undefined;
    try {
      this.enqueue(event);
      await this.flush(event.sessionId);
    } catch (error) {
      failure = { cause: error };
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
    if (failure) throw new CommittedRunJournalError(failure.cause);
  }

  /** Publish live display estimates or already-committed state without a journal write. */
  notify(event: RunEvent): void {
    try {
      this.emit(this.live.apply(event));
    } catch {
      // A closed renderer cannot roll back the journal or durable conversation.
    }
  }

  /** Uncancelled durability checkpoint, including shutdown and partial replies. */
  async flush(sessionId?: SessionId): Promise<void> {
    if (sessionId === undefined) {
      const results = await Promise.allSettled(
        [...this.pending.keys()].map((id) => this.flush(id)),
      );
      const failures = results.filter(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      );
      if (failures.length)
        throw new AggregateError(
          failures.map((result) => result.reason),
          "Run event journals remain pending",
        );
      return;
    }
    const queue = this.pending.get(sessionId);
    if (!queue) return;
    if (queue.timer) clearTimeout(queue.timer);
    queue.timer = undefined;
    // New events can arrive while an existing batch settles. Drain through
    // quiescence so the boundary cannot overtake any accepted delta.
    while (queue.writing || queue.events.length) {
      if (queue.failure) throw queue.failure.cause;
      if (!queue.writing) {
        const batch = queue.events.splice(0);
        const writing = this.appendBatch(batch).catch((cause: unknown) => {
          queue.events = batch.concat(queue.events);
          queue.failure = { cause };
          throw cause;
        });
        queue.writing = writing;
        void writing.then(
          () => {
            if (queue.writing === writing) queue.writing = undefined;
          },
          () => {
            if (queue.writing === writing) queue.writing = undefined;
          },
        );
      }
      await queue.writing;
    }
    if (queue.failure) throw queue.failure.cause;
    if (this.pending.get(sessionId) === queue) this.pending.delete(sessionId);
  }

  private enqueue(event: RunEvent): PendingJournal {
    let queue = this.pending.get(event.sessionId);
    if (!queue) {
      queue = { events: [] };
      this.pending.set(event.sessionId, queue);
    }
    // Capture once before returning to the producer; a later preview mutation
    // must not rewrite an already accepted journal event.
    queue.events.push(structuredClone(event));
    return queue;
  }

  private async appendBatch(events: readonly RunEvent[]): Promise<void> {
    const drafts = events.map((event) => ({
      sessionId: event.sessionId,
      runId: event.runId,
      source: event.type.startsWith("model.")
        ? ("model" as const)
        : ("kernel" as const),
      type: event.type,
      payload: event,
    }));
    if (this.journal.appendBatch) await this.journal.appendBatch(drafts);
    else for (const draft of drafts) await this.journal.append(draft);
  }
}
