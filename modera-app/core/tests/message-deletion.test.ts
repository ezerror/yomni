import { expect, it } from "vitest";
import type {
  ChatMessage,
  Conversation,
  SessionId,
  RunId,
} from "@modera/contracts";
import { planMessageDeletion } from "../apps/desktop/src/main/services/message-deletion";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";
import { deletionHistory } from "../apps/desktop/src/main/services/message-deletion";

const message = (
  id: string,
  role: ChatMessage["role"],
  extra: Partial<ChatMessage> = {},
): ChatMessage => ({ id, role, content: id, createdAt: "now", ...extra });
const conversation = (
  messages: ChatMessage[],
  pendingInputs: ChatMessage[] = [],
): Conversation => ({
  id: "s" as SessionId,
  projectId: "p",
  title: "t",
  createdAt: "now",
  updatedAt: "now",
  messages,
  pendingInputs,
});

it("previews the containing user turn from any message without mutating history", () => {
  const value = conversation([
    message("system", "system"),
    message("u", "user"),
    message("call", "assistant", {
      toolCalls: [{ id: "c", name: "read", input: {} }],
    }),
    message("result", "tool", { toolCallId: "c" }),
    message("a", "assistant"),
    message("next", "user"),
    message("answer", "assistant"),
  ]);
  const before = structuredClone(value);
  for (const id of ["u", "call", "result", "a"])
    expect(planMessageDeletion(value, id).messageIds).toEqual([
      "u",
      "call",
      "result",
      "a",
    ]);
  expect(planMessageDeletion(value, "answer").messageIds).toEqual([
    "next",
    "answer",
  ]);
  expect(value).toEqual(before);
});

it("deletes delegated reports with their originating user turn", () => {
  const report = message("report", "user", {
    delegationReport: {
      name: "Explorer",
      status: "completed",
      report: "evidence",
      sessionId: "child" as SessionId,
      parentRunId: "run" as RunId,
    },
  });
  const value = conversation([
    message("u", "user"),
    message("progress", "assistant"),
    report,
    message("final", "assistant"),
    message("next", "user"),
  ]);
  expect(planMessageDeletion(value, "final").messageIds).toEqual([
    "u",
    "progress",
    "report",
    "final",
  ]);
});

it("rejects missing targets, system preambles and split or incomplete tools", () => {
  expect(() => planMessageDeletion(conversation([]), "missing")).toThrowError(
    expect.objectContaining({ code: "NOT_FOUND", source: "message-deletion" }),
  );
  expect(() =>
    planMessageDeletion(
      conversation([
        message("u", "user"),
        message("c", "assistant", {
          toolCalls: [{ id: "x", name: "read", input: {} }],
        }),
      ]),
      "u",
    ),
  ).toThrowError(
    expect.objectContaining({
      code: "INVALID_STATE",
      source: "message-deletion-tools",
    }),
  );
  expect(() =>
    planMessageDeletion(conversation([message("s", "system")]), "s"),
  ).toThrow("no user turn");
  expect(() => planMessageDeletion(conversation([]), "missing")).toThrow(
    "unavailable",
  );
  const call = message("c", "assistant", {
    toolCalls: [{ id: "tool", name: "read", input: {} }],
  });
  const result = message("r", "tool", { toolCallId: "tool" });
  expect(() =>
    planMessageDeletion(conversation([message("u", "user"), call]), "u"),
  ).toThrow("incomplete");
  const split = conversation([
    message("u", "user"),
    call,
    message("v", "user"),
    result,
  ]);
  expect(() => planMessageDeletion(split, "u")).toThrow("incomplete");
  expect(() => planMessageDeletion(split, "v")).toThrow("incomplete");
});

