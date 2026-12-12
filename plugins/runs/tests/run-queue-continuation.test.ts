import { describe, expect, it, vi } from "vitest";
import type { ChatMessage, SessionId, StartedRun } from "@yomni/contracts";
import { RunQueueContinuation } from "../src/run-queue-continuation";
import { RunRegistry } from "../src/run-registry";

const sessionId = "session" as SessionId;
const input = {
  sessionId,
  projectId: "project",
  selection: {
    profileId: "profile",
    model: "model",
    reasoningEffort: "none" as const,
  },
};
const queued = {
  id: "queued-1",
  role: "user",
  content: "next turn",
  createdAt: new Date(0).toISOString(),
} satisfies ChatMessage;

function harness(items: ChatMessage[] = [queued]) {
  const registry = new RunRegistry();
  const queue = {
    next: vi.fn(async () => items.shift()),
    recordFailure: vi.fn(async () => {}),
    release: vi.fn(async () => {}),
  };
  const start = vi.fn(
    async (): Promise<StartedRun> => ({
      runId: "new-run" as StartedRun["runId"],
    }),
  );
  const continuation = new RunQueueContinuation(
    { get: vi.fn(async () => ({ projectId: "project" })) } as never,
    queue,
    registry,
    start,
  );
  return { continuation, registry, queue, start };
}

describe("RunQueueContinuation", () => {
  it("does not carry a guest role or resume target into the next queued message", async () => {
    const { continuation, start } = harness();
    await continuation.continue({
      ...input, turnExecutor: { source: "roles", id: "guest" },
      resumeRunId: "previous" as StartedRun["runId"],
    });
    expect(start).toHaveBeenCalledWith(
      { ...input, content: queued.content, attachmentIds: [] },
      queued, expect.anything(),
    );
  });

  it("honors each queued harness after a switch and keeps legacy messages on the previous selection", async () => {
    const selection = { ...input.selection, harness: "next.runtime" };
    const first = { ...queued, queueSelection: selection };
    const legacy = { ...queued, id: "legacy" };
    const { continuation, start } = harness([first, legacy]);
    await continuation.continue(input);
    await continuation.continue(input);
    expect(start).toHaveBeenNthCalledWith(1, expect.objectContaining({ selection }), first, expect.any(Symbol));
    expect(start).toHaveBeenNthCalledWith(2, expect.objectContaining({ selection: input.selection }), legacy, expect.any(Symbol));
  });

  it("starts exactly one queued message and releases its reservation", async () => {
    const { continuation, registry, queue, start } = harness([
      queued,
      { ...queued, id: "queued-2" },
    ]);
    await continuation.continue(input);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ content: "next turn" }),
      queued,
      expect.any(Symbol),
    );
    expect(queue.next).toHaveBeenCalledTimes(1);
    expect(queue.release).toHaveBeenCalledWith(sessionId, queued.id);
    expect(registry.isStarting(sessionId)).toBe(false);
  });

  it("does not claim another message while a session is reserved", async () => {
    const { continuation, registry, queue } = harness();
    const token = registry.reserve(sessionId, "other work")!;
    await continuation.continue(input);
    expect(queue.next).not.toHaveBeenCalled();
    registry.release(sessionId, token);
  });

  it("records a startup failure without consuming the next queued message", async () => {
    const { continuation, registry, queue, start } = harness();
    start.mockRejectedValueOnce(new Error("profile unavailable"));
    await continuation.continue(input);
    expect(queue.recordFailure).toHaveBeenCalledWith(
      input,
      queued.id,
      expect.any(Error),
    );
    expect(queue.release).toHaveBeenCalledWith(sessionId, queued.id);
    expect(registry.isStarting(sessionId)).toBe(false);
  });

  it("allows an explicit retry to report an empty queue", async () => {
    const { continuation, registry } = harness([]);
    await expect(continuation.retry(input)).rejects.toThrow(
      "No queued input remaining",
    );
    expect(registry.isStarting(sessionId)).toBe(false);
  });

  it("keeps an unstarted recovered message at the queue head until explicit retry", async () => {
    const recovered: ChatMessage = {
      ...queued,
      queueFailure: { message: "No model execution", failedAt: new Date(0).toISOString(), retryOnly: true },
    };
    const { continuation, queue, registry, start } = harness([recovered]);
    queue.next.mockResolvedValueOnce(recovered);
    await continuation.continue(input);
    expect(start).not.toHaveBeenCalled();
    expect(queue.release).toHaveBeenCalledWith(sessionId, recovered.id);
    expect(registry.isStarting(sessionId)).toBe(false);
    await expect(continuation.retry(input)).resolves.toEqual({ runId: "new-run" });
    expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ content: queued.content }), recovered, expect.any(Symbol));
  });

  it("releases the session reservation when queue claim cleanup fails", async () => {
    const { continuation, registry, queue } = harness();
    queue.release.mockRejectedValueOnce(new Error("queue cleanup unavailable"));
    await expect(continuation.retry(input)).resolves.toEqual({
      runId: "new-run",
    });
    expect(registry.isStarting(sessionId)).toBe(false);
  });
});
