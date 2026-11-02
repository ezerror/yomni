import { expect, it } from "vitest";
import type {
  ChatMessage,
  Conversation,
  SessionId,
  RunId,
} from "@anypal/contracts";
import { conversationOwner } from "./fixtures/conversation-owner";
import { randomUUID } from "node:crypto";
const NOW = "2026-11-01T00:00:00.000Z";
const RUN_ID = randomUUID() as RunId;

const message = (
  id: string,
  role: ChatMessage["role"],
  extra: Partial<ChatMessage> = {},
): ChatMessage => ({ id, role, content: id, createdAt: NOW, ...extra });
const conversation = (
  messages: ChatMessage[],
  pendingInputs: ChatMessage[] = [],
): Conversation => ({
  id: randomUUID() as SessionId,
  projectId: "p",
  title: "t",
  createdAt: NOW,
  updatedAt: NOW,
  messages,
  pendingInputs,
});

it("commits only a reviewed history and invalidates derived context and bookmarks", async () => {
  let stored = {
    ...conversation([
      message("u", "user"),
      message("a", "assistant"),
      message("v", "user"),
    ]),
    bookmarkedMessageIds: ["a", "v"],
    contextCheckpoint: {
      version: 1 as const,
      throughMessageId: "a",
      summary: "old",
      createdAt: NOW,
    },
  } as Conversation;
  const owner = await conversationOwner({ seed: [stored] });
  const service = owner.conversations;
  await expect(
    service.previewMessageDeletion(stored.id, "wrong", "a"),
  ).rejects.toMatchObject({ code: "NOT_FOUND", source: "message-deletion" });
  const preview = await service.previewMessageDeletion(stored.id, "p", "a");
  await expect(
    service.deleteMessageTurn(stored.id, "wrong", "a", preview.revision),
  ).rejects.toThrow("unavailable");
  const original = stored;
  await service.appendMessage(stored.id, message("new", "assistant"), "p");
  await expect(
    service.deleteMessageTurn(stored.id, "p", "a", preview.revision),
  ).rejects.toThrow("History changed");
  await expect(
    service.deleteMessageTurn(stored.id, "p", "a", preview.revision),
  ).rejects.toMatchObject({
    code: "CONFLICT",
    source: "message-deletion-revision",
  });
  const record = (await owner.records.get({ id: stored.id }))!;
  await owner.records.commit({
    id: stored.id,
    expectedRevision: record.revision,
    messages: original.messages,
  });
  await service.deleteMessageTurn(stored.id, "p", "a", preview.revision);
  stored = (await service.get(stored.id))!;
  expect(stored.messages.map((item) => item.id)).toEqual(["v"]);
  expect(stored.bookmarkedMessageIds).toEqual(["v"]);
  expect(stored.contextCheckpoint).toBeUndefined();
  expect(stored.pendingObservations).toEqual([]);
});

it("rejects deletion during unresolved runs without changing the stored history", async () => {
  const stored = {
    ...conversation([message("u", "user")]),
    run: {
      version: 1,
      runId: RUN_ID,
      status: "running",
      phase: "model",
      startedAt: NOW,
      updatedAt: NOW,
    },
  } as Conversation;
  const owner = await conversationOwner({ seed: [stored] });
  const service = owner.conversations;
  const preview = await service.previewMessageDeletion(stored.id, "p", "u");
  await expect(
    service.deleteMessageTurn(stored.id, "p", "u", preview.revision),
  ).rejects.toThrow("current run");
  await expect(
    service.deleteMessageTurn(stored.id, "p", "u", preview.revision),
  ).rejects.toMatchObject({ code: "CONFLICT", source: "message-deletion-run" });
  expect((await owner.records.get({ id: stored.id }))?.revision).toBe(1);
  expect((await owner.runs.get(stored.id))?.revision).toBe(1);
});

