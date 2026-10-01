import { describe, expect, it, vi } from "vitest";
import type { RunId, SessionId } from "@modera/contracts";
import { HostError } from "../apps/desktop/src/main/infrastructure/host-error";
import {
  SessionInputQueue,
  type QueueRun,
} from "../apps/desktop/src/main/services/session-input-queue";

const runId = "run" as RunId;
const sessionId = "session" as SessionId;

function harness(external = false) {
  const active: QueueRun = {
    sessionId,
    projectId: "project",
    profileId: "profile",
    model: "model",
    external,
    acceptingInput: true,
    controller: new AbortController(),
  };
  const stored: { content: string; queueTiming?: string }[] = [];
  const conversations = {
    queueInput: vi.fn(async (_id, _projectId, message, canAccept) => {
      if (!canAccept()) throw new Error("任务已结束或不可追加，请重新发送");
      stored.push(message);
    }),
    changeQueuedInput: vi.fn(async () => {}),
    readPendingInputs: vi.fn(async (_id, _close, _claim, limit, mode) =>
      stored
        .filter((item) => mode !== "steer" || item.queueTiming === "steer")
        .slice(0, limit),
    ),
  };
  const inputs = { prepareQueued: vi.fn(async () => []) };
  const publish = vi.fn(async () => {});
  const queue = new SessionInputQueue(
    conversations as never,
    inputs as never,
    () => active,
    publish,
    vi.fn(),
  );
  return { queue, active, stored, conversations, inputs, publish };
}

describe("SessionInputQueue", () => {
  it("keeps Queue and Steer distinct and reads one follow-up at a time", async () => {
    const { queue, stored, conversations, publish } = harness();
    const input = { runId, sessionId, projectId: "project", content: "first" };
    await queue.enqueue(input);
    await queue.enqueue({ ...input, content: "second", timing: "steer" });
    expect(stored.map((item) => item.queueTiming)).toEqual([
      "after-turn",
      "steer",
    ]);
    expect((await queue.next(sessionId))?.content).toBe("first");
    expect((await queue.steers(sessionId)).map((item) => item.content)).toEqual(
      ["second"],
    );
    expect(conversations.readPendingInputs).toHaveBeenCalledWith(
      sessionId,
      expect.any(Function),
      true,
      1,
    );
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it("rejects a run that stops before the queued input commits", async () => {
    const { queue, active, stored, inputs } = harness();
    inputs.prepareQueued.mockImplementationOnce(async () => {
      active.acceptingInput = false;
      return [];
    });
    await expect(
      queue.enqueue({
        runId,
        sessionId,
        projectId: "project",
        content: "late",
      }),
    ).rejects.toThrow("任务已结束");
    expect(stored).toEqual([]);
  });

  it("classifies invalid queue input and unsupported Steer without changing their messages", async () => {
    const { queue, conversations } = harness();
    const invalid = await queue
      .enqueue({ runId, sessionId, projectId: "other", content: "hello" })
      .catch((error) => error);
    expect(invalid).toBeInstanceOf(HostError);
    expect(invalid).toMatchObject({
      code: "INVALID_STATE",
      source: "session-input-queue",
      retryable: false,
      message: "无效的追加指令",
    });
    const externalQueue = harness(true);
    const unsupported = await externalQueue.queue
      .enqueue({
        runId,
        sessionId,
        projectId: "project",
        content: "hello",
        timing: "steer",
      })
      .catch((error) => error);
    expect(unsupported).toMatchObject({
      code: "INVALID_STATE",
      source: "session-input-queue",
      retryable: false,
      message: "当前 Agent 连接不支持运行中调整方向，可使用排队",
    });
    expect(conversations.queueInput).not.toHaveBeenCalled();
    expect(externalQueue.conversations.queueInput).not.toHaveBeenCalled();
  });
});
