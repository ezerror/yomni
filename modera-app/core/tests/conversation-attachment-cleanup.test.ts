import { expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Attachment, Conversation, SessionId } from "@modera/contracts";
import { AttachmentService } from "../apps/desktop/src/main/extensions/attachment-service";
import { JsonConversationRepository } from "../apps/desktop/src/main/infrastructure/json-conversation-repository";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";

function conversation(attachments: Attachment[]): Conversation {
  return {
    id: randomUUID() as SessionId,
    projectId: "p",
    title: "attachment test",
    createdAt: "now",
    updatedAt: "now",
    messages: [
      { id: "u", role: "user", content: "", attachments, createdAt: "now" },
    ],
  };
}
function storage(attachments: AttachmentService) {
  return {
    validate: async (ids: readonly string[]) => {
      for (const id of ids) await attachments.get(id);
    },
    remove: (ids: readonly string[]) => attachments.remove(ids),
  };
}

it("deleting a turn cleans only unreferenced files and retries failed cleanup after restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "turn-attachment-cleanup-"));
  try {
    const attachments = new AttachmentService(join(root, "attachments"));
    const shared = await attachments.upload(
      "shared.txt",
      Buffer.from("shared"),
    );
    const unique = await attachments.upload(
      "unique.txt",
      Buffer.from("unique"),
    );
    const repository = new JsonConversationRepository(
      join(root, "sessions"),
      undefined,
      {
        ...storage(attachments),
        remove: async () => {
          throw new Error("file locked");
        },
      },
    );
    const a = conversation([shared, unique]);
    const b = conversation([shared]);
    await repository.save({
      ...a,
      messages: [
        ...a.messages,
        { id: "keep", role: "user", content: "keep this", createdAt: "now" },
      ],
    });
    await repository.save(b);
    const service = new ConversationService(repository);
    const preview = await service.previewMessageDeletion(a.id, "p", "u");
    await expect(
      service.deleteMessageTurn(a.id, "p", "u", preview.revision),
    ).rejects.toThrow("file locked");
    const saved = (await repository.get(a.id))!;
    expect(saved.deletedAt).toBeUndefined();
    expect(saved.messages.map((message) => message.id)).toEqual(["keep"]);
    expect(saved.pendingAttachmentCleanup).toEqual([shared.id, unique.id]);
    const reopened = new JsonConversationRepository(
      join(root, "sessions"),
      undefined,
      storage(attachments),
    );
    await reopened.rebuildIndex();
    await expect(attachments.get(unique.id)).rejects.toThrow("unavailable");
    expect(await attachments.get(shared.id)).toMatchObject(shared);
    expect((await reopened.get(a.id))!.pendingAttachmentCleanup).toEqual([]);
    expect(
      (await reopened.get(a.id))!.messages.map((message) => message.id),
    ).toEqual(["keep"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("does not purge a pending attachment when the same conversation references it again", async () => {
  const root = await mkdtemp(join(tmpdir(), "attachment-reattach-"));
  try {
    const attachments = new AttachmentService(join(root, "attachments"));
    const item = await attachments.upload("reuse.txt", Buffer.from("reused"));
    let failCleanup = true;
    const repository = new JsonConversationRepository(
      join(root, "sessions"),
      undefined,
      {
        ...storage(attachments),
        remove: async (ids) => {
          if (failCleanup) throw new Error("file locked");
          await attachments.remove(ids);
        },
      },
    );
    const original = conversation([item]);
    await repository.save({
      ...original,
      messages: [
        ...original.messages,
        { id: "keep", role: "user", content: "keep", createdAt: "now" },
      ],
    });
    const service = new ConversationService(repository);
    const preview = await service.previewMessageDeletion(original.id, "p", "u");
    await expect(
      service.deleteMessageTurn(original.id, "p", "u", preview.revision),
    ).rejects.toThrow("file locked");
    expect(
      (await repository.get(original.id))!.pendingAttachmentCleanup,
    ).toEqual([item.id]);
    failCleanup = false;
    const saved = (await repository.get(original.id))!;
    await repository.save({
      ...saved,
      messages: [
        ...saved.messages,
        {
          id: "reuse",
          role: "user",
          content: "",
          attachments: [item],
          createdAt: "now",
        },
      ],
    });
    expect(await attachments.get(item.id)).toMatchObject(item);
    expect(
      (await repository.get(original.id))!.pendingAttachmentCleanup,
    ).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("retains shared attachments until the last conversation is deleted and preserves originals and unsent uploads", async () => {
  const root = await mkdtemp(join(tmpdir(), "attachment-cleanup-"));
  try {
    const attachments = new AttachmentService(join(root, "attachments"));
    const original = join(root, "original.txt");
    await writeFile(original, "original file");
    const shared = await attachments.importFile(original);
    const pending = await attachments.upload(
      "pending.txt",
      Buffer.from("pending"),
    );
    const unused = await attachments.upload(
      "unsent.txt",
      Buffer.from("unsent"),
    );
    const repository = new JsonConversationRepository(
      join(root, "sessions"),
      undefined,
      storage(attachments),
    );
    const service = new ConversationService(repository);
    const a = conversation([shared]),
      b = { ...conversation([shared]), projectId: "other" };
    await repository.save({
      ...a,
      pendingInputs: [
        {
          id: "pending",
          role: "user",
          content: "",
          attachments: [pending],
          createdAt: "now",
        },
      ],
    });
    await repository.save(b);
    await service.delete(a.id);
    expect(await attachments.get(shared.id)).toMatchObject(shared);
    await expect(attachments.get(pending.id)).rejects.toThrow("unavailable");
    expect((await repository.get(a.id))!.pendingAttachmentCleanup).toEqual([]);
    await service.delete(b.id);
    await expect(attachments.get(shared.id)).rejects.toThrow("unavailable");
    expect(await attachments.get(unused.id)).toMatchObject(unused);
    expect(await readFile(original, "utf8")).toBe("original file");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects an already resolved attachment queued after deletion instead of saving a dangling reference", async () => {
  const root = await mkdtemp(join(tmpdir(), "attachment-race-"));
  try {
    const attachments = new AttachmentService(join(root, "attachments"));
    const item = await attachments.upload("data.txt", Buffer.from("data"));
    const repository = new JsonConversationRepository(
      join(root, "sessions"),
      undefined,
      storage(attachments),
    );
    const service = new ConversationService(repository);
    const a = conversation([item]);
    await repository.save(a);
    const resolved = await attachments.resolve([item.id]);
    await service.delete(a.id);
    const b = conversation(resolved);
    await expect(repository.save(b)).rejects.toThrow("unavailable");
    expect(await repository.get(b.id)).toBeNull();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("persists cleanup IDs across a failed removal and completes cleanup when rebuilding after restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "attachment-retry-"));
  try {
    const attachments = new AttachmentService(join(root, "attachments"));
    const item = await attachments.upload(
      "secret-name.txt",
      Buffer.from("private payload"),
    );
    const repository = new JsonConversationRepository(
      join(root, "sessions"),
      undefined,
      {
        ...storage(attachments),
        remove: async () => {
          throw new Error("file locked");
        },
      },
    );
    const a = conversation([item]);
    await repository.save(a);
    await expect(
      new ConversationService(repository).delete(a.id, {
        owners: ["memory"],
        forgetDerivedData: true,
      }),
    ).rejects.toThrow("file locked");
    const tombstone = await repository.get(a.id);
    expect(tombstone!.pendingAttachmentCleanup).toEqual([item.id]);
    expect(JSON.stringify(tombstone)).not.toContain("secret-name");
    const reopened = new JsonConversationRepository(
      join(root, "sessions"),
      undefined,
      storage(attachments),
    );
    await reopened.rebuildIndex();
    await expect(attachments.get(item.id)).rejects.toThrow("unavailable");
    expect((await reopened.get(a.id))!.pendingAttachmentCleanup).toEqual([]);
    expect(
      await new ConversationService(reopened).pendingPluginCleanups(),
    ).toMatchObject([{ owners: ["memory"] }]);
    await expect(attachments.remove(["../outside"])).rejects.toThrow(
      "Invalid attachment ID",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
