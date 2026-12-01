import type { RunEvent, SessionId } from "./domain";
import type { SessionEventJournal } from "@yomni/plugin-sdk/session-event-journal";
import type { RunLiveState } from "./run-live-state";

type ToolOutputDelta = Extract<RunEvent, { type: "tool.output.delta" }>;
const outputBatchChars = 16 * 1024;

interface PendingJournal {
  events: RunEvent[];
  output?: ToolOutputDelta | undefined;
  timer?: ReturnType<typeof setTimeout> | undefined;
  writing?: Promise<void> | undefined;
  retry?: (() => Promise<void>) | undefined;
}

/** A durable conversation result must not be reinterpreted as a model failure. */
export class CommittedRunJournalError extends Error {
  constructor(cause: unknown) {
    super("Run event journal could not be saved", { cause });
    this.name = "CommittedRunJournalError";
  }
}

/** Keep output chunks ordered while sharing the live and durable delivery window. */
export class RunEventPublisher {
  private readonly pending = new Map<SessionId, PendingJournal>();
  private quiescing = false;
  constructor(
    private readonly journal: Pick<SessionEventJournal, "append"> &
      Partial<Pick<SessionEventJournal, "appendBatch" | "createBatchWriter">>,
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
      if (event.type !== "tool.output.delta") this.notify(event);
      if (this.quiescing || queue.retry) {
        this.releaseOutput(queue);
      } else if (!queue.timer && (!queue.writing || queue.output)) {
        queue.timer = setTimeout(() => {
          queue.timer = undefined;
          this.releaseOutput(queue);
          // Live output keeps flowing while an earlier durable batch is writing.
          if (queue.writing || queue.retry) return;
          // The next awaited boundary observes the retained failure.
          void this.flush(event.sessionId).catch(() => {});
        }, 25);
      }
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
    const queue = this.pending.get(event.sessionId);
    if (queue) this.releaseOutput(queue);
    this.emitLive(event);
  }

  private emitLive(event: RunEvent): void {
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
    while (
      queue.writing ||
      queue.retry ||
      queue.events.length ||
      queue.output
    ) {
      this.releaseOutput(queue);
      if (!queue.writing) {
        const write =
          queue.retry ?? this.createBatchWriter(queue.events.splice(0));
        queue.writing = write()
          .then(
            () => {
              queue.retry = undefined;
            },
            (error: unknown) => {
              // Explicit boundaries can retry this exact write. Deltas never
              // schedule another background attempt after a write failed.
              queue.retry = write;
              throw error;
            },
          )
          .finally(() => {
            queue.writing = undefined;
          });
      }
      await queue.writing;
    }
    if (this.pending.get(sessionId) === queue) {
      if (queue.timer) clearTimeout(queue.timer);
      this.pending.delete(sessionId);
    }
  }

  private enqueue(event: RunEvent): PendingJournal {
    let queue = this.pending.get(event.sessionId);
    if (!queue) {
      queue = { events: [] };
      this.pending.set(event.sessionId, queue);
    }
    if (event.type === "tool.output.delta") {
      const current = queue.output;
      if (
        current?.runId === event.runId &&
        current.toolCallId === event.toolCallId &&
        current.delta.length + event.delta.length <= outputBatchChars
      ) {
        queue.output = { ...current, delta: current.delta + event.delta };
      } else {
        this.releaseOutput(queue);
        queue.output = { ...event };
      }
      return queue;
    }
    this.releaseOutput(queue);
    // Capture once before returning to the producer; a later preview mutation
    // must not rewrite an already accepted journal event.
    queue.events.push(structuredClone(event));
    return queue;
  }

  private releaseOutput(queue: PendingJournal): void {
    const event = queue.output;
    if (!event) return;
    queue.output = undefined;
    queue.events.push(event);
    this.emitLive(event);
  }

  private createBatchWriter(events: readonly RunEvent[]): () => Promise<void> {
    const drafts = events.map((event) => ({
      sessionId: event.sessionId,
      runId: event.runId,
      source: event.type.startsWith("model.")
        ? ("model" as const)
        : ("kernel" as const),
      type: event.type,
      payload: event,
    }));
    if (this.journal.createBatchWriter)
      return this.journal.createBatchWriter(drafts);
    let written = 0;
    return async () => {
      if (this.journal.appendBatch) await this.journal.appendBatch(drafts);
      else
        for (; written < drafts.length; written++)
          await this.journal.append(drafts[written]!);
    };
  }
}
