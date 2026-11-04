import { describe, expect, it, vi } from "vitest";
import type { RunId, SessionEvent, SessionId } from "@anypal/contracts";
import {
  SessionEventJournal,
  type SessionEventStore,
} from "@anypal/agent-host";

class MemoryEventStore implements SessionEventStore {
  reads = 0;
  readonly events: SessionEvent[] = [];

  async list(sessionId: SessionId): Promise<readonly SessionEvent[]> {
    this.reads++;
    return this.events.filter((event) => event.sessionId === sessionId);
  }

  async append(event: SessionEvent): Promise<void> {
    this.events.push(event);
  }
}

const sessionId = "session-1" as SessionId;
const runId = "run-1" as RunId;

describe("SessionEventJournal", () => {
  it("writes a contiguous batch once and orders later appends after every original event", async () => {
    const store = new MemoryEventStore();
    const append = vi.spyOn(store, "append");
    const appendBatch = vi.fn(async (events: readonly SessionEvent[]) => {
      store.events.push(...events);
    });
    const journal = new SessionEventJournal({
      list: store.list.bind(store),
      append: (event) => store.append(event),
      appendBatch,
    });
    const drafts = ["{", '"path":"a"', "}"].map((payload) => ({
      sessionId,
      runId,
      source: "model" as const,
      type: "tool.input.delta",
      payload,
    }));
    await Promise.all([
      journal.appendBatch(drafts),
      journal.append({ ...drafts[0]!, type: "tool.started", payload: "ready" }),
    ]);
    expect(appendBatch.mock.calls.map(([events]) => events.length)).toEqual([
      3, 1,
    ]);
    expect(append).not.toHaveBeenCalled();
    expect(store.events.map((event) => event.payload)).toEqual([
      "{",
      '"path":"a"',
      "}",
      "ready",
    ]);
    expect(store.events.map((event) => event.seq)).toEqual([1, 2, 3, 4]);
    journal.assertValid(store.events);
  });

  it("reloads a partially accepted legacy batch after failure before minting another sequence", async () => {
    const store = new MemoryEventStore();
    const append = vi.spyOn(store, "append");
    append.mockImplementationOnce(async (event) => {
      store.events.push(event);
    });
    append.mockRejectedValueOnce(new Error("disk unavailable"));
    const journal = new SessionEventJournal(store);
    const draft = {
      sessionId,
      runId,
      source: "model" as const,
      type: "delta",
      payload: "first",
    };
    await expect(
      journal.appendBatch([draft, { ...draft, payload: "second" }]),
    ).rejects.toThrow("disk unavailable");
    const recovered = await journal.append({
      ...draft,
      payload: "after failure",
    });
    expect(recovered.seq).toBe(2);
    expect(store.reads).toBe(2);
    journal.assertValid(store.events);
  });

  it("loads history once, not once per streamed event", async () => {
    const store = new MemoryEventStore();
    const journal = new SessionEventJournal(store);
    for (let i = 0; i < 1000; i++)
      await journal.append({
        sessionId,
        runId,
        source: "model",
        type: "delta",
        payload: i,
      });
    expect(store.reads).toBe(1);
    expect(store.events.at(-1)?.seq).toBe(1000);
  });
  it("serializes concurrent appends into a hash chain", async () => {
    const store = new MemoryEventStore();
    const journal = new SessionEventJournal(store, {
      now: () => new Date("2026-01-01T00:00:00.000Z"),
    });

    await Promise.all(
      ["开始", "增量", "完成"].map((payload) =>
        journal.append({
          sessionId,
          runId,
          source: "kernel",
          type: "run.progress",
          payload,
        }),
      ),
    );

    const events = await journal.read(sessionId);
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(events[1]?.previousHash).toBe(events[0]?.hash);
    expect(events[2]?.previousHash).toBe(events[1]?.hash);
  });

  it("detects modified payloads", async () => {
    const store = new MemoryEventStore();
    const journal = new SessionEventJournal(store);
    await journal.append({
      sessionId,
      runId,
      source: "model",
      type: "model.delta",
      payload: "原始内容",
    });
    store.events[0] = { ...store.events[0]!, payload: "被修改" };

    await expect(journal.read(sessionId)).rejects.toThrow(/hash is invalid/);
  });

  it("keeps independent session sequences", async () => {
    const store = new MemoryEventStore();
    const journal = new SessionEventJournal(store);
    const otherSession = "session-2" as SessionId;
    const first = await journal.append({
      sessionId,
      runId,
      source: "host",
      type: "session.created",
      payload: {},
    });
    const other = await journal.append({
      sessionId: otherSession,
      runId,
      source: "host",
      type: "session.created",
      payload: {},
    });
    expect(first.seq).toBe(1);
    expect(other.seq).toBe(1);
  });
});
