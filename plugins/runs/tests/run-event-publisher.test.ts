import { describe, expect, it, vi } from "vitest";
import type { RunEvent, RunId, SessionId } from "@anypal/contracts";
import { RunEventPublisher } from "../src/run-event-publisher";

const event = {
  type: "model.text.delta",
  sessionId: "session" as SessionId,
  runId: "run" as RunId,
  delta: "hello",
} satisfies RunEvent;

function harness() {
  const order: string[] = [];
  const journal = {
    append: vi.fn(async (_draft?: unknown) => {
      order.push("journal");
    }),
  };
  const live = {
    apply: vi.fn((value: RunEvent) => {
      order.push("project");
      return value;
    }),
  };
  const emit = vi.fn(() => {
    order.push("emit");
  });
  return {
    publisher: new RunEventPublisher(journal as never, live, emit),
    journal,
    live,
    emit,
    order,
  };
}

describe("RunEventPublisher", () => {
  it("journals business boundaries before projecting and emitting them", async () => {
    const { publisher, journal, order } = harness();
    const started: RunEvent = {
      type: "run.started",
      sessionId: event.sessionId,
      runId: event.runId,
    };
    await publisher.publish(started);
    expect(order).toEqual(["journal", "project", "emit"]);
    expect(journal.append).toHaveBeenCalledWith(
      expect.objectContaining({ source: "kernel", type: started.type }),
    );
  });

  it("does not expose an unjournaled business boundary", async () => {
    const { publisher, journal, live, emit } = harness();
    journal.append.mockRejectedValueOnce(new Error("disk unavailable"));
    await expect(
      publisher.publish({
        type: "run.started",
        sessionId: event.sessionId,
        runId: event.runId,
      }),
    ).rejects.toThrow("disk unavailable");
    expect(live.apply).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it("still projects a committed result and reports its journal failure without rejecting on a closed renderer", async () => {
    const { publisher, journal, live, emit, order } = harness();
    journal.append.mockRejectedValueOnce(new Error("journal unavailable"));
    emit.mockImplementationOnce(() => {
      order.push("closed");
      throw new Error("window closed");
    });
    await expect(
      publisher.publishCommitted(
        {
          ...event,
          type: "run.completed",
          message: {
            id: "reply",
            role: "assistant",
            content: "done",
            createdAt: "1970-01-01T00:00:00.000Z",
          },
        } as RunEvent,
        () => {
          order.push("handoff");
        },
      ),
    ).rejects.toThrow("Run event journal could not be saved");
    expect(order).toEqual(["handoff", "project", "closed"]);
    expect(live.apply).toHaveBeenCalledTimes(1);
  });

  it("delivers live parameters and text before a slow journal, then drains every event in order at the next boundary", async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const batches: (readonly { type: string; payload: RunEvent }[])[] = [];
    const appendBatch = vi.fn(
      async (drafts: readonly { type: string; payload: RunEvent }[]) => {
        batches.push(drafts);
        await blocked;
      },
    );
    const emitted: RunEvent[] = [];
    const publisher = new RunEventPublisher(
      { append: vi.fn(), appendBatch } as never,
      { apply: (event) => event },
      (event) => emitted.push(event),
    );
    const preview = { kind: "text", text: '{"path":"a' };
    const input = {
      type: "tool.input.delta",
      sessionId: event.sessionId,
      runId: event.runId,
      toolCallId: "call",
      name: "write",
      deltaLength: 12,
      preview,
    } as RunEvent;
    await publisher.publish(input);
    preview.text = "changed by producer";
    await publisher.publish(event);
    expect(emitted.map((item) => item.type)).toEqual([
      "tool.input.delta",
      "model.text.delta",
    ]);
    expect(appendBatch).not.toHaveBeenCalled();
    const started: RunEvent = {
      type: "run.started",
      sessionId: event.sessionId,
      runId: event.runId,
    };
    const boundary = publisher.publish(started);
    expect(emitted).toHaveLength(2);
    expect(batches[0]?.map((draft) => draft.type)).toEqual([
      "tool.input.delta",
      "model.text.delta",
      "run.started",
    ]);
    expect(
      (batches[0]?.[0]?.payload as typeof input & { preview: typeof preview })
        .preview.text,
    ).toBe('{"path":"a');
    release();
    await boundary;
    expect(emitted.at(-1)).toBe(started);
    await publisher.flush();
  });

  it.each(["run.completed", "run.cancelled", "run.failed"])(
    "flushes pending deltas before committed %s notification",
    async (type) => {
      const { publisher, journal, order } = harness();
      await publisher.publish(event);
      await publisher.publishCommitted({ ...event, type } as RunEvent);
      expect(
        journal.append.mock.calls.map(
          ([draft]) => (draft as { type: string }).type,
        ),
      ).toEqual([event.type, type]);
      expect(order).toEqual([
        "project",
        "emit",
        "journal",
        "journal",
        "project",
        "emit",
      ]);
      await publisher.flush();
    },
  );

  it("retains background batch failures for the next boundary and shutdown, without emitting a false checkpoint", async () => {
    vi.useFakeTimers();
    try {
      const { publisher, journal, emit } = harness();
      journal.append.mockRejectedValueOnce(new Error("disk unavailable"));
      await publisher.publish(event);
      await vi.advanceTimersByTimeAsync(25);
      expect(emit).toHaveBeenCalledTimes(1);
      await expect(
        publisher.publish({
          type: "run.started",
          sessionId: event.sessionId,
          runId: event.runId,
        }),
      ).rejects.toThrow("disk unavailable");
      await expect(publisher.flush()).rejects.toThrow(
        "Run event journals remain pending",
      );
      expect(journal.append).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
