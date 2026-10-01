import { describe, expect, it, vi } from "vitest";
import type {
  ChatMessage,
  RunId,
  SessionId,
  StartedRun,
} from "@modera/contracts";
import { RunQueuedInterruption } from "../apps/desktop/src/main/services/run-queued-interruption";
import { RunRegistry } from "../apps/desktop/src/main/services/run-registry";

const sessionId = "session" as SessionId;
const input = {
  sessionId,
  projectId: "project",
  messageId: "queued",
  selection: {
    profileId: "profile",
    model: "model",
    reasoningEffort: "none" as const,
  },
};
const queued = {
  id: "queued",
  role: "user",
  content: "replacement",
  createdAt: new Date(0).toISOString(),
} satisfies ChatMessage;

function harness(pending = true) {
  const registry = new RunRegistry();
  const conversations = {
    get: vi.fn(async () => ({
      projectId: "project",
      pendingInputs: pending ? [queued] : [],
    })),
  };
  const queue = {
    claim: vi.fn(async () => queued),
    recordFailure: vi.fn(async () => {}),
    release: vi.fn(async () => {}),
  };
  const start = vi.fn(async (): Promise<StartedRun> => ({
    runId: "replacement-run" as RunId,
  }));
  const service = new RunQueuedInterruption(
    conversations as never,
    queue,
    registry,
    start,
  );
  return { service, registry, conversations, queue, start };
}

describe("RunQueuedInterruption", () => {
  it("rejects an unavailable queued message before cancelling the current run", async () => {
    const { service, registry, queue } = harness(false);
    const controller = new AbortController();
    registry.activate("old" as RunId, {
      selection: input.selection,
      external: false,
      profileId: "profile",
      model: "model",
      sessionId,
      projectId: "project",
      acceptingInput: true,
      controller,
    });
    await expect(service.execute(input)).rejects.toThrow(
      "Queued input unavailable",
    );
    expect(controller.signal.aborted).toBe(false);
    expect(queue.claim).not.toHaveBeenCalled();
    expect(registry.isStarting(sessionId)).toBe(false);
  });

  it("waits for cancellation before claiming and starting the replacement", async () => {
    const { service, registry, queue, start } = harness();
    const controller = new AbortController();
    let finish!: () => void;
    const execution = new Promise<void>((resolve) => {
      finish = resolve;
    });
    registry.activate("old" as RunId, {
      selection: input.selection,
      external: false,
      profileId: "profile",
      model: "model",
      sessionId,
      projectId: "project",
      acceptingInput: true,
      controller,
    });
    registry.trackExecution("old" as RunId, execution);
    const result = service.execute(input);
    await vi.waitFor(() => expect(controller.signal.aborted).toBe(true));
    expect(queue.claim).not.toHaveBeenCalled();
    registry.deactivate("old" as RunId);
    finish();
    await expect(result).resolves.toEqual({ runId: "replacement-run" });
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ content: "replacement" }),
      queued,
      expect.any(Symbol),
    );
    expect(queue.release).toHaveBeenCalledWith(sessionId, queued.id);
    expect(registry.isStarting(sessionId)).toBe(false);
  });

  it("records a failed replacement against its original queued message", async () => {
    const { service, registry, queue, start } = harness();
    start.mockRejectedValueOnce(new Error("profile unavailable"));
    await expect(service.execute(input)).rejects.toThrow("profile unavailable");
    expect(queue.recordFailure).toHaveBeenCalledWith(
      input,
      queued.id,
      expect.any(Error),
    );
    expect(queue.release).toHaveBeenCalledWith(sessionId, queued.id);
    expect(registry.isStarting(sessionId)).toBe(false);
  });

  it("releases the session reservation when queue claim cleanup fails", async () => {
    const { service, registry, queue } = harness();
    queue.release.mockRejectedValueOnce(new Error("queue cleanup unavailable"));
    await expect(service.execute(input)).resolves.toEqual({
      runId: "replacement-run",
    });
    expect(registry.isStarting(sessionId)).toBe(false);
  });
});