it("only proposes attachment cleanup when no remaining message or queue references it", () => {
  const file = (id: string) => ({
    id,
    name: id,
    size: 1,
    mimeType: "text/plain",
  });
  const value = conversation(
    [
      message("u", "user", {
        attachments: [
          file("shared"),
          file("queued"),
          file("unique"),
          file("unique"),
        ],
      }),
      message("v", "user", { attachments: [file("shared")] }),
    ],
    [message("q", "user", { attachments: [file("queued")] })],
  );
  expect(planMessageDeletion(value, "u").attachmentIds).toEqual(["unique"]);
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
      createdAt: "now",
    },
  } as Conversation;
  const service = new ConversationService({
    list: async () => [stored],
    get: async () => stored,
    save: async (value) => {
      stored = value;
    },
  });
  await expect(
    service.previewMessageDeletion(stored.id, "wrong", "a"),
  ).rejects.toMatchObject({ code: "NOT_FOUND", source: "message-deletion" });
  const preview = await service.previewMessageDeletion(stored.id, "p", "a");
  await expect(
    service.deleteMessageTurn(stored.id, "wrong", "a", preview.revision),
  ).rejects.toThrow("unavailable");
  const original = stored;
  stored = {
    ...stored,
    messages: [...stored.messages, message("new", "assistant")],
  };
  await expect(
    service.deleteMessageTurn(stored.id, "p", "a", preview.revision),
  ).rejects.toThrow("History changed");
  await expect(
    service.deleteMessageTurn(stored.id, "p", "a", preview.revision),
  ).rejects.toMatchObject({
    code: "CONFLICT",
    source: "message-deletion-revision",
  });
  stored = original;
  await service.deleteMessageTurn(stored.id, "p", "a", preview.revision);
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
      runId: "r",
      status: "running",
      phase: "model",
      startedAt: "now",
      updatedAt: "now",
    },
  } as Conversation;
  let writes = 0;
  const service = new ConversationService({
    list: async () => [stored],
    get: async () => stored,
    save: async () => {
      writes++;
    },
  });
  const preview = await service.previewMessageDeletion(stored.id, "p", "u");
  await expect(
    service.deleteMessageTurn(stored.id, "p", "u", preview.revision),
  ).rejects.toThrow("current run");
  await expect(
    service.deleteMessageTurn(stored.id, "p", "u", preview.revision),
  ).rejects.toMatchObject({ code: "CONFLICT", source: "message-deletion-run" });
  expect(writes).toBe(0);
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
        runId: "r",
        status,
        phase: "model",
        content: "partial response",
        startedAt: "now",
        updatedAt: "now",
      },
    } as Conversation;
    const service = new ConversationService({
      list: async () => [stored],
      get: async () => stored,
      save: async (value) => {
        stored = value;
      },
    });
    const preview = await service.previewMessageDeletion(stored.id, "p", "old");
    expect(preview.messageIds).toEqual(["old", "old-answer"]);
    await service.deleteMessageTurn(stored.id, "p", "old", preview.revision);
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
      runId: "r",
      status: "interrupted",
      phase: "model",
      content: "partial",
      startedAt: "now",
      updatedAt: "now",
    },
  } as Conversation;
  const service = new ConversationService({
    list: async () => [stored],
    get: async () => stored,
    save: async (value) => {
      stored = value;
    },
  });
  const preview = await service.previewMessageDeletion(stored.id, "p", "u");
  expect(preview.messageIds).toEqual(["u", "interrupted-r"]);
  stored = { ...stored, run: { ...stored.run!, content: "changed" } };
  await expect(
    service.deleteMessageTurn(stored.id, "p", "u", preview.revision),
  ).rejects.toThrow("History changed");
  const fresh = await service.previewMessageDeletion(stored.id, "p", "u");
  await service.deleteMessageTurn(stored.id, "p", "u", fresh.revision);
  expect(stored.messages).toEqual([]);
});

it.each([false, true])(
  "preserves or deletes recovered tool records without executing tools (%s)",
  async (deleteLatest) => {
    let stored = {
      ...conversation([message("old", "user"), message("latest", "user")]),
      run: {
        version: 1,
        runId: "r" as RunId,
        status: "interrupted",
        phase: "tool",
        startedAt: "now",
        updatedAt: "now",
      },
      toolExecution: {
        version: 1,
        runId: "r" as RunId,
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
    expect(deletionHistory(stored)).toEqual(deletionHistory(stored));
    const service = new ConversationService({
      list: async () => [stored],
      get: async () => stored,
      save: async (value) => {
        stored = value;
      },
    });
    const target = deleteLatest ? "latest" : "old";
    const preview = await service.previewMessageDeletion(
      stored.id,
      "p",
      target,
    );
    expect(preview.messageIds).toHaveLength(deleteLatest ? 4 : 1);
    await service.deleteMessageTurn(stored.id, "p", target, preview.revision);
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
