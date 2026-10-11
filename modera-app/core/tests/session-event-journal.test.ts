import { describe, expect, it } from "vitest";
import type { RunId, SessionEvent, SessionId } from "@modera/contracts";
import {
  SessionEventJournal,
  type SessionEventStore,
} from "@modera/agent-host";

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
