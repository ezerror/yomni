import { expect, it } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Attachment, RunId } from "@yomni/contracts";
import {
  conversationOwner,
  type ConversationOwnerFixture,
} from "./fixtures/conversation-owner";

const NOW = "2026-11-01T00:00:00.000Z";
async function createConversation(
  owner: ConversationOwnerFixture,
  attachments: readonly Attachment[],
  project = "p",
) {
  const draft = await owner.conversations.create(project);
  await owner.conversations.appendMessage(
    draft.id,
    { id: "u", role: "user", content: "Files", attachments, createdAt: NOW },
    project,
  );
  return (await owner.conversations.get(draft.id))!;
}
async function pending(owner: ConversationOwnerFixture) {
  return JSON.parse(
    await readFile(
      join(
        owner.root,
        "yomni.conversation-workflow",
        "workflow",
        "attachment-cleanup.json",
      ),
      "utf8",
    ),
  ) as { sessionId: string; ids: string[] }[];
}

it("deleting a turn cleans only unreferenced files and retries failed cleanup after restart", async () => {
  let failCleanup = false;
  const first = await conversationOwner({
    content: true,
    faults: {
      contentRemove: async (_input, perform) => {
        if (failCleanup) throw new Error("file locked");
        return perform();
      },
    },
  });
  const shared = await first.attachments.upload(
    "shared.txt",
    Buffer.from("shared"),
  );
  const unique = await first.attachments.upload(
    "unique.txt",
    Buffer.from("unique"),
  );
  const a = await createConversation(first, [shared, unique]);
  await createConversation(first, [shared], "other");
  await first.conversations.appendMessage(
    a.id,
    { id: "keep", role: "user", content: "keep this", createdAt: NOW },
    "p",
  );
  failCleanup = true;
  const preview = await first.conversations.previewMessageDeletion(
    a.id,
    "p",
    "u",
  );
  await expect(
    first.conversations.deleteMessageTurn(a.id, "p", "u", preview.revision),
  ).rejects.toThrow("file locked");
  const saved = (await first.conversations.get(a.id))!;
  expect(saved.deletedAt).toBeUndefined();
  expect(saved.messages.map((message) => message.id)).toEqual(["keep"]);
  expect(saved.pendingAttachmentCleanup).toEqual([shared.id, unique.id]);
  failCleanup = false;
  const reopened = await first.reopen();
  await expect.poll(() => pending(reopened)).toEqual([]);
  await expect(reopened.attachments.get(unique.id)).rejects.toThrow(
    "unavailable",
  );
  expect(await reopened.attachments.get(shared.id)).toMatchObject(shared);
  expect(
    (await reopened.conversations.get(a.id))?.pendingAttachmentCleanup ?? [],
  ).toEqual([]);
  expect(
    (await reopened.conversations.get(a.id))?.messages.map(
      (message) => message.id,
    ),
  ).toEqual(["keep"]);
});

it("does not purge a pending attachment when the same conversation references it again", async () => {
  let failCleanup = false;
  const owner = await conversationOwner({
    content: true,
    faults: {
      contentRemove: async (_input, perform) => {
        if (failCleanup) throw new Error("file locked");
        return perform();
      },
    },
  });
  const item = await owner.attachments.upload(
    "reuse.txt",
    Buffer.from("reused"),
  );
  const original = await createConversation(owner, [item]);
  await owner.conversations.appendMessage(
    original.id,
    { id: "keep", role: "user", content: "keep", createdAt: NOW },
    "p",
  );
  failCleanup = true;
  const preview = await owner.conversations.previewMessageDeletion(
    original.id,
    "p",
    "u",
  );
  await expect(
    owner.conversations.deleteMessageTurn(
      original.id,
      "p",
      "u",
      preview.revision,
    ),
  ).rejects.toThrow("file locked");
  expect(
    (await owner.conversations.get(original.id))?.pendingAttachmentCleanup,
  ).toEqual([item.id]);
  failCleanup = false;
  await owner.conversations.appendMessage(
    original.id,
    {
      id: "reuse",
      role: "user",
      content: "Use again",
      attachments: [item],
      createdAt: NOW,
    },
    "p",
  );
  expect(await owner.attachments.get(item.id)).toMatchObject(item);
  expect(
    (await owner.conversations.get(original.id))?.pendingAttachmentCleanup ??
      [],
  ).toEqual([]);
});

