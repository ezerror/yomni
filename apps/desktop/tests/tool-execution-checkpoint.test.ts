import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { ChatMessage, RunId } from "@anypal/contracts";
import { conversationOwner } from "./fixtures/conversation-owner";

const NOW = "2026-11-01T00:00:00.000Z";
const runId = randomUUID() as RunId;
const assistant: ChatMessage = {
  id: "assistant",
  role: "assistant",
  content: "working",
  createdAt: NOW,
  toolCalls: ["saved", "uncertain", "pending"].map((id) => ({
    id,
    name: "write",
    input: { id },
  })),
};
const result: ChatMessage = {
  id: "result",
  role: "tool",
  toolCallId: "saved",
  content: "actually completed",
  createdAt: NOW,
};
async function fixture() {
  const owner = await conversationOwner();
  const service = owner.conversations;
  const { id } = await service.create("project");
  await service.beginRun(
    id,
    "project",
    { id: "user", role: "user", content: "task", createdAt: NOW },
    {
      version: 1,
      runId,
      status: "running",
      phase: "tool",
      startedAt: NOW,
      updatedAt: NOW,
    },
  );
  return {
    service,
    id,
    reopen: async () => (await owner.reopen()).conversations,
  };
}

it("recovers saved, uncertain and unstarted calls after reopening without replay, exactly once", async () => {
  const { service, id, reopen } = await fixture();
  await service.saveToolExecution(id, runId, { type: "prepared", assistant });
  await service.saveToolExecution(id, runId, {
    type: "dispatched",
    callId: "saved",
  });
  await service.saveToolExecution(id, runId, {
    type: "result",
    message: result,
  });
  await service.saveToolExecution(id, runId, {
    type: "dispatched",
    callId: "uncertain",
  });
  await service.queueInput(id, "project", {
    id: "queued",
    role: "user",
    content: "correction",
    createdAt: NOW,
  });
  const restarted = await reopen();
  await expect(
    restarted.recoverToolExecution(id, "other-project"),
  ).rejects.toThrow("项目");
  await restarted.recoverToolExecution(id, "project");
  const recovered = await restarted.get(id);
  expect(recovered?.toolExecution).toBeUndefined();
  expect(recovered?.messages.map((message) => message.role)).toEqual([
    "user",
    "assistant",
    "tool",
    "tool",
    "tool",
  ]);
  expect(recovered?.messages[2]).toEqual(result);
  expect(JSON.parse(recovered!.messages[3]!.content).error).toMatchObject({
    code: "EXECUTION_UNKNOWN",
    retryable: false,
  });
  expect(JSON.parse(recovered!.messages[4]!.content).error.code).toBe(
    "EXECUTION_NOT_STARTED",
  );
  await restarted.recoverToolExecution(id, "project");
  expect((await restarted.get(id))?.messages).toEqual(recovered?.messages);
  expect((await restarted.get(id))?.pendingInputs?.[0]?.id).toBe("queued");
});

it("commits a full round through a durable receipt and clears its checkpoint, rejecting incomplete or foreign results", async () => {
  const { service, id, reopen } = await fixture();
  const single = { ...assistant, toolCalls: assistant.toolCalls!.slice(0, 1) };
  await service.saveToolExecution(id, runId, {
    type: "prepared",
    assistant: single,
  });
  await expect(
    service.saveToolExecution(id, randomUUID() as RunId, {
      type: "dispatched",
      callId: "saved",
    }),
  ).rejects.toThrow();
  await expect(
    service.saveToolExecution(id, runId, { type: "result", message: result }),
  ).rejects.toThrow();
  await expect(service.appendToolTurn(id, [single, result])).rejects.toThrow(
    "Incomplete",
  );
  await service.saveToolExecution(id, runId, {
    type: "dispatched",
    callId: "saved",
  });
  await expect(
    service.saveToolExecution(id, runId, {
      type: "dispatched",
      callId: "saved",
    }),
  ).rejects.toThrow("already");
  await service.saveToolExecution(id, runId, {
    type: "result",
    message: result,
  });
  await service.appendToolTurn(id, [single, result]);
  const reopened = await reopen();
  await reopened.recoverToolExecution(id, "project");
  expect((await reopened.get(id))?.messages).toHaveLength(3);
  expect((await reopened.get(id))?.toolExecution).toBeUndefined();
});

it("does not resurrect deleted conversations or dispatch into them", async () => {
  const { service, id, reopen } = await fixture();
  await service.saveToolExecution(id, runId, { type: "prepared", assistant });
  await service.delete(id);
  await expect(
    service.saveToolExecution(id, runId, {
      type: "dispatched",
      callId: "saved",
    }),
  ).rejects.toThrow("删除");
  const reopened = await reopen();
  await reopened.recoverToolExecution(id, "project");
  expect(await reopened.get(id)).toBeNull();
});
