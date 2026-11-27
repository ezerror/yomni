import { expect, it, vi } from "vitest";
import { searchConversations } from "../src/conversation-search";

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
    {
      id: "old-reply",
      role: "assistant",
      content: "The keyboard shortcut works.",
    },
    {
      id: "later-reply",
      role: "assistant",
      content: "Refresh keeps the items.",
    },
  ],
} as Snapshot;

it.each(["index", "missing index", "failed index"])(
  "retains the source of a text match from the %s",
  async (mode) => {
    const search = vi.fn();
    if (mode === "failed index")
      search.mockRejectedValue(new Error("Unavailable"));
    else
      search.mockResolvedValue(
        mode === "index"
          ? {
              hits: [
                { sessionId: summary.id, messageId: "deleted-message" },
                { sessionId: summary.id, messageId: "old-reply" },
              ],
              nextOffset: null,
            }
          : null,
      );
    const results = await searchConversations(
      {
        list: vi.fn().mockResolvedValue([summary]),
        get: vi.fn().mockResolvedValue(source),
      },
      { search },
      [summary.projectId],
      "keyboard shortcut",
    );

    expect(results).toEqual([
      {
        ...summary,
        matchedContent: "The keyboard shortcut works.",
        matchedMessageId: "old-reply",
      },
    ]);
  },
);

it("bounds the preview even if the exact phrase is longer than the excerpt", async () => {
  const query = "1234567890".repeat(60);
  const message = {
    id: "long",
    role: "tool",
    content: `before ${query} after`,
  };
  const [result] = await searchConversations(
    {
      list: vi.fn().mockResolvedValue([summary]),
      get: vi.fn().mockResolvedValue({ ...source, messages: [message] }),
    },
    { search: vi.fn().mockResolvedValue(null) },
    [summary.projectId],
    query,
  );
  expect(result?.matchedMessageId).toBe(message.id);
  expect(result?.matchedContent).toHaveLength(239);
  expect(result?.matchedContent).toMatch(/^before .*…$/);
});

it("does not fall back to full records when an indexed search was cancelled", async () => {
  const controller = new AbortController();
  const get = vi.fn();
  const search = vi.fn(async () => {
    controller.abort();
    throw controller.signal.reason;
  });
  await expect(
    searchConversations(
      { list: vi.fn().mockResolvedValue([summary]), get },
      { search },
      [summary.projectId],
      "keyboard",
      controller.signal,
    ),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(get).not.toHaveBeenCalled();
});

it("does not set a source message for a title-only match", async () => {
  const results = await searchConversations(
    {
      list: vi.fn().mockResolvedValue([summary]),
      get: vi.fn().mockResolvedValue(source),
    },
    { search: vi.fn().mockResolvedValue(null) },
    [summary.projectId],
    "Todo verification",
  );

  expect(results).toEqual([summary]);
});
