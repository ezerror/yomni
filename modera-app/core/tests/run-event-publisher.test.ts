import { describe, expect, it, vi } from "vitest";
import type { RunEvent, RunId, SessionId } from "@modera/contracts";
import { RunEventPublisher } from "../apps/desktop/src/main/services/run-event-publisher";

const event = {
  type: "model.text.delta",
  sessionId: "session" as SessionId,
  runId: "run" as RunId,
  delta: "hello",
} satisfies RunEvent;

function harness() {
  const order: string[] = [];
  const journal = {
    append: vi.fn(async () => {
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
  it("journals stream events before projecting and emitting them", async () => {
    const { publisher, journal, order } = harness();
    await publisher.publish(event);
    expect(order).toEqual(["journal", "project", "emit"]);
    expect(journal.append).toHaveBeenCalledWith(
      expect.objectContaining({ source: "model", type: event.type }),
    );
  });

  it("does not expose an unjournaled stream event", async () => {
    const { publisher, journal, live, emit } = harness();
    journal.append.mockRejectedValueOnce(new Error("disk unavailable"));
    await expect(publisher.publish(event)).rejects.toThrow("disk unavailable");
    expect(live.apply).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it("still projects a committed event when journaling or the renderer fails", async () => {
    const { publisher, journal, live, emit, order } = harness();
    journal.append.mockRejectedValueOnce(new Error("journal unavailable"));
    emit.mockImplementationOnce(() => {
      order.push("closed");
      throw new Error("window closed");
    });
    await publisher.publishCommitted(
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
    );
    expect(order).toEqual(["handoff", "project", "closed"]);
    expect(live.apply).toHaveBeenCalledTimes(1);
  });
});
