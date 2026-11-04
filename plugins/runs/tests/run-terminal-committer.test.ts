import { describe, expect, it, vi } from "vitest";
import type { ChatMessage, RunId, SessionId } from "@anypal/contracts";
import { RunTerminalCommitter } from "../src/run-terminal-committer";
import { RunEventPublisher } from "../src/run-event-publisher";
import { TerminalPersistenceError } from "../src/run-checkpoint-service";

const sessionId = "session" as SessionId;
const runId = "run" as RunId;
const message = {
  id: "message",
  role: "assistant",
  content: "answer",
  createdAt: new Date(0).toISOString(),
} satisfies ChatMessage;
const identity = { sessionId, projectId: "project", runId };

function harness() {
  const order: string[] = [];
  const checkpoints = {
    persistTerminal: vi.fn(async () => {
      order.push("persist");
    }),
  };
  const journal = {
    append: vi.fn(async () => {
      order.push("journal");
    }),
  };
  const live = { apply: vi.fn((event) => event) };
  const emit = vi.fn((_event?: unknown) => {
    order.push("emit");
  });
  const events = new RunEventPublisher(journal as never, live as never, emit);
  const runFinished = vi.fn(async () => {});
  const committer = new RunTerminalCommitter(
    checkpoints as never,
    events,
    runFinished,
  );
  return {
    committer,
    checkpoints,
    journal,
    live,
    emit,
    order,
    events,
    runFinished,
  };
}

describe("RunTerminalCommitter", () => {
  it.each(["completed", "cancelled"] as const)(
    "runs terminal hooks after a committed %s even if journaling fails",
    async (status) => {
      const { committer, journal, runFinished } = harness();
      journal.append.mockRejectedValueOnce(new Error("journal unavailable"));
      const settling =
        status === "completed"
          ? committer.complete({ ...identity, message })
          : committer.stop({ ...identity, status, message });
      await expect(settling).rejects.toThrow(
        "Run event journal could not be saved",
      );
      expect(runFinished).toHaveBeenCalledWith(
        expect.objectContaining({ status, content: message.content }),
      );
    },
  );
  it("waits for live journal durability before committing successful completion", async () => {
    const { committer, checkpoints, journal, events } = harness();
    let release!: () => void;
    journal.append.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await events.publish({
      type: "model.text.delta",
      sessionId,
      runId,
      delta: "answer",
    });
    const completing = committer.complete({ ...identity, message });
    expect(checkpoints.persistTerminal).not.toHaveBeenCalled();
    release();
    await completing;
    expect(checkpoints.persistTerminal).toHaveBeenCalledOnce();
    expect(journal.append).toHaveBeenCalledTimes(2);
  });

  it("preserves cancelled partial output while draining every live event before terminal notification", async () => {
    const { committer, checkpoints, journal, events, emit } = harness();
    await events.publish({
      type: "model.text.delta",
      sessionId,
      runId,
      delta: "partial",
    });
    await committer.stop({
      ...identity,
      status: "cancelled",
      message: { ...message, content: "partial" },
    });
    expect(checkpoints.persistTerminal).toHaveBeenCalledWith(
      sessionId,
      expect.objectContaining({
        status: "cancelled",
        message: expect.objectContaining({ content: "partial" }),
      }),
    );
    expect(journal.append).toHaveBeenCalledTimes(2);
    expect(emit.mock.calls.at(-1)?.[0]).toMatchObject({
      type: "run.cancelled",
    });
  });
  it("publishes completion only after durable state and handoff preparation", async () => {
    const { committer, checkpoints, journal, emit, order } = harness();
    await committer.complete({ ...identity, message }, async () => {
      order.push("prepare");
      return () => {
        order.push("handoff");
      };
    });
    expect(order).toEqual(["persist", "prepare", "journal", "handoff", "emit"]);
    expect(checkpoints.persistTerminal).toHaveBeenCalledWith(
      sessionId,
      expect.objectContaining({ status: "completed", message }),
    );
    expect(journal.append).toHaveBeenCalledWith(
      expect.objectContaining({ type: "run.completed" }),
    );
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: "run.completed" }),
    );
  });

  it("never converts a durable completion to a model failure if follow-up preparation fails", async () => {
    const { committer, checkpoints, emit } = harness();
    await committer.complete({ ...identity, message }, async () => {
      throw new Error("queue unavailable");
    });
    expect(checkpoints.persistTerminal).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ type: "run.completed" }),
    );
  });

  it("does not publish a terminal event when persistence is uncertain", async () => {
    const { committer, checkpoints, journal, emit } = harness();
    checkpoints.persistTerminal.mockRejectedValueOnce(
      new TerminalPersistenceError(new Error("disk")),
    );
    await expect(
      committer.complete({ ...identity, message }),
    ).rejects.toBeInstanceOf(TerminalPersistenceError);
    expect(journal.append).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it("persists failure details before publishing the failure event", async () => {
    const { committer, checkpoints, emit } = harness();
    await committer.stop({
      ...identity,
      status: "failed",
      error: "provider failed",
      message,
    });
    expect(checkpoints.persistTerminal).toHaveBeenCalledWith(
      sessionId,
      expect.objectContaining({ status: "failed", error: "provider failed" }),
    );
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "run.failed",
        message: "provider failed",
      }),
    );
  });
});
