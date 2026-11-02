const NOW = "2026-11-01T00:00:00.000Z";
import { expect, it } from "vitest";
import { conversationOwner } from "./fixtures/conversation-owner";

it("persists idempotent bookmarks without changing model history and serializes edits", async () => {
  const owner = await conversationOwner();
  const service = owner.conversations;
  const { id } = await service.create("p");
  await service.appendMessage(
    id,
    { id: "a", role: "user", content: "question", createdAt: NOW },
    "p",
  );
  await service.appendMessage(
    id,
    { id: "b", role: "assistant", content: "answer", createdAt: NOW },
    "p",
  );
  const messages = (await service.get(id))!.messages;
  await Promise.all([
    service.setBookmark(id, "p", "a", true),
    service.setBookmark(id, "p", "b", true),
    service.setBookmark(id, "p", "a", true),
  ]);
  const restarted = (await owner.reopen()).conversations;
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
