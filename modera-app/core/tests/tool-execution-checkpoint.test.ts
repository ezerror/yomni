import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { ChatMessage, RunId } from "@modera/contracts";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";
import { JsonConversationRepository } from "../apps/desktop/src/main/infrastructure/json-conversation-repository";

const paths: string[] = [];
const runId = "run" as RunId;
const assistant: ChatMessage = {
  id: "assistant",
  role: "assistant",
  content: "working",
  createdAt: "now",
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
  createdAt: "now",
};
afterEach(async () => {
  for (const path of paths.splice(0))
    await rm(path, { recursive: true, force: true, maxRetries: 5 });
});
async function fixture() {
  const path = await mkdtemp(join(tmpdir(), "df-execution-"));
  paths.push(path);
  const service = new ConversationService(new JsonConversationRepository(path));
  const { id } = await service.create("project");
  await service.appendMessage(
    id,
    { id: "user", role: "user", content: "task", createdAt: "now" },
    "project",
  );
  return {
    service,
    id,
    reopen: () => new ConversationService(new JsonConversationRepository(path)),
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
  await service.queueInput(
    id,
    "project",
    { id: "queued", role: "user", content: "correction", createdAt: "now" },
    () => true,
  );
  const restarted = reopen();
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

it("commits a full round and clears its checkpoint atomically, rejecting incomplete or foreign results", async () => {
  const { service, id, reopen } = await fixture();
  const single = { ...assistant, toolCalls: assistant.toolCalls!.slice(0, 1) };
  await service.saveToolExecution(id, runId, {
    type: "prepared",
    assistant: single,
  });
  await expect(
    service.saveToolExecution(id, "other" as RunId, {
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
  await reopen().recoverToolExecution(id, "project");
  expect((await service.get(id))?.messages).toHaveLength(3);
  expect((await service.get(id))?.toolExecution).toBeUndefined();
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
  await reopen().recoverToolExecution(id, "project");
  expect(await service.get(id)).toBeNull();
});
