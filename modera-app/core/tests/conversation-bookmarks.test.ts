import { expect, it } from "vitest";
import type { Conversation, SessionId } from "@modera/contracts";
import { ConversationService } from "../apps/desktop/src/main/services/conversation-service";

it("persists idempotent bookmarks without changing model history and serializes edits", async () => {
  const records = new Map<SessionId, Conversation>();
  const repository = {
    list: async () => [...records.values()],
    get: async (id: SessionId) => records.get(id) ?? null,
    save: async (value: Conversation) => {
      records.set(value.id, structuredClone(value));
    },
  };
  const service = new ConversationService(repository);
  const { id } = await service.create("p");
  await service.appendMessage(
    id,
    { id: "a", role: "user", content: "question", createdAt: "now" },
    "p",
  );
  await service.appendMessage(
    id,
    { id: "b", role: "assistant", content: "answer", createdAt: "now" },
    "p",
  );
  const messages = (await service.get(id))!.messages;
  await Promise.all([
    service.setBookmark(id, "p", "a", true),
    service.setBookmark(id, "p", "b", true),
    service.setBookmark(id, "p", "a", true),
  ]);
  const restarted = new ConversationService(repository);
  expect((await restarted.get(id))!.bookmarkedMessageIds).toEqual(["a", "b"]);
  expect((await restarted.get(id))!.messages).toEqual(messages);
  await restarted.setBookmark(id, "p", "a", false);
  expect((await restarted.get(id))!.bookmarkedMessageIds).toEqual(["b"]);
  await expect(restarted.setBookmark(id, "other", "b", false)).rejects.toThrow(
    "unavailable",
  );
  await expect(restarted.setBookmark(id, "p", "missing", true)).rejects.toThrow(
    "unavailable",
  );
  expect((await restarted.get(id))!.bookmarkedMessageIds).toEqual(["b"]);
});
