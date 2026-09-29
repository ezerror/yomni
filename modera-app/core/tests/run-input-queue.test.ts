import { expect, it } from "vitest";
import { AgentLoop } from "./fixtures/default-agent";
import type {
  ChatMessage,
  Conversation,
  SessionId,
  RunId,
} from "@modera/contracts";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";

const user = (id: string, content: string): ChatMessage => ({
  id,
  content,
  role: "user",
  createdAt: "now",
});
function fixture() {
  const records = new Map<SessionId, Conversation>();
  const service = new ConversationService({
    list: async () => [...records.values()],
    get: async (id) => records.get(id) ?? null,
    save: async (value) => {
      records.set(value.id, value);
    },
  });
  return { service, records };
}

it("persists queued input, acknowledges atomically, and checks the closing gate", async () => {
  const { service, records } = fixture();
  const conversation = await service.create("p");
  await service.appendMessage(conversation.id, user("u", "task"), "p");
  await service.queueInput(
    conversation.id,
    "p",
    user("q", "correction"),
    () => true,
  );
  expect(records.get(conversation.id)?.pendingInputs).toHaveLength(1);
  const pending = await service.readPendingInputs(conversation.id, () => {
    throw new Error("must not close");
  });
  expect(records.get(conversation.id)?.messages).toHaveLength(1);
  await service.appendToolTurn(conversation.id, pending);
  expect(records.get(conversation.id)?.messages.map((m) => m.id)).toEqual([
    "u",
    "q",
  ]);
  expect(records.get(conversation.id)?.pendingInputs).toEqual([]);
  let open = true;
  await service.readPendingInputs(conversation.id, () => {
    open = false;
  });
  await expect(
    service.queueInput(conversation.id, "p", user("late", "late"), () => open),
  ).rejects.toThrow("任务已结束");
  await expect(
    service.queueInput(
      conversation.id,
      "other",
      user("cross", "cross"),
      () => true,
    ),
  ).rejects.toThrow();
});

it("does not consume pending instructions through an ordinary message append", async () => {
  const { service, records } = fixture();
  const conversation = await service.create("p");
  await service.appendMessage(conversation.id, user("u", "task"), "p");
  await service.queueInput(
    conversation.id,
    "p",
    user("q", "correction"),
    () => true,
  );
  await service.appendMessage(conversation.id, user("next", "continue"), "p");
  expect(records.get(conversation.id)?.messages.map((m) => m.id)).toEqual([
    "u",
    "next",
  ]);
  expect(records.get(conversation.id)?.pendingInputs?.map((m) => m.id)).toEqual([
    "q",
  ]);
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
