import { expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Conversation, SessionId } from "@anypal/contracts";
import { ConversationService } from "../src/main/services/conversation-service";
import { AttachmentService } from "../src/main/extensions/attachment-service";

it("preserves native role restrictions and host provenance when branching", async () => {
  const id = "source" as SessionId;
  const source: Conversation = {
    id,
    projectId: "p",
    title: "source",
    createdAt: "now",
    updatedAt: "now",
    messages: [
      { id: "u", role: "user", content: "question", createdAt: "now" },
    ],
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
  const records = new Map([[id, source]]);
  const service = new ConversationService({
    list: async () => [...records.values()],
    get: async (key) => records.get(key) ?? null,
    save: async (value) => {
      records.set(value.id, value);
    },
  });
  const branch = await service.fork(id, "p", "u", vi.fn(), async () => {});
  expect(branch.delegateExecution).toEqual(source.delegateExecution);
  expect(branch.scheduledSource).toEqual(source.scheduledSource);
  expect(branch.run).toBeUndefined();
  expect(records.get(id)).toEqual(source);
});

it("branches a prefix with independent attachments and no live state", async () => {
  const root = await mkdtemp(join(tmpdir(), "pal-fork-test-"));
  try {
    const attachments = new AttachmentService(root);
    const file = await attachments.upload(
      "notes.txt",
      new TextEncoder().encode("original contents"),
    );
    const records = new Map<SessionId, Conversation>();
    const service = new ConversationService({
      list: async () => [...records.values()],
      get: async (id) => records.get(id) ?? null,
      save: async (value) => {
        records.set(value.id, value);
      },
    });
    const { id } = await service.create("p");
    await service.appendMessage(
      id,
      {
        id: "u",
        role: "user",
        content: "question",
        attachments: [file],
        createdAt: "now",
      },
      "p",
    );
    await service.appendMessage(
      id,
      { id: "a", role: "assistant", content: "answer", createdAt: "now" },
      "p",
    );
    await service.queueInput(
      id,
      "p",
      { id: "queued", role: "user", content: "later", createdAt: "now" },
      () => true,
    );
    const branch = await service.fork(
      id,
      "p",
      "u",
      (id) => attachments.clone(id),
      (ids) => attachments.remove(ids),
    );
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
    expect(
      await readFile((await attachments.get(copied.id)).path, "utf8"),
    ).toBe("original contents");
    expect((await service.get(id))?.messages).toHaveLength(2);
    await expect(
      service.fork(
        id,
        "other",
        "u",
        (id) => attachments.clone(id),
        (ids) => attachments.remove(ids),
      ),
    ).rejects.toThrow();
    await expect(
      service.fork(
        id,
        "p",
        "missing",
        (id) => attachments.clone(id),
        (ids) => attachments.remove(ids),
      ),
    ).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each([false, true])(
  "cleans uncommitted copies but preserves ambiguous committed data (%s)",
  async (committed) => {
    const sourceId = "source" as SessionId;
    const file = {
      id: "original",
      name: "notes.txt",
      size: 1,
      mimeType: "text/plain",
    };
    const records = new Map<SessionId, Conversation>([
      [
        sourceId,
        {
          id: sourceId,
          projectId: "p",
          title: "source",
          createdAt: "now",
          updatedAt: "now",
          messages: [
            {
              id: "u",
              role: "user",
              content: "question",
              createdAt: "now",
              attachments: [file],
            },
          ],
        },
      ],
    ]);
    const service = new ConversationService({
      list: async () => [...records.values()],
      get: async (id) => records.get(id) ?? null,
      save: async (value) => {
        if (committed) records.set(value.id, value);
        throw new Error("save failed");
      },
    });
    const remove = vi.fn(async (_ids: readonly string[]) => {});
    await expect(
      service.fork(
        sourceId,
        "p",
        "u",
        async () => ({ ...file, id: "copy" }),
        remove,
      ),
    ).rejects.toThrow("save failed");
    if (committed) expect(remove).not.toHaveBeenCalled();
    else expect(remove).toHaveBeenCalledWith(["copy"]);
  },
);

it("rejects an incomplete tool round before cloning attachments", async () => {
  const id = "source" as SessionId;
  const value: Conversation = {
    id,
    projectId: "p",
    title: "source",
    createdAt: "now",
    updatedAt: "now",
    messages: [
      {
        id: "a",
        role: "assistant",
        content: "",
        createdAt: "now",
        toolCalls: [{ id: "call", name: "tool", input: {} }],
      },
    ],
  };
  const service = new ConversationService({
    list: async () => [value],
    get: async () => value,
    save: async () => {},
  });
  const clone = vi.fn();
  await expect(
    service.fork(id, "p", "a", clone, async () => {}),
  ).rejects.toThrow("unfinished tool round");
  expect(clone).not.toHaveBeenCalled();
});

it("prepares an edited user turn without its old answer or later history", async () => {
  const id = "source" as SessionId;
  const message = (id: string, role: "user" | "assistant") => ({
    id,
    role,
    content: id,
    createdAt: "now",
  });
  const original: Conversation = {
    id,
    projectId: "p",
    title: "source",
    createdAt: "now",
    updatedAt: "now",
    messages: [
      message("u1", "user"),
      message("a1", "assistant"),
      message("u2", "user"),
      message("a2", "assistant"),
      message("u3", "user"),
    ],
  };
  const records = new Map([[id, original]]);
  const service = new ConversationService({
    list: async () => [...records.values()],
    get: async (key) => records.get(key) ?? null,
    save: async (value) => {
      records.set(value.id, value);
    },
  });
  const clone = vi.fn();
  const branch = await service.fork(
    id,
    "p",
    "u2",
    clone,
    async () => {},
    "corrected question",
  );
  expect(branch.messages.map((item) => item.content)).toEqual(["u1", "a1"]);
  expect(branch.pendingInputs?.map((item) => item.content)).toEqual([
    "corrected question",
  ]);
  expect(branch.pendingInputs?.[0]?.id).not.toBe("u2");
  expect(records.get(id)).toEqual(original);
  const first = await service.fork(
    id,
    "p",
    "u1",
    clone,
    async () => {},
    "new first question",
  );
  expect(first.messages).toEqual([]);
  expect(first.pendingInputs?.[0]?.content).toBe("new first question");
  await expect(
    service.fork(id, "p", "a1", clone, async () => {}, "invalid"),
  ).rejects.toThrow("Invalid edited");
  await expect(
    service.fork(id, "p", "u1", clone, async () => {}, " "),
  ).rejects.toThrow("Invalid edited");
});

it.each(["mismatch", "budget"])(
  "rejects invalid compiled edits before attachment side effects (%s)",
  async (reason) => {
    const id = "source" as SessionId;
    const source: Conversation = {
      id,
      projectId: "p",
      title: "source",
      createdAt: "now",
      updatedAt: "now",
      messages: [
        {
          id: "u",
          role: "user",
          contextMode: "compiled",
          contextInput: "Original",
          content:
            reason === "mismatch" ? "Other original" : "Original\n\nEvidence",
          createdAt: "now",
          attachments: [
            {
              id: "attachment",
              name: "notes.txt",
              size: 1,
              mimeType: "text/plain",
            },
          ],
        },
      ],
    };
    const save = vi.fn();
    const clone = vi.fn();
    const remove = vi.fn();
    const service = new ConversationService({
      list: async () => [source],
      get: async () => source,
      save,
    });
    await expect(
      service.fork(
        id,
        "p",
        "u",
        clone,
        remove,
        reason === "budget" ? "x".repeat(100000) : "New",
      ),
    ).rejects.toThrow(reason === "budget" ? "budget" : "does not match");
    expect(clone).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  },
);

it("native compiled edit queues new original input with exact generation evidence, without changing the source", async () => {
  const id = "source" as SessionId;
  const original: Conversation = {
    id,
    projectId: "p",
    title: "source",
    createdAt: "now",
    updatedAt: "now",
    messages: [
      {
        id: "user",
        role: "user",
        content: "Original\n\n[Context: graph]\nSOURCE_EVIDENCE",
        contextMode: "compiled",
        contextInput: "Original",
        createdAt: "now",
      },
      {
        id: "answer",
        role: "assistant",
        content: "Old answer",
        createdAt: "now",
      },
    ],
  };
  const records = new Map([[id, original]]);
  const service = new ConversationService({
    list: async () => [...records.values()],
    get: async (key) => records.get(key) ?? null,
    save: async (value) => {
      records.set(value.id, value);
    },
  });
  const branch = await service.fork(
    id,
    "p",
    "user",
    vi.fn(),
    async () => {},
    "Edited",
  );
  expect(branch.messages).toEqual([]);
  expect(branch.pendingInputs![0]).toMatchObject({
    content: "Edited\n\n[Context: graph]\nSOURCE_EVIDENCE",
    contextMode: "compiled",
    contextInput: "Edited",
  });
  expect(branch.pendingInputs![0]!.id).not.toBe("user");
  expect(branch.branchedFrom).toMatchObject({
    sessionId: id,
    messageId: "user",
    inheritedMessageCount: 0,
  });
  expect(records.get(id)).toEqual(original);
});
