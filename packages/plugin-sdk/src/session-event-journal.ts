import { createHash } from "node:crypto";
import type {
  NewSessionEvent,
  SessionEvent,
  SessionId,
} from "@anypal/contracts";

export interface SessionEventStore {
  list(sessionId: SessionId): Promise<readonly SessionEvent[]>;
  append(event: SessionEvent): Promise<void>;
  /** Optional contiguous, single-session write; legacy stores retain ordered append fallback. */
  appendBatch?(events: readonly SessionEvent[]): Promise<void>;
}

export interface SessionEventJournalOptions {
  readonly now?: () => Date;
}

type EventWithoutHash<TPayload = unknown> = Omit<
  SessionEvent<TPayload>,
  "hash"
>;

export class SessionEventJournal {
  readonly #store: SessionEventStore;
  readonly #now: () => Date;
  readonly #queues = new Map<SessionId, Promise<void>>();
  readonly #tails = new Map<SessionId, SessionEvent | null>();

  constructor(
    store: SessionEventStore,
    options: SessionEventJournalOptions = {},
  ) {
    this.#store = store;
    this.#now = options.now ?? (() => new Date());
  }

  append<TPayload>(
    draft: NewSessionEvent<TPayload>,
  ): Promise<SessionEvent<TPayload>> {
    return this.appendBatch([draft]).then((events) => events[0]!);
  }

  appendBatch<TPayload>(
    drafts: readonly NewSessionEvent<TPayload>[],
  ): Promise<readonly SessionEvent<TPayload>[]> {
    if (!drafts.length) return Promise.resolve([]);
    const sessionId = drafts[0]!.sessionId;
    if (drafts.some((draft) => draft.sessionId !== sessionId))
      return Promise.reject(
        new Error("Session event batch must belong to one session"),
      );
    return this.#serialize(sessionId, async () => {
      if (!this.#tails.has(sessionId)) {
        const existing = await this.#store.list(sessionId);
        this.assertValid(existing);
        this.#tails.set(sessionId, existing.at(-1) ?? null);
      }
      let previous = this.#tails.get(sessionId);
      const events = drafts.map((draft) => {
        const eventWithoutHash: EventWithoutHash<TPayload> = {
          version: 1,
          seq: (previous?.seq ?? 0) + 1,
          time: this.#now().toISOString(),
          sessionId: draft.sessionId,
          runId: draft.runId,
          source: draft.source,
          type: draft.type,
          payload: draft.payload,
          previousHash: previous?.hash ?? null,
        };
        const event: SessionEvent<TPayload> = {
          ...eventWithoutHash,
          hash: hashEvent(eventWithoutHash),
        };
        previous = event;
        return event;
      });
      try {
        if (this.#store.appendBatch) await this.#store.appendBatch(events);
        else for (const event of events) await this.#store.append(event);
      } catch (error) {
        // A legacy store may have accepted a prefix. Reload before minting the
        // next sequence so a failed batch cannot create a broken hash chain.
        this.#tails.delete(sessionId);
        throw error;
      }
      this.#tails.delete(sessionId);
      this.#tails.set(sessionId, events.at(-1)!);
      if (this.#tails.size > 64) {
        const oldest = this.#tails.keys().next().value;
        if (oldest) this.#tails.delete(oldest);
      }
      return events;
    });
  }

  async read(sessionId: SessionId): Promise<readonly SessionEvent[]> {
    const events = await this.#store.list(sessionId);
    this.assertValid(events);
    return events;
  }

  assertValid(events: readonly SessionEvent[]): void {
    let previousHash: string | null = null;
    for (const [index, event] of events.entries()) {
      const expectedSequence = index + 1;
      if (
        event.seq !== expectedSequence ||
        event.previousHash !== previousHash
      ) {
        throw new Error(
          `Session event chain is discontinuous at sequence ${event.seq}`,
        );
      }
      const { hash, ...eventWithoutHash } = event;
      if (hash !== hashEvent(eventWithoutHash)) {
        throw new Error(
          `Session event hash is invalid at sequence ${event.seq}`,
        );
      }
      previousHash = hash;
    }
  }

  #serialize<T>(sessionId: SessionId, operation: () => Promise<T>): Promise<T> {
    const previous = this.#queues.get(sessionId) ?? Promise.resolve();
    const result = previous.then(operation, operation);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    this.#queues.set(sessionId, settled);
    void settled.finally(() => {
      if (this.#queues.get(sessionId) === settled)
        this.#queues.delete(sessionId);
    });
    return result;
  }
}

export function hashEvent(event: EventWithoutHash): string {
  return createHash("sha256").update(JSON.stringify(event)).digest("hex");
}
