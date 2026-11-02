import { expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type {
  Attachment,
  ChatMessage,
  Conversation,
  SessionId,
} from "@anypal/contracts";
import { conversationOwner } from "./fixtures/conversation-owner";

const NOW = "2026-11-01T00:00:00.000Z";
const message = (id: string, role: ChatMessage["role"]): ChatMessage => ({
  id,
  role,
  content: id,
  createdAt: NOW,
});
const conversation = (messages: readonly ChatMessage[]): Conversation => ({
  id: randomUUID() as SessionId,
  projectId: "p",
  title: "source",
  createdAt: NOW,
  updatedAt: NOW,
  messages,
});

it("preserves native role restrictions and host provenance when branching", async () => {
  const source: Conversation = {
    ...conversation([message("u", "user")]),
    delegateExecution: {
      roleName: "Reader",
      prompt: "Read only",
      selection: {
        profileId: "profile",
        model: "test",
        reasoningEffort: "medium",
      },
      toolIds: [],
      limits: {},
    },
    scheduledSource: {
      owner: "canvas",
      taskId: "task",
      workbenchId: "canvas",
      projectId: "p",
      conversationMode: "native",
    },
  };
  const { conversations: service } = await conversationOwner({
    seed: [source],
  });
  const before = await service.get(source.id);
  const branch = await service.fork(source.id, "p", "u");
  expect(branch.delegateExecution).toEqual(source.delegateExecution);
  expect(branch.scheduledSource).toEqual(source.scheduledSource);
  expect(branch.run).toBeUndefined();
  expect(await service.get(source.id)).toEqual(before);
});

it("branches a prefix with independent attachments and no live state", async () => {
  const owner = await conversationOwner({ content: true });
  const attachments = owner.attachments,
    service = owner.conversations;
  const file = await attachments.upload(
    "notes.txt",
    new TextEncoder().encode("original contents"),
  );
  const { id } = await service.create("p");
  await service.appendMessage(
    id,
    { ...message("u", "user"), attachments: [file] },
    "p",
  );
  await service.appendMessage(id, message("a", "assistant"), "p");
  await owner.runs.commit({
    sessionId: id,
    expectedRevision: 0,
    data: {
      pendingInputs: [message("queued", "user")],
      pendingObservations: [],
    },
  });
  const branch = await service.fork(id, "p", "u");
  expect(branch.branchedFrom).toEqual({
    sessionId: id,
    messageId: "u",
    inheritedMessageCount: 1,
    inheritedMessageIds: [branch.messages[0]!.id],
  });
  expect(branch.id).not.toBe(id);
  expect(branch.messages).toHaveLength(1);
  expect(branch.messages[0]?.id).not.toBe("u");
  expect(branch.pendingInputs).toBeUndefined();
  expect(branch.run).toBeUndefined();
  const copied = branch.messages[0]!.attachments![0]!;
  expect(copied.id).not.toBe(file.id);
  await attachments.remove([file.id]);
  expect(await readFile((await attachments.get(copied.id)).path, "utf8")).toBe(
    "original contents",
  );
  expect((await service.get(id))?.messages).toHaveLength(2);
  await expect(service.fork(id, "other", "u")).rejects.toThrow();
  await expect(service.fork(id, "p", "missing")).rejects.toThrow();
});

it.each([false, true])(
  "cleans uncommitted copies but preserves ambiguous committed data (%s)",
  async (committed) => {
    let failBranch = false;
    const copies: Attachment[] = [];
    const remove = vi.fn(
      async (_input: unknown, perform: () => Promise<unknown>) => perform(),
    );
    const owner = await conversationOwner({
      content: true,
      faults: {
        recordCreate: async (_input, perform) => {
          if (!failBranch) return perform();
          if (committed) await perform();
          throw new Error("save failed");
        },
        contentClone: async (_input, perform) => {
          const file = (await perform()) as Attachment;
          copies.push(file);
          return file;
        },
        contentRemove: remove,
      },
    });
    const file = await owner.attachments.upload(
      "notes.txt",
      Buffer.from("original"),
    );
    const source = await owner.conversations.create("p");
    await owner.conversations.appendMessage(
      source.id,
      { ...message("u", "user"), attachments: [file] },
      "p",
    );
    failBranch = true;
    await expect(owner.conversations.fork(source.id, "p", "u")).rejects.toThrow(
      "save failed",
    );
    expect(copies).toHaveLength(1);
    if (committed) {
      expect(remove).not.toHaveBeenCalled();
      expect(await owner.attachments.get(copies[0]!.id)).toMatchObject(
        copies[0]!,
      );
      expect(await owner.conversations.catalog()).toHaveLength(2);
    } else {
      expect(remove).toHaveBeenCalledWith(
        { ids: [copies[0]!.id] },
        expect.any(Function),
        expect.any(Object),
      );
      await expect(owner.attachments.get(copies[0]!.id)).rejects.toThrow(
        "unavailable",
      );
      expect(await owner.conversations.catalog()).toHaveLength(1);
    }
    expect(await owner.attachments.get(file.id)).toMatchObject(file);
  },
);

it("rejects an incomplete tool round before cloning attachments", async () => {
  const value = conversation([
    {
      ...message("a", "assistant"),
      toolCalls: [{ id: "call", name: "tool", input: {} }],
    },
  ]);
  const clone = vi.fn(
    async (_input: unknown, perform: () => Promise<unknown>) => perform(),
  );
  const { conversations: service } = await conversationOwner({
    content: true,
    seed: [value],
    faults: { contentClone: clone },
  });
  await expect(service.fork(value.id, "p", "a")).rejects.toThrow(
    "unfinished tool round",
  );
  expect(clone).not.toHaveBeenCalled();
});

it("prepares an edited user turn without its old answer or later history", async () => {
  const original = conversation([
    message("u1", "user"),
    message("a1", "assistant"),
    message("u2", "user"),
    message("a2", "assistant"),
    message("u3", "user"),
  ]);
  const { conversations: service } = await conversationOwner({
    seed: [original],
  });
  const before = await service.get(original.id);
  const branch = await service.fork(
    original.id,
    "p",
    "u2",
    "corrected question",
  );
  expect(branch.messages.map((item) => item.content)).toEqual(["u1", "a1"]);
  expect(branch.pendingInputs?.map((item) => item.content)).toEqual([
    "corrected question",
  ]);
  expect(branch.pendingInputs?.[0]?.id).not.toBe("u2");
  expect(await service.get(original.id)).toEqual(before);
  const first = await service.fork(
    original.id,
    "p",
    "u1",
    "new first question",
  );
  expect(first.messages).toEqual([]);
  expect(first.pendingInputs?.[0]?.content).toBe("new first question");
  await expect(service.fork(original.id, "p", "a1", "invalid")).rejects.toThrow(
    "Invalid edited",
  );
  await expect(service.fork(original.id, "p", "u1", " ")).rejects.toThrow(
    "Invalid edited",
  );
});

it("rejects mismatched compiled edits before attachment side effects", async () => {
  const source = conversation([
    {
      ...message("u", "user"),
      contextMode: "compiled",
      contextInput: "Original",
      content: "Other original",
      attachments: [
        {
          id: "attachment",
          name: "notes.txt",
          size: 1,
          mimeType: "text/plain",
        },
      ],
    },
  ]);
  const save = vi.fn(async (_input: unknown, perform: () => Promise<unknown>) =>
    perform(),
  );
  const clone = vi.fn(
    async (_input: unknown, perform: () => Promise<unknown>) => perform(),
  );
  const remove = vi.fn(
    async (_input: unknown, perform: () => Promise<unknown>) => perform(),
  );
  const { conversations: service } = await conversationOwner({
    content: true,
    seed: [source],
    faults: {
      recordCreate: save,
      contentClone: clone,
      contentRemove: remove,
    },
  });
  save.mockClear();
  await expect(service.fork(source.id, "p", "u", "New")).rejects.toThrow(
    "does not match",
  );
  expect(clone).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

it("forks a large compiled edit and clones its real attachment without an implicit text budget", async () => {
  const owner = await conversationOwner({ content: true });
  const file = await owner.attachments.upload(
    "notes.txt",
    new TextEncoder().encode("evidence"),
  );
  const source = await owner.conversations.create("p");
  await owner.conversations.appendMessage(
    source.id,
    {
      ...message("user", "user"),
      content: "Original\n\nEvidence",
      contextMode: "compiled",
      contextInput: "Original",
      attachments: [file],
    },
    "p",
  );
  const before = await owner.conversations.get(source.id);
  const edited = "x".repeat(100005);
  const branch = await owner.conversations.fork(source.id, "p", "user", edited);
  const pending = branch.pendingInputs![0]!;
  expect(pending.contextInput).toBe(edited);
  expect(pending.content).toBe(edited + "\n\nEvidence");
  expect(pending.attachments![0]!.id).not.toBe(file.id);
  expect(
    await readFile(
      (await owner.attachments.get(pending.attachments![0]!.id)).path,
      "utf8",
    ),
  ).toBe("evidence");
  expect(await owner.conversations.get(source.id)).toEqual(before);
});

it("native compiled edit queues new original input with exact generation evidence, without changing the source", async () => {
  const original = conversation([
    {
      ...message("user", "user"),
      content: "Original\n\n[Context: graph]\nSOURCE_EVIDENCE",
      contextMode: "compiled",
      contextInput: "Original",
    },
    { ...message("answer", "assistant"), content: "Old answer" },
  ]);
  const { conversations: service } = await conversationOwner({
    seed: [original],
  });
  const before = await service.get(original.id);
  const branch = await service.fork(original.id, "p", "user", "Edited");
  expect(branch.messages).toEqual([]);
  expect(branch.pendingInputs![0]).toMatchObject({
    content: "Edited\n\n[Context: graph]\nSOURCE_EVIDENCE",
    contextMode: "compiled",
    contextInput: "Edited",
  });
  expect(branch.pendingInputs![0]!.id).not.toBe("user");
  expect(branch.branchedFrom).toMatchObject({
    sessionId: original.id,
    messageId: "user",
    inheritedMessageCount: 0,
  });
  expect(await service.get(original.id)).toEqual(before);
});
