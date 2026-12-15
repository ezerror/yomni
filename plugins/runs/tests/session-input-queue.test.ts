import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { RunId } from "@yomni/contracts";
import { HostError } from "../src/host-error";
import { conversationOwner } from "../../../tools/test-fixtures/conversation-owner";
import { SessionInputQueue, type QueueRun } from "../src/session-input-queue";

const runId = randomUUID() as RunId;
async function harness(external = false) {
  const owner = await conversationOwner();
  const conversations = owner.conversations;
  const { id: sessionId } = await conversations.create("project");
  const now = new Date().toISOString();
  await conversations.beginRun(
    sessionId,
    "project",
    {
      id: "initial",
      role: "user",
      content: "task",
      createdAt: now,
    },
    {
      version: 1,
      runId,
      status: "running",
      phase: "model",
      startedAt: now,
      updatedAt: now,
    },
  );
  const active: QueueRun = {
    sessionId,
    projectId: "project",
    profileId: "profile",
    model: "model",
    external,
    acceptingInput: true,
    controller: new AbortController(),
  };
  vi.spyOn(conversations, "queueInput");
  vi.spyOn(conversations, "readPendingInputs");
  const inputs = {
    prepareQueued: vi.fn(async () => []),
    prepare: vi.fn(async () => ({ attachments: [] })),
  };
  const publish = vi.fn(async () => {});
  const emit = vi.fn();
  const queue = new SessionInputQueue(
    conversations as never,
    inputs as never,
    () => active,
    publish,
    emit,
  );
  return { queue, emit, active, conversations, inputs, publish, sessionId, owner };
}

describe("SessionInputQueue", () => {
  it("does not invite resubmission when only the post-commit journal write fails", async () => {
    const { queue, emit, publish, sessionId, owner, conversations } = await harness();
    publish.mockRejectedValueOnce(new Error("journal unavailable"));
    await queue.enqueue({ runId, sessionId, projectId: "project", content: "follow-up" });
    expect((await owner.runs.get(sessionId))!.data.pendingInputs).toHaveLength(1);
    expect(conversations.queueInput).toHaveBeenCalledOnce();
    expect(emit).toHaveBeenCalledWith({ type: "run.input.queued", runId, sessionId });
    expect(publish).toHaveBeenCalledOnce();
  });

  it("still rejects a failed queue commit without publishing an acceptance", async () => {
    const { queue, emit, publish, sessionId, conversations } = await harness();
    vi.mocked(conversations.queueInput).mockRejectedValueOnce(new Error("write failed"));
    await expect(queue.enqueue({ runId, sessionId, projectId: "project", content: "follow-up" }))
      .rejects.toThrow("write failed");
    expect(emit).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("persists the selected harness for the next turn and keeps steering on the active run", async () => {
    const { queue, active, inputs, sessionId, owner } = await harness();
    const selection = { profileId: active.profileId, model: active.model, reasoningEffort: "default" as const, harness: "next.runtime" };
    const input = { runId, sessionId, projectId: "project", content: "continue", selection };
    await queue.enqueue(input);
    await queue.enqueue({ ...input, timing: "steer" });
    const pending = (await owner.runs.get(sessionId))!.data.pendingInputs;
    expect(pending.map((message) => message.queueSelection)).toEqual([selection, undefined]);
    expect(inputs.prepare).toHaveBeenCalledTimes(1);
    expect(inputs.prepareQueued).toHaveBeenCalledWith(active.profileId, active.model, undefined);
  });

  it("keeps Queue and Steer distinct and reads one follow-up at a time", async () => {
    const { queue, conversations, publish, sessionId, owner } = await harness();
    const input = { runId, sessionId, projectId: "project", content: "first" };
    await queue.enqueue(input);
    await queue.enqueue({ ...input, content: "second", timing: "steer" });
    expect(
      (await owner.runs.get(sessionId))?.data.pendingInputs.map(
        (item) => item.queueTiming,
      ),
    ).toEqual(["after-turn", "steer"]);
    expect((await queue.next(sessionId))?.content).toBe("first");
    expect((await queue.steers(sessionId)).map((item) => item.content)).toEqual(
      ["second"],
    );
    expect(conversations.readPendingInputs).toHaveBeenCalledWith(
      sessionId,
      true,
      1,
    );
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it("rejects a run that stops before the queued input commits", async () => {
    const { queue, active, inputs, sessionId, owner, conversations } =
      await harness();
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
    ).rejects.toThrow("The run has ended");
    expect(conversations.queueInput).not.toHaveBeenCalled();
    expect((await owner.runs.get(sessionId))?.data.pendingInputs).toEqual([]);
  });

  it("classifies invalid queue input and unsupported Steer without changing their messages", async () => {
    const { queue, conversations, sessionId } = await harness();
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
    const externalQueue = await harness(true);
    const unsupported = await externalQueue.queue
      .enqueue({
        runId,
        sessionId: externalQueue.sessionId,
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
