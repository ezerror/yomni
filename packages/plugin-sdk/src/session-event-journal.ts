import { createHash } from "node:crypto";
import type {
  NewSessionEvent,
  SessionEvent,
  SessionId,
} from "@yomni/contracts";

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

interface StagedBatch<TPayload> {
  events?: readonly SessionEvent<TPayload>[];
}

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
    return this.#appendBatch(drafts);
  }

  /** Retrying this writer retains the original sequence, time and hash. */
  createBatchWriter<TPayload>(
    drafts: readonly NewSessionEvent<TPayload>[],
  ): () => Promise<void> {
    const staged: StagedBatch<TPayload> = {};
    return async () => {
      await this.#appendBatch(drafts, staged);
    };
  }

  #appendBatch<TPayload>(
    drafts: readonly NewSessionEvent<TPayload>[],
    staged?: StagedBatch<TPayload>,
  ): Promise<readonly SessionEvent<TPayload>[]> {
    if (!drafts.length) return Promise.resolve([]);
    const sessionId = drafts[0]!.sessionId;
    if (drafts.some((draft) => draft.sessionId !== sessionId))
      return Promise.reject(
        new Error("Session event batch must belong to one session"),
      );
    return this.#serialize(sessionId, async () => {
      const retry = staged?.events;
      const existing =
        retry || !this.#tails.has(sessionId)
          ? await this.read(sessionId)
          : undefined;
      const knownTail = existing ? existing.at(-1) : this.#tails.get(sessionId);
      let previous = knownTail;
      const events =
        retry ??
        drafts.map((draft) => {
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
      if (staged) staged.events = events;
      try {
        const pending = retry ? unwrittenEvents(retry, existing!) : events;
        if (pending.length) {
          if (this.#store.appendBatch) await this.#store.appendBatch(pending);
          else for (const event of pending) await this.#store.append(event);
        }
      } catch (error) {
        // A legacy store may have accepted a prefix. Reload before minting the
        // next sequence so a failed batch cannot create a broken hash chain.
        this.#tails.delete(sessionId);
        throw error;
      }
      this.#tails.delete(sessionId);
      const last = events.at(-1)!;
      this.#tails.set(
        sessionId,
        knownTail && knownTail.seq > last.seq ? knownTail : last,
      );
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

function unwrittenEvents<TPayload>(
  events: readonly SessionEvent<TPayload>[],
  existing: readonly SessionEvent[],
): readonly SessionEvent<TPayload>[] {
  const first = events[0]!;
  if ((existing[first.seq - 2]?.hash ?? null) !== first.previousHash)
    throw new Error(
      "Session event batch no longer follows its committed history",
    );
  const written = Math.min(events.length, existing.length - first.seq + 1);
  for (let index = 0; index < written; index++) {
    const event = events[index]!;
    if (existing[event.seq - 1]?.hash !== event.hash)
      throw new Error(`Session event conflicts at sequence ${event.seq}`);
  }
  return events.slice(written);
}

export function hashEvent(event: EventWithoutHash): string {
  return createHash("sha256").update(JSON.stringify(event)).digest("hex");
}
