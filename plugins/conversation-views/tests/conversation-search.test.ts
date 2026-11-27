import { expect, it, vi } from "vitest";
import { searchConversations } from "../ui/app/conversation-search";

type Source = Parameters<typeof searchConversations>[0];
type Summary = Awaited<ReturnType<Source["list"]>>[number];
type Snapshot = NonNullable<Awaited<ReturnType<Source["get"]>>>;

const summary = {
  id: "todo",
  projectId: "example",
  title: "Todo verification",
  updatedAt: "2026-11-27T00:00:00Z",
} as Summary;
const source = {
  ...summary,
  messages: [
    { id: "old-reply", role: "assistant", content: "The keyboard shortcut works." },
    { id: "later-reply", role: "assistant", content: "Refresh keeps the items." },
  ],
} as Snapshot;

it.each(["index", "record fallback"])("retains the source of a text match from the %s", async (mode) => {
  const results = await searchConversations(
    { list: vi.fn().mockResolvedValue([summary]), get: vi.fn().mockResolvedValue(source) },
    {
      search: vi.fn().mockResolvedValue(
        mode === "index"
          ? {
              hits: [
                { sessionId: summary.id, messageId: "deleted-message" },
                { sessionId: summary.id, messageId: "old-reply" },
              ],
              nextOffset: null,
            }
          : null,
      ),
    },
    [summary.projectId],
    "keyboard shortcut",
  );

  expect(results).toEqual([
    {
      ...summary,
      matchedContent: "The keyboard shortcut works.",
      matchedMessageId: "old-reply",
      matchedText: "keyboard shortcut",
    },
  ]);
});

it("does not set a source message for a title-only match", async () => {
  const results = await searchConversations(
    { list: vi.fn().mockResolvedValue([summary]), get: vi.fn().mockResolvedValue(source) },
    { search: vi.fn().mockResolvedValue(null) },
    [summary.projectId],
    "Todo verification",
  );

  expect(results).toEqual([summary]);
});