it("retains shared attachments until the last conversation is deleted and preserves originals and unsent uploads", async () => {
  const owner = await conversationOwner({ content: true });
  const original = join(owner.root, "original.txt");
  await writeFile(original, "original file");
  const shared = await owner.attachments.importFile(original);
  const pendingFile = await owner.attachments.upload(
    "pending.txt",
    Buffer.from("pending"),
  );
  const unsent = await owner.attachments.upload(
    "unsent.txt",
    Buffer.from("unsent"),
  );
  const a = await createConversation(owner, [shared]);
  const b = await createConversation(owner, [shared], "other");
  await owner.conversations.beginRun(
    a.id,
    "p",
    { id: "start", role: "user", content: "Execute", createdAt: NOW },
    {
      version: 1,
      runId: randomUUID() as RunId,
      status: "running",
      phase: "model",
      startedAt: NOW,
      updatedAt: NOW,
    },
  );
  await owner.conversations.queueInput(a.id, "p", {
    id: "pending",
    role: "user",
    content: "Next",
    attachments: [pendingFile],
    createdAt: NOW,
  });
  await owner.conversations.delete(a.id);
  expect(await owner.attachments.get(shared.id)).toMatchObject(shared);
  await expect(owner.attachments.get(pendingFile.id)).rejects.toThrow(
    "unavailable",
  );
  await owner.conversations.delete(b.id);
  await expect(owner.attachments.get(shared.id)).rejects.toThrow("unavailable");
  expect(await owner.attachments.get(unsent.id)).toMatchObject(unsent);
  expect(await pending(owner)).toEqual([]);
  expect(await readFile(original, "utf8")).toBe("original file");
});

it("rejects an already resolved attachment after deletion instead of saving a dangling reference", async () => {
  const owner = await conversationOwner({ content: true });
  const item = await owner.attachments.upload("data.txt", Buffer.from("data"));
  const a = await createConversation(owner, [item]);
  const resolved = await owner.attachments.resolve([item.id]);
  await owner.conversations.delete(a.id);
  const b = await owner.conversations.create("p");
  await expect(
    owner.conversations.appendMessage(
      b.id,
      {
        id: "stale",
        role: "user",
        content: "Stale attachment",
        attachments: resolved,
        createdAt: NOW,
      },
      "p",
    ),
  ).rejects.toThrow("unavailable");
  expect(await owner.records.get({ id: b.id })).toBeNull();
});

it("persists only cleanup IDs after a failed removal and completes cleanup after restart", async () => {
  let failCleanup = false;
  const first = await conversationOwner({
    content: true,
    faults: {
      contentRemove: async (_input, perform) => {
        if (failCleanup) throw new Error("file locked");
        return perform();
      },
    },
  });
  const item = await first.attachments.upload(
    "secret-name.txt",
    Buffer.from("private payload"),
  );
  const a = await createConversation(first, [item]);
  failCleanup = true;
  await expect(
    first.conversations.delete(a.id, {
      owners: ["memory"],
      forgetDerivedData: true,
    }),
  ).rejects.toThrow("file locked");
  expect(await pending(first)).toEqual([{ sessionId: a.id, ids: [item.id] }]);
  expect(
    JSON.stringify(await first.records.get({ id: a.id, includeDeleted: true })),
  ).not.toContain("secret-name");
  expect(JSON.stringify(await pending(first))).not.toContain("private payload");
  failCleanup = false;
  const reopened = await first.reopen();
  await expect.poll(() => pending(reopened)).toEqual([]);
  await expect(reopened.attachments.get(item.id)).rejects.toThrow(
    "unavailable",
  );
  expect(await pending(reopened)).toEqual([]);
  expect(await reopened.conversations.pendingPluginCleanups()).toMatchObject([
    { owners: ["memory"] },
  ]);
  await expect(reopened.attachments.remove(["../outside"])).rejects.toThrow(
    /Invalid (attachment ID|uuid)/,
  );
});

it("reserves a validated reference while another conversation removes its last committed reference", async () => {
  let blockedId: string | undefined;
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const owner = await conversationOwner({
    content: true,
    faults: {
      recordCreate: async (input, perform) => {
        if ((input as { id?: string }).id === blockedId) {
          entered();
          await gate;
        }
        return perform();
      },
    },
  });
  const item = await owner.attachments.upload(
    "shared.txt",
    Buffer.from("shared"),
  );
  const first = await createConversation(owner, [item]);
  const second = await owner.conversations.create("other");
  blockedId = second.id;
  const saving = owner.conversations.appendMessage(
    second.id,
    {
      id: "new",
      role: "user",
      content: "Share",
      attachments: [item],
      createdAt: NOW,
    },
    "other",
  );
  try {
    await ready;
    await owner.conversations.delete(first.id);
    expect(await owner.attachments.get(item.id)).toMatchObject(item);
  } finally {
    release();
  }
  await saving;
  expect((await owner.records.get({ id: second.id }))?.attachmentRefs).toEqual([
    item.id,
  ]);
  expect(await owner.attachments.get(item.id)).toMatchObject(item);
  expect(await pending(owner)).toEqual([]);
});
