import { describe, expect, it, vi } from "vitest";
import type { ChatMessage, RunId, SessionId } from "@modera/contracts";
import { RunTerminalCommitter } from "../apps/desktop/src/main/services/run-terminal-committer";
import { RunEventPublisher } from "../apps/desktop/src/main/services/run-event-publisher";
import { TerminalPersistenceError } from "../apps/desktop/src/main/services/run-checkpoint-service";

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
  const emit = vi.fn(() => {
    order.push("emit");
  });
  const events = new RunEventPublisher(journal as never, live as never, emit);
  const committer = new RunTerminalCommitter(checkpoints as never, events);
  return { committer, checkpoints, journal, live, emit, order };
}

describe("RunTerminalCommitter", () => {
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
