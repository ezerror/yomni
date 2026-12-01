import { describe, expect, it, vi } from "vitest";
import type { RunEvent, RunId, SessionId } from "@yomni/contracts";
import { RunEventPublisher } from "../src/run-event-publisher";

const event = {
  type: "model.text.delta",
  sessionId: "session" as SessionId,
  runId: "run" as RunId,
  delta: "hello",
} satisfies RunEvent;

const toolOutput = (delta: string, toolCallId = "shell") =>
  ({
    type: "tool.output.delta",
    sessionId: event.sessionId,
    runId: event.runId,
    toolCallId,
    delta,
  }) satisfies RunEvent;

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

  it("retries a failed batch only at a flush boundary and shares the retry across concurrent flushes", async () => {
    vi.useFakeTimers();
    try {
      const { publisher, journal, live } = harness();
      const completed: RunEvent = {
        type: "run.completed",
        sessionId: event.sessionId,
        runId: event.runId,
        message: {
          id: "reply",
          role: "assistant",
          content: "done",
          createdAt: "1970-01-01T00:00:00.000Z",
        },
      };
      const diskFull = new Error("disk unavailable");
      journal.append.mockRejectedValueOnce(diskFull);
      await expect(publisher.publishCommitted(completed)).rejects.toThrow(
        "Run event journal could not be saved",
      );
      await publisher.publish(event);
      await vi.advanceTimersByTimeAsync(500);
      expect(journal.append).toHaveBeenCalledTimes(1);

      journal.append.mockRejectedValueOnce(diskFull);
      const refused = await Promise.allSettled([
        publisher.flush(event.sessionId),
        publisher.flush(),
      ]);
      expect(refused.map((result) => result.status)).toEqual([
        "rejected",
        "rejected",
      ]);
      expect(journal.append).toHaveBeenCalledTimes(2);

      await Promise.all([publisher.flush(event.sessionId), publisher.flush()]);
      expect(
        journal.append.mock.calls.map(
          ([draft]) => (draft as { type: string }).type,
        ),
      ).toEqual([
        "run.completed",
        "run.completed",
        "run.completed",
        "model.text.delta",
      ]);
      expect(live.apply.mock.calls.map(([value]) => value.type)).toEqual([
        "run.completed",
        "model.text.delta",
      ]);
    } finally {
      vi.useRealTimers();
    }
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

  it("batches adjacent terminal chunks while keeping their full text in the journal", async () => {
    vi.useFakeTimers();
    try {
      const { publisher, journal, live } = harness();
      await publisher.publish(toolOutput("hello"));
      await publisher.publish(toolOutput("\r\nworld"));
      expect(live.apply).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(25);
      const combined = toolOutput("hello\r\nworld");
      expect(live.apply.mock.calls.map(([item]) => item)).toEqual([combined]);
      expect(journal.append.mock.calls.map(([item]) => item)).toEqual([
        expect.objectContaining({ payload: combined }),
      ]);
      await publisher.flush();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps output from different calls separate and drains the tail before cancellation", async () => {
    const { publisher, journal, live } = harness();
    await publisher.publish(toolOutput("first"));
    await publisher.publish(toolOutput("other", "second-shell"));
    await publisher.publish(toolOutput("last"));
    await publisher.publish(toolOutput(" line"));
    const stopped = { ...event, type: "run.cancelled" } as RunEvent;
    await publisher.publishCommitted(stopped);
    const ordered = [
      toolOutput("first"),
      toolOutput("other", "second-shell"),
      toolOutput("last line"),
      stopped,
    ];
    expect(live.apply.mock.calls.map(([item]) => item)).toEqual(ordered);
    expect(journal.append.mock.calls.map(([item]) => item)).toEqual(
      ordered.map((payload) => expect.objectContaining({ payload })),
    );
  });

  it("delivers subsequent output while an earlier journal batch is still writing", async () => {
    vi.useFakeTimers();
    const { publisher, journal, live } = harness();
    let settle!: () => void;
    journal.append.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    );
    try {
      await publisher.publish(toolOutput("early"));
      await vi.advanceTimersByTimeAsync(25);
      expect(journal.append).toHaveBeenCalledTimes(1);
      await publisher.publish(toolOutput("next "));
      await publisher.publish(toolOutput("batch"));
      await vi.advanceTimersByTimeAsync(25);
      expect(live.apply.mock.calls.map(([item]) => item)).toEqual([
        toolOutput("early"),
        toolOutput("next batch"),
      ]);
      expect(journal.append).toHaveBeenCalledTimes(1);
    } finally {
      settle?.();
      await publisher.flush();
      vi.useRealTimers();
    }
    expect(journal.append).toHaveBeenCalledTimes(2);
  });

  it("clears the next output timer when a durable batch drains it early", async () => {
    vi.useFakeTimers();
    const { publisher, journal, live } = harness();
    let settle!: () => void;
    journal.append.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    );
    try {
      await publisher.publish(toolOutput("first"));
      await vi.advanceTimersByTimeAsync(25);
      await publisher.publish(toolOutput("queued during write"));
      settle();
      await vi.advanceTimersByTimeAsync(0);
      expect(live.apply.mock.calls.map(([item]) => item)).toEqual([
        toolOutput("first"),
        toolOutput("queued during write"),
      ]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      settle?.();
      await publisher.flush();
      vi.useRealTimers();
    }
  });

  it("retains background batch failures for the next boundary and shutdown, without emitting a false checkpoint", async () => {
    vi.useFakeTimers();
    try {
      const { publisher, journal, emit } = harness();
      journal.append.mockRejectedValue(new Error("disk unavailable"));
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
      expect(journal.append).toHaveBeenCalledTimes(3);
      expect(emit).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
