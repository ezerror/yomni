import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { AgentLoop } from "../../../tools/test-fixtures/default-agent";
import type { ChatMessage, SessionId, RunId } from "@anypal/contracts";
import { conversationOwner } from "./fixtures/conversation-owner";

const user = (id: string, content: string): ChatMessage => ({
  id,
  content,
  role: "user",
  createdAt: new Date().toISOString(),
});
async function fixture() {
  const owner = await conversationOwner();
  const service = owner.conversations;
  const conversation = await service.create("p");
  const now = new Date().toISOString();
  await service.beginRun(conversation.id, "p", user("u", "task"), {
    version: 1,
    runId: randomUUID() as RunId,
    status: "running",
    phase: "model",
    startedAt: now,
    updatedAt: now,
  });
  return { service, conversation, records: owner.records, runs: owner.runs };
}

it("persists queued input, acknowledges atomically, and checks the closing gate", async () => {
  const { service, records, runs, conversation } = await fixture();
  await service.queueInput(conversation.id, "p", user("q", "correction"));
  expect((await runs.get(conversation.id))?.data.pendingInputs).toHaveLength(1);
  const pending = await service.readPendingInputs(conversation.id);
  expect(pending.closed).toBe(false);
  expect((await records.get({ id: conversation.id }))?.messages).toHaveLength(
    1,
  );
  await service.appendToolTurn(conversation.id, pending.messages);
  expect(
    (await records.get({ id: conversation.id }))?.messages.map((m) => m.id),
  ).toEqual(["u", "q"]);
  expect((await runs.get(conversation.id))?.data.pendingInputs).toEqual([]);
  expect((await service.readPendingInputs(conversation.id)).closed).toBe(true);
  await expect(
    service.queueInput(conversation.id, "p", user("late", "late")),
  ).rejects.toThrow("no longer accepts");
  await expect(
    service.queueInput(conversation.id, "other", user("cross", "cross")),
  ).rejects.toThrow();
});

it("does not consume pending instructions through an ordinary message append", async () => {
  const { service, records, runs, conversation } = await fixture();
  await service.queueInput(conversation.id, "p", user("q", "correction"));
  await service.appendMessage(conversation.id, user("next", "continue"), "p");
  expect(
    (await records.get({ id: conversation.id }))?.messages.map((m) => m.id),
  ).toEqual(["u", "next"]);
  expect(
    (await runs.get(conversation.id))?.data.pendingInputs.map((m) => m.id),
  ).toEqual(["q"]);
});

it("consumes a correction arriving during final text in the same run", async () => {
  let queued: ChatMessage[] = [],
    rounds = 0;
  const saved: ChatMessage[] = [];
  const loop = new AgentLoop({
    takeInput: async () => queued,
    model: {
      async *stream(input) {
        if (!rounds++) {
          queued = [user("q", "use blue")];
          yield { type: "text-delta", text: "draft" };
        } else {
          expect(input.messages.at(-1)?.content).toBe("use blue");
          yield { type: "text-delta", text: "blue" };
        }
        yield { type: "completed" };
      },
    },
  });
  for await (const event of loop.run({
    messages: [user("u", "build")],
    tools: [],
    sessionId: "s" as SessionId,
    runId: "r" as RunId,
    signal: new AbortController().signal,
  })) {
    if (event.type === "messages") {
      saved.push(...event.messages);
      queued = [];
    }
  }
  expect(rounds).toBe(2);
  expect(saved.map((m) => m.content)).toEqual(["draft", "use blue"]);
});
