import { expect, it } from "vitest";
import type { ChatMessage, Conversation, SessionId } from "@modera/contracts";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";

const user = (id: string, content = id): ChatMessage => ({
  id,
  content,
  role: "user",
  createdAt: "now",
});

it("clears only the confirmed idle queue and refuses changed or claimed items", async () => {
  const { service, id } = await fixture();
  await expect(
    service.clearQueuedInputs(id, "other", ["a", "b", "c"]),
  ).rejects.toMatchObject({ code: "NOT_FOUND", source: "session-queue" });
  await service.queueInput(id, "p", user("new"), () => true);
  await expect(
    service.clearQueuedInputs(id, "p", ["a", "b", "c"]),
  ).rejects.toMatchObject({
    code: "CONFLICT",
    source: "session-queue",
    retryable: true,
  });
  await service.readPendingInputs(id, () => {}, true, 1);
  await expect(
    service.clearQueuedInputs(id, "p", ["a", "b", "c", "new"]),
  ).rejects.toThrow("being processed");
  expect((await service.get(id))?.pendingInputs).toHaveLength(4);
  await service.releaseQueuedInput(id, "a");
  await expect(
    service.clearQueuedInputs(
      id,
      "p",
      ["a", "b", "c", "new"],
      ["stale", "b", "c", "new"],
    ),
  ).rejects.toThrow("Queue changed");
  expect((await service.get(id))?.pendingInputs).toHaveLength(4);
  await service.clearQueuedInputs(id, "p", ["a", "b", "c", "new"]);
  expect((await service.get(id))?.pendingInputs).toEqual([]);
  expect(
    (await service.get(id))?.messages.map((message) => message.id),
  ).toEqual(["initial"]);
});
async function fixture() {
  const records = new Map<SessionId, Conversation>();
  const service = new ConversationService({
    list: async () => [...records.values()],
    get: async (id) => records.get(id) ?? null,
    save: async (value) => {
      records.set(value.id, value);
    },
  });
  const { id } = await service.create("p");
  await service.appendMessage(id, user("initial"), "p");
  for (const key of ["a", "b", "c"])
    await service.queueInput(id, "p", user(key), () => true);
  return { service, id };
}

it("only locks the CLI head and releases it after a failed startup", async () => {
  const { service, id } = await fixture();
  expect(
    (await service.readPendingInputs(id, () => {}, true, 1)).map((x) => x.id),
  ).toEqual(["a"]);
  await expect(
    service.changeQueuedInput(id, "p", "a", { remove: true }),
  ).rejects.toThrow("being processed");
  await service.changeQueuedInput(id, "p", "b", { content: "edited" });
  await expect(
    service.changeQueuedInput(id, "p", "b", { move: "up" }),
  ).rejects.toThrow("being processed");
  await service.changeQueuedInput(id, "p", "c", { move: "up" });
  await service.releaseQueuedInput(id, "a");
  await service.changeQueuedInput(id, "p", "a", { remove: true });
  expect(
    (await service.get(id))?.pendingInputs?.map((x) => [x.id, x.content]),
  ).toEqual([
    ["c", "c"],
    ["b", "edited"],
  ]);
});

it("serializes claim versus edit and does not claim a status-only read", async () => {
  const { service, id } = await fixture();
  await service.readPendingInputs(id, () => {}, false);
  await service.changeQueuedInput(id, "p", "a", { content: "before claim" });
  const read = service.readPendingInputs(id, () => {});
  const edit = service.changeQueuedInput(id, "p", "a", { content: "too late" });
  await expect(edit).rejects.toThrow("being processed");
  const messages = await read;
  expect(messages[0]?.content).toBe("before claim");
  await service.appendToolTurn(id, messages);
  expect((await service.get(id))?.pendingInputs).toEqual([]);
});

it("rejects cross-project and invalid edits", async () => {
  const { service, id } = await fixture();
  await expect(
    service.changeQueuedInput(id, "other", "a", { remove: true }),
  ).rejects.toMatchObject({ code: "NOT_FOUND", source: "session-queue" });
  await expect(
    service.changeQueuedInput(id, "p", "a", { content: " " }),
  ).rejects.toMatchObject({ code: "INVALID_STATE", source: "session-queue" });
  await expect(
    service.changeQueuedInput(id, "p", "a", { content: "x".repeat(100001) }),
  ).rejects.toThrow();
  expect((await service.get(id))?.pendingInputs).toHaveLength(3);
});

it("reads legacy queued messages in FIFO order without a timing boundary", async () => {
  const { service, id } = await fixture();
  const initial = await service.readPendingInputs(id, () => {});
  await service.appendToolTurn(id, initial);
  await service.queueInput(id, "p", user("safe"), () => true);
  await service.queueInput(
    id,
    "p",
    { ...user("later"), queueTiming: "after-turn" },
    () => true,
  );
  await service.queueInput(id, "p", user("behind"), () => true);
  expect(
    (await service.readPendingInputs(id, () => {}, false)).map(
      (message) => message.id,
    ),
  ).toEqual(["safe", "later", "behind"]);
  await service.changeQueuedInput(id, "p", "later", {
    content: "still editable",
  });
  expect(
    (await service.readPendingInputs(id, () => {}, false)).map(
      (message) => message.id,
    ),
  ).toEqual(["safe", "later", "behind"]);
});

it("does not fold pending instructions into an unrelated new run", async () => {
  const { service, id } = await fixture();
  await service.beginRun(id, "p", user("new-turn"), {
    version: 1,
    runId: "new-run" as import("@modera/contracts").RunId,
    status: "starting",
    phase: "model",
    startedAt: "now",
    updatedAt: "now",
  });
  const conversation = await service.get(id);
  expect(conversation?.messages.map((message) => message.id)).toEqual([
    "initial",
    "new-turn",
  ]);
  expect(conversation?.pendingInputs?.map((message) => message.id)).toEqual([
    "a",
    "b",
    "c",
  ]);
});