it.each(["cancelled", "failed", "interrupted"] as const)(
  "preserves unarchived output when deleting an older turn after %s",
  async (status) => {
    let stored = {
      ...conversation([
        message("old", "user"),
        message("old-answer", "assistant"),
        message("latest", "user"),
      ]),
      run: {
        version: 1,
        runId: RUN_ID,
        status,
        phase: "model",
        content: "partial response",
        startedAt: NOW,
        updatedAt: NOW,
      },
    } as Conversation;
    const owner = await conversationOwner({ seed: [stored] });
    const service = owner.conversations;
    const preview = await service.previewMessageDeletion(stored.id, "p", "old");
    expect(preview.messageIds).toEqual(["old", "old-answer"]);
    await service.deleteMessageTurn(stored.id, "p", "old", preview.revision);
    stored = (await service.get(stored.id))!;
    expect(stored.messages.map((item) => item.content)).toEqual([
      "latest",
      "partial response",
    ]);
    expect(stored.run).toBeUndefined();
  },
);

it("includes interrupted text in the deletion preview and rejects changed run drafts", async () => {
  let stored = {
    ...conversation([message("u", "user")]),
    run: {
      version: 1,
      runId: RUN_ID,
      status: "interrupted",
      phase: "model",
      content: "partial",
      startedAt: NOW,
      updatedAt: NOW,
    },
  } as Conversation;
  const owner = await conversationOwner({ seed: [stored] });
  const service = owner.conversations;
  const preview = await service.previewMessageDeletion(stored.id, "p", "u");
  expect(preview.messageIds).toEqual(["u", "interrupted-" + RUN_ID]);
  const state = (await owner.runs.get(stored.id))!;
  await owner.runs.commit({
    sessionId: stored.id,
    expectedRevision: state.revision,
    data: { ...state.data, run: { ...state.data.run!, content: "changed" } },
  });
  await expect(
    service.deleteMessageTurn(stored.id, "p", "u", preview.revision),
  ).rejects.toThrow("History changed");
  const fresh = await service.previewMessageDeletion(stored.id, "p", "u");
  await service.deleteMessageTurn(stored.id, "p", "u", fresh.revision);
  expect((await service.get(stored.id))?.messages).toEqual([]);
});

it.each([false, true])(
  "preserves or deletes recovered tool records without executing tools (%s)",
  async (deleteLatest) => {
    let stored = {
      ...conversation([message("old", "user"), message("latest", "user")]),
      run: {
        version: 1,
        runId: RUN_ID,
        status: "interrupted",
        phase: "tool",
        startedAt: NOW,
        updatedAt: NOW,
      },
      toolExecution: {
        version: 1,
        runId: RUN_ID,
        assistant: message("calls", "assistant", {
          toolCalls: [
            { id: "dispatched", name: "write", input: {} },
            { id: "pending", name: "read", input: {} },
          ],
        }),
        dispatched: ["dispatched"],
        results: [],
      },
    } as Conversation;
    const owner = await conversationOwner({ seed: [stored] });
    const service = owner.conversations;
    const target = deleteLatest ? "latest" : "old";
    const preview = await service.previewMessageDeletion(
      stored.id,
      "p",
      target,
    );
    expect(preview.messageIds).toHaveLength(deleteLatest ? 4 : 1);
    await service.deleteMessageTurn(stored.id, "p", target, preview.revision);
    stored = (await service.get(stored.id))!;
    expect(stored.toolExecution).toBeUndefined();
    expect(stored.run).toBeUndefined();
    if (deleteLatest)
      expect(stored.messages.map((item) => item.id)).toEqual(["old"]);
    else {
      expect(stored.messages.map((item) => item.role)).toEqual([
        "user",
        "assistant",
        "tool",
        "tool",
      ]);
      expect(stored.messages[2]!.content).toContain("EXECUTION_UNKNOWN");
      expect(stored.messages[3]!.content).toContain("EXECUTION_NOT_STARTED");
    }
  },
);
