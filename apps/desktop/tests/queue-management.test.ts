import { expect, it } from "vitest";
import type { ChatMessage, Conversation, SessionId } from "@anypal/contracts";
import { conversationOwner } from "./fixtures/conversation-owner";
import { randomUUID } from "node:crypto";

const user = (id: string, content = id): ChatMessage => ({
  id,
  content,
  role: "user",
  createdAt: new Date().toISOString(),
});

it("clears only the confirmed idle queue and refuses changed or claimed items", async () => {
  const { service, id, runs } = await fixture();
  await expect(
    service.clearQueuedInputs(id, "other", ["a", "b", "c"]),
  ).rejects.toMatchObject({ code: "NOT_FOUND", source: "session-queue" });
  const changed = (await runs.get(id))!;
  await runs.commit({
    sessionId: id,
    expectedRevision: changed.revision,
    data: {
      ...changed.data,
      pendingInputs: [...changed.data.pendingInputs, user("new")],
    },
  });
  await expect(
    service.clearQueuedInputs(id, "p", ["a", "b", "c"]),
  ).rejects.toMatchObject({
    code: "CONFLICT",
    source: "session-queue",
    retryable: true,
  });
  await service.readPendingInputs(id, true, 1);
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
async function fixture(active = false) {
  const id = randomUUID() as SessionId;
  const now = new Date().toISOString();
  const owner = await conversationOwner({
    seed: [
      {
        id,
        projectId: "p",
        title: "Task",
        createdAt: now,
        updatedAt: now,
        messages: [user("initial")],
        pendingInputs: ["a", "b", "c"].map((key) => user(key)),
        ...(active
          ? {
              run: {
                version: 1,
                runId: randomUUID() as import("@anypal/contracts").RunId,
                status: "running",
                phase: "model",
                startedAt: now,
                updatedAt: now,
              },
            }
          : {}),
      },
    ],
  });
  return { service: owner.conversations, id, runs: owner.runs };
}

it("only locks the CLI head and releases it after a failed startup", async () => {
  const { service, id } = await fixture();
  expect(
    (await service.readPendingInputs(id, true, 1)).messages.map((x) => x.id),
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
  const { service, id } = await fixture(true);
  await service.readPendingInputs(id, false);
  await service.changeQueuedInput(id, "p", "a", { content: "before claim" });
  const read = service.readPendingInputs(id);
  const edit = service.changeQueuedInput(id, "p", "a", { content: "too late" });
  await expect(edit).rejects.toThrow("being processed");
  const { messages } = await read;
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
  const { service, id } = await fixture(true);
  const initial = await service.readPendingInputs(id);
  await service.appendToolTurn(id, initial.messages);
  await service.queueInput(id, "p", user("safe"));
  await service.queueInput(id, "p", {
    ...user("later"),
    queueTiming: "after-turn",
  });
  await service.queueInput(id, "p", user("behind"));
  expect(
    (await service.readPendingInputs(id, false)).messages.map(
      (message) => message.id,
    ),
  ).toEqual(["safe", "later", "behind"]);
  await service.changeQueuedInput(id, "p", "later", {
    content: "still editable",
  });
  expect(
    (await service.readPendingInputs(id, false)).messages.map(
      (message) => message.id,
    ),
  ).toEqual(["safe", "later", "behind"]);
});

it("does not fold pending instructions into an unrelated new run", async () => {
  const { service, id } = await fixture();
  await service.beginRun(id, "p", user("new-turn"), {
    version: 1,
    runId: randomUUID() as import("@anypal/contracts").RunId,
    status: "starting",
    phase: "model",
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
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
